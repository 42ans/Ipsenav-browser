/**
 * extract：把页面读成结构化数据（Stagehand 三动词里的第三个）。
 *
 * 设计取舍：默认路径**不接模型**。模型擅长"这段文字什么意思"，不擅长
 * "这个字段在 DOM 的哪"; 让模型输出 JSON 会把失败点从内容判断挪到格式
 * 遵守（见 D20 的结论）。所以这里只做确定性抽取：选择器 / label → 值，
 * 行 × 列 → 表格，全页链接与正文文本。想理解页面，用 observe brief / ask。
 *
 * 读取走隔离世界（`world:'isolated'`）：不改页面状态，也不在页面主世界里
 * 留下可被检测的全局变量。
 */

import { IpsenavError, Codes } from './errors.js';

const MODES = new Set(['fields', 'links', 'text', 'table']);
const MAX_FIELDS = 20;
const MAX_ITEMS = 200;
const DEFAULT_MAX_CHARS = 6000;

/**
 * 校验并归一化抽取规格。
 * @param {object} raw
 * @returns {{mode: string, scope: string, limit: number, maxChars: number, includeHidden: boolean, fields?: object[], rowsSelector?: string}}
 */
export function normalizeSpec(raw = {}) {
  if (!raw || typeof raw !== 'object') {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'extract 需要 spec 对象');
  }
  const mode = raw.mode ?? 'fields';
  if (!MODES.has(mode)) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `extract 不支持 mode: ${mode}（可用 fields / table / links / text）`);
  }

  const spec = {
    mode,
    scope: typeof raw.scope === 'string' && raw.scope.trim() ? raw.scope.trim() : 'body',
    limit: clampInt(raw.limit, 1, MAX_ITEMS, mode === 'links' ? 100 : MAX_ITEMS),
    maxChars: clampInt(raw.maxChars, 200, 200000, DEFAULT_MAX_CHARS),
    includeHidden: raw.includeHidden === true,
  };

  if (mode === 'fields' || mode === 'table') {
    const fields = mode === 'table' ? raw.rows?.fields : raw.fields;
    if (!Array.isArray(fields) || fields.length === 0) {
      throw new IpsenavError(
        Codes.INVALID_ARGUMENT,
        mode === 'table' ? 'extract table 需要 rows.fields（非空数组）' : 'extract fields 需要 fields（非空数组）',
      );
    }
    if (fields.length > MAX_FIELDS) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `extract 最多 ${MAX_FIELDS} 个字段`);
    }
    spec.fields = fields.map((field, index) => normalizeField(field, index));
  }

  if (mode === 'table') {
    const rows = raw.rows ?? {};
    if (typeof rows.selector !== 'string' || !rows.selector.trim()) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'extract table 需要 rows.selector');
    }
    spec.rowsSelector = rows.selector.trim();
  }

  return spec;
}

function normalizeField(raw, index) {
  if (!raw || typeof raw !== 'object') {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `extract 第 ${index + 1} 个字段不是对象`);
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) throw new IpsenavError(Codes.INVALID_ARGUMENT, `extract 第 ${index + 1} 个字段缺少 name`);

  const field = { name };
  if (typeof raw.selector === 'string' && raw.selector.trim()) field.selector = raw.selector.trim();
  if (typeof raw.label === 'string' && raw.label.trim()) field.label = raw.label.trim();
  if (typeof raw.attr === 'string' && raw.attr.trim()) field.attr = raw.attr.trim();
  if (typeof raw.prop === 'string' && raw.prop.trim()) field.prop = raw.prop.trim();
  if (!field.selector && !field.label) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `extract 字段 ${name} 需要 selector 或 label`);
  }
  return field;
}

/**
 * 生成在页面里执行的抽取表达式。
 * 独立导出是为了能在不启动浏览器的情况下单测。
 */
export function buildExtractExpression(spec) {
  return PAGE_EXTRACT.replace('__SPEC__', () => JSON.stringify(spec));
}

/** 在会话里执行一次抽取，并按预算裁剪。 */
export async function extract(session, raw = {}) {
  const spec = normalizeSpec(raw);
  const value = await session.eval(buildExtractExpression(spec), { world: 'isolated' });
  if (value?.error === 'SCOPE_NOT_FOUND') {
    throw new IpsenavError(Codes.TARGET_GONE, `extract 的 scope 找不到: ${spec.scope}`);
  }
  const result = { mode: spec.mode, scope: spec.scope, ...value };
  return fitBudget(result, spec.maxChars);
}

