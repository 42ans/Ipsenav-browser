/**
 * 观察：索引 + 渐进式披露。
 *
 * - `outline`（默认）：地图 + 视口样本（≤20 节点 / ≤6KB）
 * - `focus`：在全局索引上按焦点匹配，分页返回（可带上下文）
 * - `cursor`：按文档顺序分页
 * - `semantic`：兼容档，视口全量（≤200 节点 / ≤20KB）
 * - `thumb` / `region`：视觉层（L1/L2）
 * - `ocr`：截图 OCR，返回行/词与可点击坐标
 *
 * 设计要点：索引只在会话内缓存，查询按当前滚动计算可见性；
 * ref 只在一次观察内有效；所有输出都有硬预算。
 */

import { IpsenavError, Codes } from './errors.js';
import { normalizeFocus, matchNode, matchText, describeFocus } from './focus.js';
import { ocrImage } from './ocr.js';

const MAX_SNAPSHOTS = 5;

const SKIP_ROLES = new Set([
  'none',
  'generic',
  'RootWebArea',
  'WebArea',
  'InlineTextBox',
  'LineBreak',
  'presentation',
  'ignored',
]);

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'option',
  'slider',
  'spinbutton',
  'treeitem',
]);

const EDITABLE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

const MAX_SEMANTIC_NODES = 200;
const MAX_SEMANTIC_BYTES = 20000;
const MAX_OUTLINE_NODES = 20;
const MAX_OUTLINE_BYTES = 6000;
const MAX_COMPACT_NODES = 60;
const MAX_COMPACT_BYTES = 6000;
const MAX_FOCUS_NODES = 200;
const DEFAULT_FOCUS_LIMIT = 20;
const MAX_SECTIONS = 20;
const INDEX_TTL_MS = 2000;
const MAX_OCR_LINES = 100;
const POINT_FALLBACK_HINT =
  '若画面里明显有控件却定位不到（封闭 shadow DOM/跨域 iframe/Canvas）：先 frame.list 看有无可切换 frame，否则截图量视口坐标，用 act {op:"click",point:[x,y]}';
const MAX_OCR_BYTES = 8000;
const MAX_OCR_SUMMARY_LINES = 30;
const MAX_OCR_MATCHES = 20;

/** @param {import('./session.js').Session} session */
export async function observe(session, options = {}) {
  const level = resolveLevel(options);
  session.ocrRefs.clear();

  if (options.base && options.focus) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'base 只能和 level:"semantic" 一起用，不能和 focus 组合');
  }

  if (level === 'thumb' || level === 'region') {
    return captureView(session, level, options);
  }
  if (level === 'ocr') {
    return captureOcrLevel(session, options);
  }
  if (level === 'brief') {
    if (String(options.task ?? '').trim().length < 2) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'level:"brief" 需要 task（要模型回答/总结的问题）');
    }
    if (options.mode && !['auto', 'lookup', 'summary'].includes(options.mode)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'brief.mode 只能是 auto / lookup / summary');
    }
    // 先确认配置，避免没 key 还白建一遍索引。
    const { resolveLlmConfig } = await import('./llm.js');
    resolveLlmConfig(options.llm ?? {});
    const snapshotId = `s_${Date.now().toString(36)}_${++session.snapshotSeq}`;
    const meta = await pageMeta(session);
    const index = await getIndex(session, meta, options);
    const outline = await buildOutline(session, meta, index, snapshotId, {});
    const { runBrief } = await import('./observer.js');
    return runBrief(session, { meta, index, outline, snapshotId, options });
  }
  if (level !== 'outline' && level !== 'focus' && level !== 'cursor' && level !== 'semantic' && level !== 'compact') {
    throw new IpsenavError(
      Codes.UNSUPPORTED,
      `暂不支持的观察级别: ${level}（可用 outline / compact / focus / cursor / semantic / brief / thumb / region / ocr）`,
    );
  }

  // 每次观察都让上一轮的 ref 失效；OCR ref 也一样。
  session.ocrRefs.clear();

  const snapshotId = `s_${Date.now().toString(36)}_${++session.snapshotSeq}`;
  const meta = await pageMeta(session);
  const index = await getIndex(session, meta, options);
  const vis = {
    isVisible: (node) => isVisible(node, meta),
    refBackendId: resolveRefBackend(session, options.focus),
  };

  let result;
  if (level === 'outline') result = await buildOutline(session, meta, index, snapshotId, options);
  else if (level === 'compact') result = buildCompact(session, meta, index, snapshotId, options);
  else if (level === 'cursor') result = buildCursor(session, meta, index, snapshotId, options);
  else if (level === 'focus') result = await buildFocus(session, meta, index, snapshotId, options, vis);
  else result = await buildSemantic(session, meta, index, snapshotId, options);

  const visibleInteractive = index.order.filter((node) => node.interactive && isVisible(node, meta)).length;
  result.modality = modality(meta, index, visibleInteractive);

  // 整页没有可交互节点时，默认 outline 也要把"可能是 iframe / shadow / Canvas"说清楚；
  // 否则模型会以为页面真的没有按钮，转去反复 semantic 或 eval。
  if (
    visibleInteractive === 0 &&
    result.level === 'outline' &&
    index.counts.interactive === 0 &&
    result.page?.omitted === 0
  ) {
    result.hint = result.hint ? `${result.hint}；${POINT_FALLBACK_HINT}` : POINT_FALLBACK_HINT;
  }

  if (options.ocr) {
    await enrichWithOcr(session, meta, options, result, level === 'focus' ? options.focus : null);
  } else if (result.modality === 'visual') {
    result.hint = result.hint ?? '页面以画布/视频为主：用 observe({level:"ocr"}) 读文字，或 level:"thumb" 看画面';
  }

  if (options.events) {
    const topics = Array.isArray(options.events) ? options.events : undefined;
    result.recentEvents = session.events({ topics, limit: 20 });
  }

  // 调用方给了字符预算时就按字符裁：比固定字节上限更贴合"这次只想看一点点"。
  if (options.maxChars !== undefined && options.maxChars !== null) {
    fitChars(session, result, clamp(options.maxChars, 500, 60000), options.limit);
  }

  return level === 'semantic' && options.base ? result : stripInternal(result);
}

