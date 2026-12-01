/**
 * OpenAI 兼容的 chat/completions 客户端。
 *
 * 这里只做一件事：把消息发出去，把助手回复的**纯文本**拿回来。
 * 不要求模型输出 JSON/工具调用——结构化由确定性代码负责（见 observer.js）。
 */
import { IpsenavError, Codes } from './errors.js';
import { env, envLabel } from './identity.js';

const DEFAULT_BASE = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';

/**
 * 解析 LLM 配置；没有 key（或自定义鉴权头）时报 UNSUPPORTED，不发起任何网络请求。
 * @param {object} [override] { baseUrl, apiKey, model, timeoutMs, maxTokens, temperature, headers }
 */
export function resolveLlmConfig(override = {}) {
  const baseUrl = String(override.baseUrl ?? env('LLM_BASE_URL') ?? DEFAULT_BASE).trim().replace(/\/+$/, '');
  const apiKey = (override.apiKey ?? env('LLM_API_KEY') ?? null)?.toString().trim() || null;
  const model = String(override.model ?? env('LLM_MODEL') ?? DEFAULT_MODEL).trim();
  const headers = {
    ...parseHeaders(env('LLM_HEADERS')),
    ...(override.headers ?? {}),
  };
  const thinking = normalizeChoice(
    override.thinking ?? env('LLM_THINKING'),
    ['enabled', 'disabled'],
    envLabel('LLM_THINKING'),
  );
  const reasoningEffort = normalizeChoice(
    override.reasoningEffort ?? env('LLM_REASONING_EFFORT'),
    ['none', 'low', 'high', 'max'],
    envLabel('LLM_REASONING_EFFORT'),
  );

  if (!apiKey && Object.keys(headers).length === 0) {
    throw new IpsenavError(
      Codes.UNSUPPORTED,
      `LLM observe 未配置：设置 ${envLabel('LLM_API_KEY')}（可选 ${envLabel('LLM_BASE_URL')} / ${envLabel('LLM_MODEL')} / ${envLabel('LLM_HEADERS')}）`,
    );
  }

  return {
    baseUrl,
    apiKey,
    model,
    headers,
    thinking,
    reasoningEffort,
    timeoutMs: clampNumber(override.timeoutMs ?? env('LLM_TIMEOUT_MS') ?? 30000, 30000, 2000, 180000),
    maxTokens: clampNumber(override.maxTokens ?? env('LLM_MAX_TOKENS') ?? 700, 700, 0, 8000),
    temperature: clampNumber(override.temperature ?? env('LLM_TEMPERATURE') ?? 0.2, 0.2, 0, 1.5),
  };
}

/** doctor 用：只读环境变量，不联网，不打印 key。 */
export function llmStatus() {
  try {
    const config = resolveLlmConfig();
    return { configured: true, model: config.model, baseUrl: config.baseUrl };
  } catch (error) {
    return { configured: false, error: error.message };
  }
}

/**
 * 调一次 chat/completions，返回纯文本与 usage。
 * @param {object} config resolveLlmConfig 的结果
 * @param {Array<{role: 'system'|'user'|'assistant', content: string}>} messages
 * @param {{ maxTokens?: number, temperature?: number }} [options]
 */
export async function chat(config, messages, options = {}) {
  const url = /\/chat\/completions(\?|$)/.test(config.baseUrl)
    ? config.baseUrl
    : `${config.baseUrl}/chat/completions`;
  const body = {
    model: config.model,
    messages,
    temperature: options.temperature ?? config.temperature,
    stream: false,
  };
  if (config.thinking) body.thinking = { type: config.thinking };
  else if (config.reasoningEffort) body.reasoning_effort = config.reasoningEffort;
  const maxTokens = options.maxTokens ?? config.maxTokens;
  if (maxTokens > 0) body.max_tokens = maxTokens;

  const started = Date.now();
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await request(url, config, body, config.timeoutMs);
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const message = payload?.error?.message ?? JSON.stringify(payload ?? {}).slice(0, 200);
        const retryable = response.status === 429 || response.status >= 500;
        lastError = new IpsenavError(
          Codes.LLM_ERROR,
          `LLM 请求失败（HTTP ${response.status}）: ${String(message).slice(0, 300)}`,
        );
        if (retryable && attempt === 0) {
          await sleep(600);
          continue;
        }
        throw lastError;
      }

      const content = payload?.choices?.[0]?.message?.content;
      const text = Array.isArray(content)
        ? content.map((part) => part?.text ?? '').join('')
        : String(content ?? '');
      if (!text.trim()) {
        throw new IpsenavError(Codes.LLM_ERROR, 'LLM 返回了空内容');
      }
      return {
        text,
        usage: normalizeUsage(payload?.usage),
        model: payload?.model ?? config.model,
        elapsedMs: Date.now() - started,
      };
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new IpsenavError(Codes.TIMEOUT, `LLM 请求超时（${config.timeoutMs}ms）`);
      }
      if (error instanceof IpsenavError) {
        if (error.code === Codes.LLM_ERROR && attempt === 0 && shouldRetryByMessage(error.message)) {
          let changed = false;
          if (/max_tokens|max_completion_tokens|unsupported parameter/i.test(error.message) && body.max_tokens !== undefined) {
            delete body.max_tokens;
            changed = true;
          }
          if (/temperature/i.test(error.message) && body.temperature !== undefined) {
            delete body.temperature;
            changed = true;
          }
          if (changed) {
            await sleep(300);
            continue;
          }
        }
        throw error;
      }
      lastError = new IpsenavError(Codes.LLM_ERROR, `LLM 网络错误: ${error?.message ?? String(error)}`);
      if (attempt === 0) {
        await sleep(600);
        continue;
      }
    }
  }
  throw lastError ?? new IpsenavError(Codes.LLM_ERROR, 'LLM 调用失败');
}

async function request(url, config, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
        ...config.headers,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function shouldRetryByMessage(message) {
  return /max_tokens|max_completion_tokens|temperature|unsupported parameter/i.test(message);
}

function parseHeaders(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('不是对象');
    return Object.fromEntries(Object.entries(parsed).map(([key, item]) => [key, String(item)]));
  } catch (error) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `${envLabel('LLM_HEADERS')} 必须是 JSON 对象: ${error.message}`);
  }
}

function normalizeChoice(value, allowed, name) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).toLowerCase();
  if (!allowed.includes(text)) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `${name} 只能是 ${allowed.join(' / ')}`);
  }
  return text;
}

function normalizeUsage(usage) {  if (!usage) return null;
  const prompt = usage.prompt_tokens ?? usage.input_tokens ?? null;
  const completion = usage.completion_tokens ?? usage.output_tokens ?? null;
  const total = usage.total_tokens ?? (prompt !== null && completion !== null ? prompt + completion : null);
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
