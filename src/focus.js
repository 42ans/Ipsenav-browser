/**
 * 观察焦点：把调用方给的"找什么"编译成确定性匹配器。
 *
 * 支持：正则 / 字面量 / 角色 / 区域（文档坐标）/ ref / 可见性 / 交互性，
 * 以及 all / any / not 组合。核心不调用任何模型。
 */
import { IpsenavError, Codes } from './errors.js';

const MAX_PATTERN = 256;
const MAX_DEPTH = 5;
const ALLOWED = new Set(['regex', 'flags', 'text', 'role', 'ref', 'region', 'visible', 'interactive', 'all', 'any', 'not']);

/**
 * @param {string|object} spec
 * @returns {object} 匹配器
 */
export function normalizeFocus(spec) {
  if (spec === undefined || spec === null) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus 不能为空：需要正则字符串，或 {regex|text|role|ref|region|visible|interactive|all|any|not}');
  }
  if (typeof spec === 'string') {
    return leaf({ regex: compileRegex(spec, '') });
  }
  return compileObject(spec, 0);
}

function compileObject(spec, depth) {
  if (depth > MAX_DEPTH) throw new IpsenavError(Codes.INVALID_ARGUMENT, `focus 嵌套超过 ${MAX_DEPTH} 层`);
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus 必须是字符串或对象');
  }

  const unknown = Object.keys(spec).filter((key) => !ALLOWED.has(key));
  if (unknown.length > 0) {
    throw new IpsenavError(
      Codes.INVALID_ARGUMENT,
      `focus 不支持字段: ${unknown.join(', ')}；可用字段: ${[...ALLOWED].join(', ')}`,
    );
  }

  const matcher = {};

  if (spec.regex !== undefined) {
    if (typeof spec.regex !== 'string') throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.regex 必须是字符串');
    matcher.regex = compileRegex(spec.regex, normalizeFlags(spec.flags));
    matcher.source = { regex: spec.regex, flags: normalizeFlags(spec.flags) };
  } else if (spec.text !== undefined) {
    if (typeof spec.text !== 'string' || spec.text.length === 0) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.text 必须是非空字符串');
    }
    matcher.regex = compileRegex(escapeRegExp(spec.text), 'i');
    matcher.source = { text: spec.text };
  } else if (spec.flags !== undefined) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.flags 只能和 focus.regex 一起使用');
  }

  if (spec.role !== undefined) {
    if (typeof spec.role !== 'string' || !spec.role.trim()) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.role 必须是非空字符串');
    }
    matcher.role = spec.role.trim().toLowerCase();
    matcher.source = { ...(matcher.source ?? {}), role: matcher.role };
  }

  if (spec.ref !== undefined) {
    if (typeof spec.ref !== 'string' || !spec.ref.trim()) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.ref 必须是非空字符串');
    }
    matcher.ref = spec.ref.trim();
    matcher.source = { ...(matcher.source ?? {}), ref: matcher.ref };
  }

  if (spec.region !== undefined) {
    matcher.region = normalizeRegion(spec.region);
    matcher.source = { ...(matcher.source ?? {}), region: matcher.region };
  }

  if (spec.visible !== undefined) {
    if (typeof spec.visible !== 'boolean') throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.visible 必须是布尔值');
    matcher.visible = spec.visible;
    matcher.source = { ...(matcher.source ?? {}), visible: spec.visible };
  }

  if (spec.interactive !== undefined) {
    if (typeof spec.interactive !== 'boolean') {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.interactive 必须是布尔值');
    }
    matcher.interactive = spec.interactive;
    matcher.source = { ...(matcher.source ?? {}), interactive: spec.interactive };
  }

  const combinators = ['all', 'any', 'not'].filter((key) => spec[key] !== undefined);
  if (combinators.length > 0 && (combinators.length > 1 || Object.keys(spec).length > 1)) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus 的 all / any / not 不能与其它条件或彼此组合在同一层');
  }

  if (spec.all !== undefined) {
    if (!Array.isArray(spec.all) || spec.all.length === 0) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.all 必须是非空数组');
    }
    return {
      kind: 'all',
      items: spec.all.map((item) => compileObject(item, depth + 1)),
      source: { all: spec.all },
    };
  }

  if (spec.any !== undefined) {
    if (!Array.isArray(spec.any) || spec.any.length === 0) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.any 必须是非空数组');
    }
    return {
      kind: 'any',
      items: spec.any.map((item) => compileObject(item, depth + 1)),
      source: { any: spec.any },
    };
  }

  if (spec.not !== undefined) {
    return { kind: 'not', item: compileObject(spec.not, depth + 1), source: { not: spec.not } };
  }

  const hasCondition = ['regex', 'text', 'role', 'ref', 'region', 'visible', 'interactive'].some(
    (key) => spec[key] !== undefined,
  );
  if (!hasCondition) {
    throw new IpsenavError(
      Codes.INVALID_ARGUMENT,
      'focus 至少要有一个条件：regex / text / role / ref / region / visible / interactive / all / any / not',
    );
  }

  return {
    kind: 'leaf',
    regex: matcher.regex ?? null,
    role: matcher.role ?? null,
    ref: matcher.ref ?? null,
    region: matcher.region ?? null,
    visible: matcher.visible ?? null,
    interactive: matcher.interactive ?? null,
    source: matcher.source,
  };
}