/** 按字符预算裁节点；只用于带 page.nodes 的语义档，不碰图片/OCR/brief。 */
function fitChars(session, result, maxChars, limit) {
  const nodes = result.page?.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) return;
  const before = nodes.length;
  while (nodes.length > 1 && JSON.stringify(result).length > maxChars) {
    nodes.pop();
  }
  if (nodes.length === before) return;
  assignRefs(session, nodes, result.snapshotId);
  result.page.shown = nodes.length;
  result.page.omitted = (result.page.omitted ?? 0) + (before - nodes.length);
  result.truncated = true;
  // focus / cursor 靠 next 翻页；裁掉尾部后要把下一页的 offset 推到位。
  if (result.level === 'focus' || result.level === 'cursor') {
    const offset = result.page.offset ?? 0;
    const total = result.page.total ?? 0;
    const rest = Math.max(0, total - offset - nodes.length);
    const pageSize = result.next?.limit ?? clamp(limit ?? DEFAULT_FOCUS_LIMIT, 1, MAX_FOCUS_NODES);
    result.next = rest > 0 ? { offset: offset + nodes.length, limit: pageSize } : null;
  }
  const note = `已按 maxChars 截断到 ${nodes.length} 个节点`;
  result.hint = result.hint ? `${result.hint}；${note}` : note;
}

function resolveLevel(options) {
  if (options.level) return options.level;
  if (options.base) return 'semantic';
  if (options.focus) return 'focus';
  if (options.task) return 'brief';
  return 'outline';
}

function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, Math.trunc(number)));
}

async function pageMeta(session) {
  return session.eval(`(() => {
    const view = (el) => {
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height];
    };
    return {
      url: location.href,
      title: document.title,
      sx: scrollX,
      sy: scrollY,
      w: innerWidth,
      h: innerHeight,
      dpr: devicePixelRatio,
      focused: document.hasFocus(),
      visible: document.visibilityState === 'visible',
      scrollHeight: document.documentElement.scrollHeight,
      canvas: [...document.querySelectorAll('canvas, video')].map(view).filter((r) => r[2] > 0 && r[3] > 0),
    };
  })()`);
}

async function getIndex(session, meta, options) {
  const cached = session.observationIndex;
  const fresh = options.fresh === true;
  const version = await session.mutationVersion();
  const sameVersion = version >= 0 && cached?.mutationVersion === version;
  const withinTtl = version < 0 && cached && Date.now() - cached.builtAt < INDEX_TTL_MS;
  if (!fresh && cached && cached.url === meta.url && (sameVersion || withinTtl)) {
    return cached;
  }

  let index;
  if (typeof session.capturePageIndex === 'function') {
    index = await session.capturePageIndex(meta, options);
  } else {
    const [domSnapshot, axTree] = await Promise.all([
      session.send('DOMSnapshot.captureSnapshot', { computedStyles: [], includePaintOrder: false, includeDOMRects: false }),
      session.send('Accessibility.getFullAXTree', {}),
    ]);
    index = buildIndex(domSnapshot, axTree, meta);
  }
  index.mutationVersion = await session.mutationVersion();
  session.observationIndex = index;
  return index;
}