/** 超过 maxChars 时从尾部丢条目，并把 truncated 标出来。 */
function fitBudget(result, maxChars) {
  let truncated = false;
  const size = () => Buffer.byteLength(JSON.stringify(result), 'utf8');
  const shrink = () => {
    for (const key of ['items', 'rows', 'links']) {
      if (Array.isArray(result[key]) && result[key].length > 0) {
        result[key].pop();
        truncated = true;
        return true;
      }
    }
    if (typeof result.text === 'string' && result.text.length > 400) {
      result.text = result.text.slice(0, Math.max(200, Math.floor(result.text.length * 0.6)));
      truncated = true;
      return true;
    }
    return false;
  };
  // 预留 bytes 字段本身的宽度，避免"循环内刚达标、写完 bytes 又超标"。
  while (size() + 24 > maxChars && shrink()) {
    /* 逐条瘦身 */
  }
  result.truncated = truncated;
  result.bytes = size();
  return result;
}

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/** 页面侧代码：只用 DOM 事实，不依赖任何库。 */
const PAGE_EXTRACT = String.raw`(() => {
  const SPEC = __SPEC__;
  const out = { url: location.href, title: document.title };

  const clip = (text) => (text == null ? '' : String(text)).replace(/\s+/g, ' ').trim().slice(0, 500);
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const read = (el, field) => {
    if (!el) return null;
    if (field.attr) return el.getAttribute(field.attr);
    if (field.prop) return el[field.prop] ?? null;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'input') {
      const type = (el.type || '').toLowerCase();
      if (type === 'checkbox' || type === 'radio') return Boolean(el.checked);
      return el.value ?? '';
    }
    if (tag === 'select') return el.selectedOptions && el.selectedOptions[0] ? clip(el.selectedOptions[0].textContent) : null;
    if (tag === 'textarea') return el.value ?? '';
    return clip(el.innerText ?? el.textContent);
  };

  let scope = document.body;
  if (SPEC.scope !== 'body') {
    try { scope = document.querySelector(SPEC.scope); } catch { scope = null; }
    if (!scope) { out.error = 'SCOPE_NOT_FOUND'; return out; }
  }

  if (SPEC.mode === 'fields') {
    out.items = SPEC.fields.map((field) => {
      let el = null;
      let count = 0;
      try {
        if (field.selector) {
          const list = Array.from(scope.querySelectorAll(field.selector));
          count = list.length;
          el = list[0] || null;
        }
        if (!el && field.label) {
          const label = Array.from(document.querySelectorAll('label')).find((node) => {
            const text = clip(node.textContent);
            return text === field.label || text.includes(field.label);
          });
          if (label) {
            el = label.control
              || (label.htmlFor ? document.getElementById(label.htmlFor) : null)
              || (label.parentElement ? label.parentElement.querySelector('input, select, textarea') : null)
              || null;
          }
        }
      } catch { el = null; }
      return { name: field.name, value: read(el, field), count };
    });
  } else if (SPEC.mode === 'table') {
    let rows = [];
    try { rows = Array.from(scope.querySelectorAll(SPEC.rowsSelector)); } catch { rows = []; }
    out.total = rows.length;
    out.rows = rows.slice(0, SPEC.limit).map((row) => {
      const item = {};
      for (const field of SPEC.fields) {
        let el = null;
        try { el = field.selector ? row.querySelector(field.selector) : row; } catch { el = null; }
        item[field.name] = read(el, field);
      }
      return item;
    });
  } else if (SPEC.mode === 'links') {
    const seen = new Set();
    const links = [];
    for (const anchor of scope.querySelectorAll('a[href]')) {
      if (!SPEC.includeHidden && !visible(anchor)) continue;
      const href = anchor.href;
      if (!href || href.startsWith('javascript:') || seen.has(href)) continue;
      seen.add(href);
      links.push({ text: clip(anchor.innerText) || clip(anchor.getAttribute('aria-label')), href });
      if (links.length >= SPEC.limit) break;
    }
    out.links = links;
    out.total = links.length;
  } else if (SPEC.mode === 'text') {
    const raw = scope.innerText ?? scope.textContent ?? '';
    out.text = raw.replace(/\n{3,}/g, '\n\n').trim().slice(0, SPEC.maxChars);
    out.total = out.text.length;
  }

  return out;
})()`;