function leaf({ regex }) {
  return { kind: 'leaf', regex, role: null, ref: null, region: null, visible: null, interactive: null, source: { regex: regex.source, flags: regex.flags } };
}

function compileRegex(source, flags) {
  if (typeof source !== 'string' || source.length === 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus 正则不能为空');
  }
  if (source.length > MAX_PATTERN) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `focus 正则过长（${source.length} > ${MAX_PATTERN} 字符）`);
  }
  try {
    return new RegExp(source, flags);
  } catch (error) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `focus 正则编译失败: ${error.message}`);
  }
}

function normalizeFlags(flags) {
  if (flags === undefined || flags === null) return '';
  if (typeof flags !== 'string' || !/^[ims]*$/.test(flags) || new Set(flags).size !== flags.length) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.flags 只允许 i / m / s，且不能重复');
  }
  return flags;
}

function normalizeRegion(region) {
  if (!Array.isArray(region) || region.length !== 4 || !region.every((value) => Number.isFinite(value))) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.region 需要 [x, y, w, h]（文档坐标，CSS 像素）');
  }
  if (region[2] <= 0 || region[3] <= 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'focus.region 的宽高必须大于 0');
  }
  return region.map(Number);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 一个节点是否命中焦点。
 * @param {object} node 索引节点（含 role / interactive / docBox / searchText / backendNodeId）
 * @param {object} matcher
 * @param {{isVisible?: (node: object) => boolean, refBackendId?: number|null}} ctx
 */
export function matchNode(node, matcher, ctx = {}) {
  if (!matcher) return true;

  if (matcher.kind === 'all') return matcher.items.every((item) => matchNode(node, item, ctx));
  if (matcher.kind === 'any') return matcher.items.some((item) => matchNode(node, item, ctx));
  if (matcher.kind === 'not') return !matchNode(node, matcher.item, ctx);

  if (matcher.role && node.role !== matcher.role) return false;
  if (matcher.interactive === true && !node.interactive) return false;
  if (matcher.visible === true && !ctx.isVisible?.(node)) return false;
  if (matcher.region && !intersects(node.docBox, matcher.region)) return false;
  if (matcher.ref && node.backendNodeId !== ctx.refBackendId) return false;
  if (matcher.regex && !matcher.regex.test(node.searchText)) return false;
  return true;
}

/**
 * OCR 文本的匹配：只使用文本条件，忽略 DOM 专属条件（角色/区域/ref/可见性）。
 * 没有文本条件的节点不参与 OCR 命中，避免 {role:"button"} 误配所有 OCR 行。
 */
export function matchText(matcher, text) {
  if (!matcher) return false;
  if (matcher.kind === 'all') return matcher.items.every((item) => matchText(item, text));
  if (matcher.kind === 'any') return matcher.items.some((item) => matchText(item, text));
  if (matcher.kind === 'not') return !matchText(matcher.item, text);
  if (!matcher.regex) return false;
  if (matcher.regex.test(text)) return true;
  // OCR 常在汉字间夹空格；去掉空白再试一次。
  return matcher.regex.test(String(text).replace(/\s+/g, ''));
}

/** 回显给调用方（去掉 RegExp 对象）。 */
export function describeFocus(matcher) {
  if (!matcher) return null;
  return matcher.source ?? null;
}

function intersects(a, b) {
  return !(a[0] + a[2] < b[0] || a[1] + a[3] < b[1] || a[0] > b[0] + b[2] || a[1] > b[1] + b[3]);
}

export const FOCUS_LIMITS = { MAX_PATTERN, MAX_DEPTH };