function buildIndex(domSnapshot, axTree, meta) {
  const layoutByBackend = buildLayoutMap(domSnapshot);
  const byAx = new Map();
  const nodes = [];

  for (const ax of axTree.nodes ?? []) {
    if (ax.ignored) continue;
    const role = ax.role?.value;
    if (!role || SKIP_ROLES.has(role)) continue;

    const backendNodeId = ax.backendDOMNodeId;
    if (!backendNodeId) continue;

    const layout = layoutByBackend.get(backendNodeId);
    if (!layout) continue;

    const [x, y, w, h] = layout;
    if (w < 2 || h < 2) continue;

    const name = normalizeText(ax.name?.value ?? '').slice(0, 1000);
    const value = ax.value?.value;
    const interactive = INTERACTIVE_ROLES.has(role);
    if (!interactive && !name) continue;

    const props = toProps(ax.properties);
    const states = ['visible', 'enabled'];
    if (!props.disabled) {
      // enabled 已在上面加入；这里只补状态
    } else {
      states.splice(1, 1);
    }
    if (EDITABLE_ROLES.has(role) && !props.readonly) states.push('editable');
    if (props.focused === true) states.push('focused');
    if (props.checked === true || props.checked === 'true') states.push('checked');
    if (props.selected === true) states.push('selected');

    const node = {
      axId: ax.nodeId,
      parentAxId: ax.parentId ?? null,
      childAxIds: ax.childIds ?? [],
      backendNodeId,
      role,
      name,
      value: value === null || value === undefined ? null : String(value).slice(0, 1000),
      docBox: [x, y, w, h],
      states,
      actions: actionsFor(role),
      interactive,
      priority: interactive ? 0 : role === 'StaticText' ? 2 : 1,
      searchText: `${name}\n${value === null || value === undefined ? '' : String(value)}`,
    };
    nodes.push(node);
    byAx.set(node.axId, node);
  }

  // 同一 backendNodeId 可能出现多个 AX 节点（例如带 label 的控件），保留语义最高的一个。
  const deduped = new Map();
  for (const node of nodes) {
    const previous = deduped.get(node.backendNodeId);
    if (!previous || node.priority < previous.priority) deduped.set(node.backendNodeId, node);
  }
  const finalNodes = [...deduped.values()];
  const finalByAx = new Map(finalNodes.map((node) => [node.axId, node]));

  const order = [...finalNodes].sort(
    (a, b) => a.priority - b.priority || a.docBox[1] - b.docBox[1] || a.docBox[0] - b.docBox[0],
  );
  return {
    builtAt: Date.now(),
    url: meta.url,
    nodes: finalNodes,
    order,
    byAx: finalByAx,
    byBackend: new Map(finalNodes.map((node) => [node.backendNodeId, node])),
    counts: {
      nodes: finalNodes.length,
      interactive: finalNodes.filter((node) => node.interactive).length,
      text: finalNodes.filter((node) => node.role === 'StaticText').length,
    },
  };
}

/** 只保留最近几个快照的节点表，供 base 增量使用。 */
function remember(session, snapshotId, nodes, meta) {
  const map = new Map(nodes.map((node) => [node.backendNodeId, node]));
  session.snapshots.set(snapshotId, { nodes: map, meta, at: Date.now() });
  while (session.snapshots.size > MAX_SNAPSHOTS) {
    const oldest = session.snapshots.keys().next().value;
    session.snapshots.delete(oldest);
  }
}

function resolveRefBackend(session, focus) {
  const ref = findRef(focus);
  if (!ref) return null;
  const entry = session.refs.get(ref);
  if (!entry) {
    throw new IpsenavError(Codes.TARGET_GONE, `未知或已失效的 ref: ${ref}，请重新 observe`);
  }
  return entry.backendNodeId;
}

function findRef(spec) {
  if (!spec || typeof spec !== 'object') return null;
  if (typeof spec.ref === 'string') return spec.ref;
  for (const key of ['all', 'any']) {
    if (Array.isArray(spec[key])) {
      for (const item of spec[key]) {
        const found = findRef(item);
        if (found) return found;
      }
    }
  }
  if (spec.not) return findRef(spec.not);
  return null;
}

function isVisible(node, meta) {
  const [x, y, w, h] = node.docBox;
  return !(x + w < meta.sx || y + h < meta.sy || x > meta.sx + meta.w || y > meta.sy + meta.h);
}

function viewportBox(node, meta) {
  return [node.docBox[0] - meta.sx, node.docBox[1] - meta.sy, node.docBox[2], node.docBox[3]];
}

function viewportOf(meta) {
  return { w: meta.w, h: meta.h, dpr: meta.dpr, scrollX: meta.sx, scrollY: meta.sy };
}

function commonState(session, meta) {
  return {
    viewport: viewportOf(meta),
    window: { focused: Boolean(meta.focused), visible: Boolean(meta.visible) },
    dialogs: session.dialogs.slice(-5).map((dialog) => ({ type: dialog.type, message: dialog.message })),
    state: { loading: session.loading, dialogs: session.dialogs.length },
  };
}

function outlineHint(total) {
  if (total > 200) {
    return `页面较大（${total} 个节点）：找具体内容用 focus（正则/角色）只回命中，或 level:'cursor' 分页`;
  }
  return '要操作控件用 compact；找特定内容用 focus（正则/角色），它只回命中节点';
}

async function buildOutline(session, meta, index, snapshotId, options = {}) {
  const visible = index.order.filter((node) => isVisible(node, meta));
  const sample = visible.slice(0, MAX_OUTLINE_NODES).map((node) => toNode(session, node, meta, snapshotId));
  const structure = await readStructure(session);

  const sections = buildSections(index, structure.sections ?? []);
  const snapshot = {
    level: 'outline',
    snapshotId,
    capturedAt: Date.now(),
    ...commonState(session, meta),
    page: {
      url: meta.url,
      title: meta.title,
      scrollHeight: Number.isFinite(structure.scrollHeight) ? structure.scrollHeight : meta.scrollHeight,
      nodes: sample,
      total: index.order.length,
      shown: sample.length,
      omitted: index.order.length - sample.length,
    },
    outline: {
      counts: { ...index.counts, visible: visible.length },
      sections,
      activeElement: structure.activeElement ?? null,
    },
  };

  assignRefs(session, snapshot.page.nodes, snapshotId);
  if (options.occlusion) await markOcclusion(session, snapshot.page.nodes, meta);
  fitNodes(session, snapshot, MAX_OUTLINE_BYTES, 5, meta, snapshotId);
  while (JSON.stringify(snapshot).length > MAX_OUTLINE_BYTES && snapshot.outline.sections.length > 0) {
    snapshot.outline.sections.pop();
  }
  if (snapshot.page.omitted > 0) snapshot.hint = outlineHint(index.order.length);
  snapshot.truncated = snapshot.page.omitted > 0;

  // 兼容 base：默认 outline 也留一份"语义基线"，让 observe({base}) 仍可做增量。
  const baseline = visible.slice(0, MAX_SEMANTIC_NODES).map((node) => toNode(session, node, meta, snapshotId));
  remember(session, snapshotId, baseline, meta);
  return snapshot;
}

