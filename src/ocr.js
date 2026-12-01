/**
 * OCR：把截图里的文字读出来，返回行/词的坐标。
 *
 * 核心不内置模型：优先用系统自带能力（Windows.Media.Ocr），
 * 其它平台通过 IPSENAV_OCR_CMD 接外部命令。两边是同一套输入输出契约。
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { TMP_DIR } from './paths.js';
import { IpsenavError, Codes } from './errors.js';
import { env, envLabel } from './identity.js';

const WINDOWS_SCRIPT = fileURLToPath(new URL('./win/ocr.ps1', import.meta.url));
const DEFAULT_TIMEOUT = 15000;

/**
 * 选择引擎。`engine` 可显式指定 windows / command / none，默认 auto。
 * @returns {{engine: string, lang: string|null, command?: string, script?: string}}
 */
export function resolveOcrEngine({ engine, lang } = {}) {
  const requested = engine ?? env('OCR_ENGINE') ?? 'auto';
  const wantedLang = lang ?? env('OCR_LANG') ?? null;

  let kind = requested;
  if (kind === 'auto') {
    kind = process.platform === 'win32' ? 'windows' : env('OCR_CMD') ? 'command' : 'none';
  }

  if (kind === 'windows') {
    if (process.platform !== 'win32') {
      throw new IpsenavError(Codes.UNSUPPORTED, `windows OCR 只能在 Windows 上使用；其它平台请设置 ${envLabel('OCR_CMD')}`);
    }
    return { engine: 'windows', lang: wantedLang, script: WINDOWS_SCRIPT };
  }

  if (kind === 'command') {
    const command = env('OCR_CMD');
    if (!command) {
      throw new IpsenavError(Codes.UNSUPPORTED, `command OCR 需要设置 ${envLabel('OCR_CMD')} 指向可执行文件`);
    }
    return { engine: 'command', lang: wantedLang, command };
  }

  if (kind === 'none') {
    throw new IpsenavError(
      Codes.UNSUPPORTED,
      `没有可用的 OCR 引擎：Windows 用内置引擎，其它平台设置 ${envLabel('OCR_CMD')}（输出 JSON 行/词框）`,
    );
  }

  throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知的 OCR 引擎: ${kind}（可用 auto / windows / command / none）`);
}

/**
 * 对一张 PNG/JPEG 做 OCR。
 * @param {Buffer} image
 * @param {{engine?: string, lang?: string, scale?: number, timeoutMs?: number}} options
 * @returns {Promise<{engine: string, lang: string|null, width: number|null, height: number|null,
 *   lines: Array<{text: string, box: number[], words: Array<{text: string, box: number[]}>}>,
 *   text: string, ms: number}>}
 */
export async function ocrImage(image, options = {}) {
  if (!Buffer.isBuffer(image) || image.length === 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'OCR 需要非空的图片数据');
  }
  const resolved = resolveOcrEngine(options);
  const started = Date.now();
  await mkdir(TMP_DIR, { recursive: true });
  const dir = await mkdtemp(path.join(TMP_DIR, 'ocr-'));
  const inputPath = path.join(dir, `input-${randomUUID()}.png`);
  await writeFile(inputPath, image);

  try {
    let raw;
    if (resolved.engine === 'windows') {
      raw = await runWindowsOcr(resolved, inputPath, dir, options);
    } else {
      raw = await runCommandOcr(resolved, inputPath, options);
    }
    const normalized = normalizeResult(raw);
    return { engine: resolved.engine, ...normalized, ms: Date.now() - started };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runWindowsOcr(resolved, inputPath, dir, options) {
  const outPath = path.join(dir, `result-${randomUUID()}.json`);
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    resolved.script,
    '-InputPath',
    inputPath,
    '-OutPath',
    outPath,
  ];
  if (resolved.lang) args.push('-Lang', resolved.lang);

  const run = await runProcess('powershell.exe', args, options.timeoutMs ?? DEFAULT_TIMEOUT);
  if (run.code !== 0) {
    throw new IpsenavError(Codes.INTERNAL, `Windows OCR 失败（exit ${run.code}）: ${lastLine(run.stderr) || lastLine(run.stdout)}`);
  }
  const text = await readFile(outPath, 'utf8').catch((error) => {
    throw new IpsenavError(Codes.INTERNAL, `Windows OCR 没有产出结果: ${error.message}`);
  });
  return JSON.parse(text);
}

async function runCommandOcr(resolved, inputPath, options) {
  const args = ['--input', inputPath];
  if (resolved.lang) args.push('--lang', resolved.lang);
  const run = await runProcess(resolved.command, args, options.timeoutMs ?? DEFAULT_TIMEOUT);
  if (run.code !== 0) {
    throw new IpsenavError(Codes.INTERNAL, `外部 OCR 失败（exit ${run.code}）: ${lastLine(run.stderr) || lastLine(run.stdout)}`);
  }
  if (!run.stdout.trim()) throw new IpsenavError(Codes.INTERNAL, '外部 OCR 没有输出');
  return JSON.parse(run.stdout);
}

function normalizeResult(raw) {
  const rawLines = Array.isArray(raw?.lines) ? raw.lines : raw?.lines ? [raw.lines] : [];
  const lines = rawLines;
  return {
    width: Number.isFinite(raw?.width) ? raw.width : null,
    height: Number.isFinite(raw?.height) ? raw.height : null,
    lines: lines.map((line) => ({
      text: tidyText(line.text),
      box: normalizeBox(line.box ?? line.rect),
      words: Array.isArray(line.words)
        ? line.words
            .map((word) => ({ text: tidyText(word.text), box: normalizeBox(word.box ?? word.rect) }))
            .filter((word) => word.text)
        : [],
    })).filter((line) => line.text),
    text: lines.map((line) => tidyText(line.text)).join('\n'),
  };
}

/** Windows OCR 会在汉字之间插空格（"开 始"）；展示与匹配都去掉汉字间空格。 */
function tidyText(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
    .trim();
}

function normalizeBox(box) {
  if (Array.isArray(box) && box.length === 4) return box.map(Number);
  if (box && typeof box === 'object') {
    return [Number(box.x ?? 0), Number(box.y ?? 0), Number(box.width ?? box.w ?? 0), Number(box.height ?? box.h ?? 0)];
  }
  return [0, 0, 0, 0];
}

function runProcess(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish(-2);
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      stderr += error.message;
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? 0));
  });
}

function lastLine(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/).filter(Boolean);
  return lines.at(-1) ?? '';
}

/**
 * 探测 OCR 是否可用（doctor / self-check 用）。不抛错。
 * @param {{fresh?: boolean}} [options]
 * @returns {Promise<{engine: string, available: boolean, languages?: string[], error?: string}>}
 */
let probeCache = null;
export async function probeOcr({ fresh = false } = {}) {
  if (probeCache && !fresh) return probeCache;
  let resolved;
  try {
    resolved = resolveOcrEngine();
  } catch (error) {
    probeCache = { engine: 'none', available: false, error: error.message };
    return probeCache;
  }

  if (resolved.engine === 'command') {
    probeCache = { engine: 'command', available: true, languages: resolved.lang ? [resolved.lang] : [] };
    return probeCache;
  }

  await mkdir(TMP_DIR, { recursive: true });
  const dir = await mkdtemp(path.join(TMP_DIR, 'ocr-probe-'));
  const outPath = path.join(dir, 'probe.json');
  try {
    const run = await runProcess(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved.script, '-Probe', '-OutPath', outPath],
      10000,
    );
    if (run.code !== 0) {
      probeCache = { engine: 'windows', available: false, error: lastLine(run.stderr) || lastLine(run.stdout) };
      return probeCache;
    }
    const result = JSON.parse(await readFile(outPath, 'utf8'));
    const languages = Array.isArray(result.languages) ? result.languages : [];
    probeCache = { engine: 'windows', available: languages.length > 0, languages };
    return probeCache;
  } catch (error) {
    probeCache = { engine: 'windows', available: false, error: error.message };
    return probeCache;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export const OCR_SCRIPT = WINDOWS_SCRIPT;