/**
 * compact：只列可交互元素，扁平、短标签、不重复状态词。
 * 定位是"outline 的 20 个节点不够、semantic 的 200 个又太吵"之间的那一档。
 */
function buildCompact(session, meta, index, snapshotId) {
  const visibleInteractive = index.order.filter((node) => node.interactive && isVisible(node, meta));
  let full = visibleInteractive.slice(0, MAX_COMPACT_NODES).map((node) => toNode(session, node, meta, snapshotId));
  assignRefs(session, full, snapshotId);

  const snapshot = {
    level: 'compact',
    snapshotId,
    capturedAt: Date.now(),
    ...commonState(session, meta),
    page: {
      url: meta.url,
      title: meta.title,
      total: index.order.length,
      interactive: visibleInteractive.length,
      nodes: [],
      shown: 0,
      omitted: 0,
    },
  };

  const slim = (node) => {
    const item = { ref: node.ref, role: node.role, name: node.name.slice(0, 80) };
    if (node.value) item.value = String(node.value).slice(0, 80);
    if (Array.isArray(node.states) && !node.states.includes('enabled')) item.disabled = true;
    return item;
  };

  snapshot.page.nodes = full.map(slim);
  let guard = 0;
  while (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_COMPACT_BYTES && full.length > 5 && guard < 200) {
    guard += 1;
    full = full.slice(0, -1);
    assignRefs(session, full, snapshotId);
    snapshot.page.nodes = full.map(slim);
  }
  snapshot.page.shown = full.length;
  snapshot.page.omitted = Math.max(0, visibleInteractive.length - full.length);
  if (visibleInteractive.length === 0) {
    snapshot.hint = `没有可交互节点。${POINT_FALLBACK_HINT}`;
  } else if (snapshot.page.omitted > 0) {
    snapshot.hint = `可交互元素较多（${visibleInteractive.length} 个）：用 focus 精确查找，或 level:"cursor" 分页`;
  }
  snapshot.truncated = snapshot.page.omitted > 0;
  remember(session, snapshotId, full, meta);
  return snapshot;
}

async function readStructure(session) {
  return session.eval(`(() => {
    const selector = 'h1,h2,h3,h4,h5,h6,main,nav,header,footer,aside,form,table,dialog,[role="main"],[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[role="search"],[role="dialog"],[role="region"],[role="tablist"]';
    const sections = [];
    for (const el of document.querySelectorAll(selector)) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role');
      let name = el.getAttribute('aria-label') || '';
      if (!name && /^h[1-6]$/.test(tag)) name = el.innerText || '';
      if (!name && tag === 'table') name = el.querySelector('caption')?.innerText || '';
      sections.push({
        kind: role || tag,
        name: String(name).replace(/\\s+/g, ' ').trim().slice(0, 80),
        docBox: [rect.left + scrollX, rect.top + scrollY, rect.width, rect.height],
      });
      if (sections.length >= 60) break;
    }
    const active = document.activeElement;
    return {
      scrollHeight: document.documentElement.scrollHeight,
      sections,
      activeElement: active && active !== document.body && active !== document.documentElement ? {
        tag: active.tagName.toLowerCase(),
        id: active.id || null,
        role: active.getAttribute('role'),
        name: String(active.getAttribute('aria-label') || active.getAttribute('placeholder') || active.innerText || '')
          .replace(/\\s+/g, ' ').trim().slice(0, 80) || null,
      } : null,
    };
  })()`);
}

function buildSections(index, rawSections) {
  const withCounts = rawSections.map((section) => {
    const [x, y, w, h] = section.docBox;
    let interactive = 0;
    for (const node of index.order) {
      if (!node.interactive) continue;
      const cy = node.docBox[1] + node.docBox[3] / 2;
      const cx = node.docBox[0] + node.docBox[2] / 2;
      if (cy >= y && cy <= y + h && cx >= x && cx <= x + w) interactive += 1;
    }
    return { ...section, interactive };
  });

  return withCounts
    .sort((a, b) => b.docBox[2] * b.docBox[3] - a.docBox[2] * a.docBox[3])
    .slice(0, MAX_SECTIONS)
    .sort((a, b) => a.docBox[1] - b.docBox[1]);
}

async function buildSemantic(session, meta, index, snapshotId, options) {
  const visible = index.order.filter((node) => isVisible(node, meta));
  const kept = visible.slice(0, MAX_SEMANTIC_NODES);
  kept.sort((a, b) => a.docBox[1] - b.docBox[1] || a.docBox[0] - b.docBox[0]);

  const nodes = kept.map((node) => toNode(session, node, meta, snapshotId));
  assignRefs(session, nodes, snapshotId);

  if (options.occlusion) {
    await markOcclusion(session, nodes, meta);
  }

  const snapshot = {
    level: 'semantic',
    snapshotId,
    capturedAt: Date.now(),
    ...commonState(session, meta),
    page: {
      url: meta.url,
      title: meta.title,
      nodes,
      total: visible.length,
      shown: nodes.length,
      omitted: visible.length - nodes.length,
    },
    truncated: visible.length > nodes.length,
  };

  fitNodes(session, snapshot, MAX_SEMANTIC_BYTES, 20, meta, snapshotId);
  remember(session, snapshotId, nodes, meta);

  if (options.base) {
    return diffSnapshot(session, options.base, snapshotId, nodes, meta, snapshot);
  }
  return snapshot;
}

function buildCursor(session, meta, index, snapshotId, options) {
  const limit = clamp(options.limit ?? DEFAULT_FOCUS_LIMIT, 1, MAX_FOCUS_NODES);
  const offset = clamp(options.offset ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const selected = index.order.slice(offset, offset + limit).map((node) => toNode(session, node, meta, snapshotId));
  assignRefs(session, selected, snapshotId);

  const total = index.order.length;
  return {
    level: 'cursor',
    snapshotId,
    capturedAt: Date.now(),
    ...commonState(session, meta),
    page: {
      url: meta.url,
      title: meta.title,
      nodes: selected,
      total,
      shown: selected.length,
      offset,
      omitted: Math.max(0, total - offset - selected.length),
    },
    next: offset + selected.length < total ? { offset: offset + selected.length, limit } : null,
  };
}

async function buildFocus(session, meta, index, snapshotId, options, vis) {
  const matcher = normalizeFocus(options.focus);
  const limit = clamp(options.limit ?? DEFAULT_FOCUS_LIMIT, 1, MAX_FOCUS_NODES);
  const offset = clamp(options.offset ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const depth = clamp(options.depth ?? 0, 0, 2);

  const matched = index.order.filter((node) => matchNode(node, matcher, vis));
  const total = matched.length;
  const selected = matched.slice(offset, offset + limit);

  let nodes = selected.map((node) => ({ ...node, rel: depth > 0 ? 'match' : null }));
  if (depth > 0 && selected[0]) {
    const context = contextNodes(index, selected[0], depth);
    const seen = new Set(nodes.map((node) => node.backendNodeId));
    const merged = [...context.filter((node) => !seen.has(node.backendNodeId)), ...nodes];
    nodes = merged.slice(0, limit + depth * 2 + 5);
  }

  const output = nodes.map((node) => toNode(session, node, meta, snapshotId));
  for (let i = 0; i < output.length; i += 1) {
    if (nodes[i]?.rel) output[i].rel = nodes[i].rel;
  }
  assignRefs(session, output, snapshotId);

  if (options.occlusion) await markOcclusion(session, output, meta);

  const shown = selected.length;
  const hint = (() => {
    if (total === 0) {
      const base = `没有匹配；页面共有 ${index.order.length} 个节点。可用 level:"outline" 看结构，或放宽 focus（例如去掉角色/区域限制）`;
      return index.counts.interactive === 0 ? `${base}。${POINT_FALLBACK_HINT}` : base;
    }
    if (output.length > 0 && output.every((node) => node.visible === false)) {
      return '命中位于视口外；locate / click 会自动滚动到目标';
    }
    if (offset + shown < total) return `还有 ${total - offset - shown} 个匹配，用 next.offset 继续`;
    return undefined;
  })();

  return {
    level: 'focus',
    snapshotId,
    capturedAt: Date.now(),
    ...commonState(session, meta),
    page: {
      url: meta.url,
      title: meta.title,
      nodes: output,
      total,
      shown,
      offset,
      context: output.length - Math.min(shown, output.length),
      omitted: Math.max(0, total - offset - shown),
    },
    focus: describeFocus(matcher),
    next: offset + shown < total ? { offset: offset + shown, limit } : null,
    ...(hint ? { hint } : {}),
  };
}

/** 焦点上下文：祖先链（由外到内）+ 直接子节点。 */
function contextNodes(index, node, depth) {
  const result = [];
  let current = node;
  const ancestors = [];
  for (let i = 0; i < depth; i += 1) {
    if (!current?.parentAxId) break;
    const parent = index.byAx.get(current.parentAxId);
    if (!parent) break;
    ancestors.unshift(parent);
    current = parent;
  }
  for (const ancestor of ancestors) result.push({ ...ancestor, rel: 'ancestor' });
  result.push({ ...node, rel: 'match' });
  for (const childId of node.childAxIds ?? []) {
    const child = index.byAx.get(childId);
    if (child) result.push({ ...child, rel: 'descendant' });
  }
  return result;
}

function toNode(session, node, meta, snapshotId) {
  const box = viewportBox(node, meta);
  const visible = isVisible(node, meta);
  const output = {
    ref: null,
    role: node.role,
    name: node.name.slice(0, 300),
    box: box.map(round2),
    value: node.value === null ? null : node.value.slice(0, 300),
    states: node.states,
    actions: node.actions,
    backendNodeId: node.backendNodeId,
  };
  if (!visible) {
    output.visible = false;
    output.docBox = node.docBox.map(round2);
  }
  return output;
}

function assignRefs(session, nodes, snapshotId) {
  session.refs.clear();
  nodes.forEach((node, index) => {
    const ref = `e${index + 1}`;
    node.ref = ref;
    session.refs.set(ref, { backendNodeId: node.backendNodeId, box: node.box, snapshotId });
  });
}

function stripInternal(result) {
  return {
    ...result,
    page: {
      ...result.page,
      nodes: (result.page.nodes ?? []).map(({ backendNodeId, ...rest }) => rest),
    },
  };
}

function fitNodes(session, snapshot, maxBytes, minNodes, meta, snapshotId) {
  let guard = 0;
  while (JSON.stringify(snapshot).length > maxBytes && snapshot.page.nodes.length > minNodes && guard < 500) {
    guard += 1;
    let index = -1;
    for (let i = snapshot.page.nodes.length - 1; i >= 0; i -= 1) {
      if (snapshot.page.nodes[i].role === 'StaticText') {
        index = i;
        break;
      }
    }
    if (index === -1) index = snapshot.page.nodes.length - 1;
    snapshot.page.nodes.splice(index, 1);
    snapshot.page.shown = snapshot.page.nodes.length;
    snapshot.page.omitted = Math.max(0, snapshot.page.total - snapshot.page.shown);
    assignRefs(session, snapshot.page.nodes, snapshotId);
  }
  snapshot.page.shown = snapshot.page.nodes.length;
  snapshot.page.omitted = Math.max(0, snapshot.page.total - snapshot.page.shown);
  snapshot.truncated = snapshot.page.omitted > 0;
}

/** 遮挡检测：只对可交互且在视口内的节点做，最多 40 个、总预算 800ms。 */
function markOcclusion(session, nodes, meta) {
  if (typeof session.markOcclusion === 'function') return session.markOcclusion(nodes);
  const targets = nodes.filter((node) => node.actions.length > 0 && node.visible !== false).slice(0, 40);
  if (targets.length === 0) return;

  const pending = (async () => {
    await session.send('DOM.getDocument', { depth: 0 }).catch(() => {});
    const pushed = await session.send('DOM.pushNodesByBackendIdsToFrontend', {
      backendNodeIds: targets.map((node) => node.backendNodeId),
    });
    const nodeIds = pushed.nodeIds;
    const deadline = Date.now() + 800;
    for (let i = 0; i < targets.length; i += 1) {
      if (Date.now() > deadline) break;
      const target = targets[i];
      const ownId = nodeIds?.[i];
      if (!ownId) continue;
      try {
        const hit = await session.send('DOM.getNodeForLocation', {
          x: Math.round(target.box[0] + target.box[2] / 2),
          y: Math.round(target.box[1] + target.box[3] / 2),
        });
        if (hit.nodeId && hit.nodeId !== ownId) target.covered = true;
      } catch {
        // 单个节点失败不影响整体观察
      }
    }
  })();

  // 观察路径是同步返回的；这里用微任务等待，保证 covered 在返回前写入。
  return pending;
}

function diffSnapshot(session, baseId, snapshotId, nodes, meta, snapshot) {
  const base = session.snapshots.get(baseId);
  if (!base) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `base 快照不存在或已过期: ${baseId}`);
  }

  if (base.meta.url !== meta.url) {
    return { ...stripInternal(snapshot), base: baseId, reset: true };
  }

  const current = new Map(nodes.map((node) => [node.backendNodeId, node]));
  const added = [];
  const changed = [];
  const removed = [];

  for (const [backendNodeId, node] of current) {
    const previous = base.nodes.get(backendNodeId);
    if (!previous) {
      added.push(stripNode(node));
      continue;
    }
    const fields = compareNodes(previous, node);
    if (fields.length > 0) changed.push({ ...stripNode(node), changed: fields });
  }

  for (const [backendNodeId, node] of base.nodes) {
    if (!current.has(backendNodeId)) {
      removed.push({ ref: node.ref, role: node.role, name: node.name, box: node.box });
    }
  }

  return {
    snapshotId,
    capturedAt: Date.now(),
    base: baseId,
    viewport: viewportOf(meta),
    page: {
      url: meta.url,
      title: meta.title,
      added,
      changed,
      removed,
      unchanged: nodes.length - added.length - changed.length,
    },
    window: { focused: Boolean(meta.focused), visible: Boolean(meta.visible) },
    dialogs: session.dialogs.slice(-5).map((dialog) => ({ type: dialog.type, message: dialog.message })),
    state: { loading: session.loading, dialogs: session.dialogs.length },
  };
}

function compareNodes(a, b) {
  const fields = [];
  if (a.name !== b.name) fields.push('name');
  if ((a.value ?? null) !== (b.value ?? null)) fields.push('value');
  if (a.states.join(',') !== b.states.join(',')) fields.push('states');
  if (
    Math.abs(a.box[0] - b.box[0]) > 0.5 ||
    Math.abs(a.box[1] - b.box[1]) > 0.5 ||
    Math.abs(a.box[2] - b.box[2]) > 0.5 ||
    Math.abs(a.box[3] - b.box[3]) > 0.5
  ) {
    fields.push('box');
  }
  return fields;
}

function stripNode(node) {
  const { backendNodeId, priority, ...rest } = node;
  return rest;
}

async function captureView(session, level, options) {
  const meta = await pageMeta(session);
  const dpr = meta.dpr ?? 1;

  let clip;
  let format;
  let quality;
  if (level === 'thumb') {
    const targetWidth = Number(options.width) > 0 ? Number(options.width) : 800;
    const scale = Math.min(1, targetWidth / meta.w);
    clip = { x: meta.sx, y: meta.sy, width: meta.w, height: meta.h, scale };
    format = options.format ?? 'jpeg';
    quality = options.quality ?? 60;
  } else {
    const region = options.region;
    if (!Array.isArray(region) || region.length !== 4 || !region.every((value) => Number.isFinite(value))) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'region 需要 [x, y, w, h]（视口坐标，CSS 像素）');
    }
    if (region[2] <= 0 || region[3] <= 0) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'region 的宽高必须大于 0');
    }
    const scale = Number(options.scale) > 0 ? Number(options.scale) : 2;
    clip = { x: meta.sx + region[0], y: meta.sy + region[1], width: region[2], height: region[3], scale };
    format = options.format ?? 'png';
    quality = options.quality;
  }

  const buffer = await session.screenshot({ format, quality, fullPage: true, clip });

  return {
    level,
    capturedAt: Date.now(),
    viewport: { w: meta.w, h: meta.h, dpr },
    page: { url: meta.url, title: meta.title },
    image: {
      mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
      format,
      bytes: buffer.length,
      width: Math.round(clip.width * clip.scale),
      height: Math.round(clip.height * clip.scale),
      scale: clip.scale,
      base64: buffer.toString('base64'),
    },
  };
}

/* ------------------------------ OCR ------------------------------ */

async function captureOcrLevel(session, options) {
  const meta = await pageMeta(session);
  const region = normalizeViewportRegion(options.region, meta);
  const scale = clamp(options.scale ?? 1, 0.5, 2);
  const result = await ocrRegion(session, meta, region, scale, options);

  const response = {
    level: 'ocr',
    capturedAt: Date.now(),
    viewport: viewportOf(meta),
    page: { url: meta.url, title: meta.title },
    engine: result.engine,
    lang: result.lang,
    image: {
      width: Math.round(region[2] * scale),
      height: Math.round(region[3] * scale),
      scale,
      bytes: result.bytes,
    },
    lines: result.lines,
    text: result.text.slice(0, 4000),
    modality: 'visual',
  };
  fitOcr(response);
  return response;
}

async function enrichWithOcr(session, meta, options, result, focusSpec) {
  const region = normalizeViewportRegion(options.region, meta);
  const scale = clamp(options.scale ?? 1, 0.5, 2);
  const ocr = await ocrRegion(session, meta, region, scale, options);

  result.ocr = {
    engine: ocr.engine,
    lang: ocr.lang,
    lines: ocr.lines.slice(0, MAX_OCR_SUMMARY_LINES).map((line) => ({
      text: line.text,
      box: line.box,
      docBox: line.docBox,
      point: line.point,
    })),
    text: ocr.text.slice(0, 2000),
  };

  if (ocr.lines.length > 0) result.modality = result.modality === 'dom' ? 'mixed' : result.modality;

  if (focusSpec) {
    const matcher = normalizeFocus(focusSpec);
    const matches = [];
    const seen = new Set();
    for (const line of ocr.lines) {
      for (const word of line.words) {
        if (!matchText(matcher, word.text)) continue;
        const key = `${word.text}|${word.box.join(',')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        matches.push({ text: word.text, box: word.box, docBox: word.docBox, point: word.point });
      }
      if (matches.length === 0 && matchText(matcher, line.text)) {
        matches.push({ text: line.text, box: line.box, docBox: line.docBox, point: line.point });
      }
      if (matches.length >= MAX_OCR_MATCHES) break;
    }

    if (matches.length > 0) {
      session.ocrRefs.clear();
      result.ocrMatches = matches.slice(0, MAX_OCR_MATCHES).map((match, index) => {
        const ref = `o${index + 1}`;
        session.ocrRefs.set(ref, { x: match.point[0], y: match.point[1], box: match.box });
        return { ref, text: match.text, box: match.box, point: match.point, docBox: match.docBox };
      });
      if (result.page?.total === 0) {
        result.hint = 'DOM 没有匹配，但 OCR 找到了文字；可用 ocrMatches 的 ref 或 point 点击';
      }
    }
  }
}

function normalizeViewportRegion(region, meta) {
  const value = region ?? [0, 0, meta.w, meta.h];
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) => Number.isFinite(item))) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'OCR region 需要 [x, y, w, h]（视口坐标，CSS 像素）');
  }
  if (value[2] <= 0 || value[3] <= 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'OCR region 的宽高必须大于 0');
  }
  if (value[0] < 0 || value[1] < 0 || value[0] + value[2] > meta.w || value[1] + value[3] > meta.h) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `OCR region 必须完全在视口内（${meta.w}×${meta.h}）`);
  }
  if (value[2] * value[3] > 4_000_000) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'OCR region 面积过大（上限 400 万像素）');
  }
  return value.map(Number);
}

async function ocrRegion(session, meta, region, scale, options) {
  const lang = options.lang ?? null;
  const key = `${meta.url}|${meta.sx}|${meta.sy}|${region.join(',')}|${scale}|${lang ?? ''}`;
  const cached = session.ocrCache.get(key);
  if (cached) return { ...cached, cached: true };

  const clip = { x: meta.sx + region[0], y: meta.sy + region[1], width: region[2], height: region[3], scale };
  const buffer = await session.screenshot({ format: 'png', clip });
  const raw = await ocrImage(buffer, { lang: lang ?? undefined });

  const mapBox = (box) => [region[0] + box[0] / scale, region[1] + box[1] / scale, box[2] / scale, box[3] / scale];
  const toViewport = (box) => {
    const mapped = mapBox(box);
    return {
      box: mapped.map(round2),
      docBox: [mapped[0] + meta.sx, mapped[1] + meta.sy, mapped[2], mapped[3]].map(round2),
      point: [round2(mapped[0] + mapped[2] / 2), round2(mapped[1] + mapped[3] / 2)],
    };
  };

  const lines = raw.lines.map((line) => {
    const view = toViewport(line.box);
    return {
      text: line.text,
      ...view,
      words: line.words.map((word) => ({ text: word.text, ...toViewport(word.box) })),
    };
  });

  const result = {
    engine: raw.engine,
    lang: raw.lang,
    lines,
    text: raw.text,
    bytes: buffer.length,
    ms: raw.ms,
  };

  session.ocrCache.set(key, result);
  while (session.ocrCache.size > 8) session.ocrCache.delete(session.ocrCache.keys().next().value);
  return result;
}

function fitOcr(response) {
  let guard = 0;
  while (JSON.stringify(response).length > MAX_OCR_BYTES && response.lines.length > 0 && guard < 400) {
    guard += 1;
    if (response.lines.some((line) => line.words.length > 0)) {
      const line = [...response.lines].reverse().find((entry) => entry.words.length > 0);
      line.words = [];
    } else {
      response.lines.pop();
    }
    response.text = response.lines.map((line) => line.text).join('\n').slice(0, 4000);
  }
  if (response.lines.length > MAX_OCR_LINES) {
    response.lines = response.lines.slice(0, MAX_OCR_LINES);
    response.text = response.lines.map((line) => line.text).join('\n').slice(0, 4000);
  }
}

/* ---------------------------- helpers ---------------------------- */

function modality(meta, index, visibleCount) {
  const area = meta.w * meta.h || 1;
  let canvasArea = 0;
  for (const [x, y, w, h] of meta.canvas ?? []) {
    const ix = Math.max(0, Math.min(x + w, meta.w) - Math.max(x, 0));
    const iy = Math.max(0, Math.min(y + h, meta.h) - Math.max(y, 0));
    canvasArea += ix * iy;
  }
  const ratio = canvasArea / area;
  const interactive = visibleCount ?? index.counts.interactive;
  if (ratio >= 0.3 || (ratio > 0.02 && interactive === 0)) return 'visual';
  if (ratio > 0.02) return 'mixed';
  return 'dom';
}

function buildLayoutMap(domSnapshot) {
  const map = new Map();
  for (const document of domSnapshot.documents ?? []) {
    const nodes = document.nodes;
    const layout = document.layout;
    if (!nodes || !layout) continue;

    for (let i = 0; i < layout.nodeIndex.length; i += 1) {
      const nodeIndex = layout.nodeIndex[i];
      const backendNodeId = nodes.backendNodeId?.[nodeIndex];
      if (!backendNodeId) continue;
      const rect = normalizeRect(layout.bounds?.[i]);
      if (!rect) continue;
      map.set(backendNodeId, rect);
    }
  }
  return map;
}

/**
 * 兼容两种 bounds 形态：
 * - 老版本：Quad（8 个数，四个角）
 * - Chrome 156+：Rectangle（4 个数，x/y/w/h）
 */
function normalizeRect(value) {
  if (!Array.isArray(value)) return null;
  const flat = Array.isArray(value[0]) ? value.flat() : value;
  if (!flat.every((item) => typeof item === 'number' && Number.isFinite(item))) return null;

  if (flat.length >= 8) {
    const xs = [flat[0], flat[2], flat[4], flat[6]];
    const ys = [flat[1], flat[3], flat[5], flat[7]];
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
  }
  if (flat.length === 4) return [flat[0], flat[1], flat[2], flat[3]];
  return null;
}

function toProps(properties = []) {
  const map = {};
  for (const property of properties) {
    map[property.name] = property.value?.value ?? true;
  }
  return map;
}

function actionsFor(role) {
  const actions = [];
  if (
    ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem'].includes(
      role,
    )
  ) {
    actions.push('click', 'hover');
  }
  if (EDITABLE_ROLES.has(role)) actions.push('click', 'fill');
  if (role === 'slider' || role === 'spinbutton') actions.push('click');
  return actions;
}

function normalizeText(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

export const LIMITS = {
  MAX_SEMANTIC_NODES,
  MAX_SEMANTIC_BYTES,
  MAX_OUTLINE_NODES,
  MAX_OUTLINE_BYTES,
  MAX_COMPACT_NODES,
  MAX_COMPACT_BYTES,
  MAX_FOCUS_NODES,
  MAX_OCR_LINES,
};
