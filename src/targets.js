/**
 * 目标解析：把"ref / selector / 角色+名字 / 文本 / 坐标"统一换成可点击的视口坐标。
 *
 * 设计要点：
 * - 全部走 CDP，不注入页面脚本；
 * - 坐标统一为顶层视口的 CSS 像素（iframe 内的元素按 frame 偏移换算）；
 * - 找不到就报 TARGET_NOT_FOUND，多匹配且 strict 时报 TARGET_AMBIGUOUS，不猜。
 */

import { IpsenavError, Codes } from './errors.js';
import { sleep } from './util.js';

const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'textbox']);

/** 从 box model 的 quad 里取轴对齐包围盒。 */
function quadBox(quad) {
  if (!Array.isArray(quad) || quad.length < 8) return null;
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(...xs) - x;
  const h = Math.max(...ys) - y;
  return [x, y, w, h];
}

async function getDocumentRoot(session, frameId) {
  if (!frameId) {
    const { root } = await session.send('DOM.getDocument', { depth: 0 });
    return { nodeId: root.nodeId, backendNodeId: root.backendNodeId };
  }
  const { backendNodeId: ownerBackend } = await session.send('DOM.getFrameOwner', { frameId });
  const { node } = await session.send('DOM.describeNode', { backendNodeId: ownerBackend });
  if (!node?.contentDocument) {
    throw new IpsenavError(Codes.UNSUPPORTED, `frame ${frameId} 没有可用的 contentDocument（跨进程 iframe 暂不支持）`);
  }
  return { nodeId: node.contentDocument.nodeId, backendNodeId: node.contentDocument.backendNodeId };
}

/** 一路向上，算出 frame 内容区在顶层视口里的偏移。 */
async function frameOffset(session, frameId) {
  if (!frameId) return { x: 0, y: 0 };
  const { frameTree } = await session.send('Page.getFrameTree');
  const parents = new Map();
  const walk = (node) => {
    for (const child of node.childFrames ?? []) {
      parents.set(child.frame.id, node.frame.id);
      walk(child);
    }
  };
  walk(frameTree);

  let offsetX = 0;
  let offsetY = 0;
  let current = frameId;
  const seen = new Set();
  while (current && !seen.has(current)) {
    seen.add(current);
    const parent = parents.get(current);
    if (!parent) break;
    const { backendNodeId: ownerBackend } = await session.send('DOM.getFrameOwner', { frameId: current });
    const model = await session.send('DOM.getBoxModel', { backendNodeId: ownerBackend });
    const box = quadBox(model.model.content);
    if (box) {
      offsetX += box[0];
      offsetY += box[1];
    }
    current = parent;
  }
  return { x: offsetX, y: offsetY };
}

async function boxFor(session, { nodeId, backendNodeId }, frameId, { scroll = true } = {}) {
  const target = nodeId ? { nodeId } : { backendNodeId };
  if (scroll) {
    await session.send('DOM.scrollIntoViewIfNeeded', target).catch(() => {});
    await sleep(40);
  }
  let model;
  try {
    model = await session.send('DOM.getBoxModel', target);
  } catch {
    throw new IpsenavError(
      Codes.TARGET_GONE,
      '元素已失效或不可见，请重新 observe；隐藏的 input 通常是自定义控件的底层字段，请操作可见控件（文件上传用 upload）',
    );
  }
  const local = quadBox(model.model.content);
  if (!local) throw new IpsenavError(Codes.TARGET_GONE, '元素没有可用的布局盒');
  const offset = await frameOffset(session, frameId);
  const box = [local[0] + offset.x, local[1] + offset.y, local[2], local[3]];
  return box;
}

async function hitTest(session, x, y, nodeId) {
  try {
    const hit = await session.send('DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y) });
    if (!nodeId || !hit?.nodeId) return false;
    return hit.nodeId !== nodeId;
  } catch {
    return false;
  }
}

async function resolveRef(session, ref) {
  const ocr = session.ocrRefs?.get(ref);
  if (ocr) {
    return { x: ocr.x, y: ocr.y, box: ocr.box, frameId: null, matches: 1, covered: false };
  }
  const entry = session.refs.get(ref);
  if (!entry) {
    throw new IpsenavError(
      Codes.TARGET_GONE,
      `未知或已失效的 ref: ${ref}，请重新 observe（要操作控件用 observe({level:"compact"}) 拿新 ref）`,
    );
  }
  return { backendNodeId: entry.backendNodeId, frameId: null };
}

const FRAME_RECT_HELPER = `function measure(el) {
  const r = el.getBoundingClientRect();
  let x = 0;
  let y = 0;
  let w = window;
  try {
    while (w && w.frameElement) {
      const frame = w.frameElement;
      const fr = frame.getBoundingClientRect();
      x += fr.left + frame.clientLeft;
      y += fr.top + frame.clientTop;
      w = frame.ownerDocument.defaultView;
    }
  } catch (error) {
    return null;
  }
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    x: r.left + x,
    y: r.top + y,
    w: r.width,
    h: r.height,
    covered: Boolean(hit && hit !== el && !el.contains(hit)),
  };
}`;

async function frameSelector(session, selector, frameId) {
  const expression = `(() => {
    ${FRAME_RECT_HELPER}
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    return measure(el);
  })()`;
  const measured = await session.eval(expression, { frameId });
  if (!measured) {
    throw new IpsenavError(
      Codes.TARGET_NOT_FOUND,
      `选择器未匹配到元素: ${selector}；先 observe({level:"compact"}) 确认控件存在，或改用 ref`,
    );
  }
  if (measured.unsupported) {
    throw new IpsenavError(Codes.UNSUPPORTED, '跨进程 iframe 暂不支持按元素定位');
  }
  return {
    x: measured.x + measured.w / 2,
    y: measured.y + measured.h / 2,
    box: [measured.x, measured.y, measured.w, measured.h],
    frameId,
    matches: 1,
    covered: measured.covered,
  };
}

async function frameAx(session, node, frameId) {
  if (!node?.backendDOMNodeId) throw new IpsenavError(Codes.TARGET_NOT_FOUND, 'AX 节点没有可定位的 DOM 引用');
  const resolved = await session.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
  const objectId = resolved.object?.objectId;
  if (!objectId) throw new IpsenavError(Codes.TARGET_GONE, 'AX 节点无法解析为 DOM 对象');
  try {
    const result = await session.send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `function () {
        ${FRAME_RECT_HELPER}
        this.scrollIntoView({ block: 'center', inline: 'center' });
        return measure(this);
      }`,
      returnByValue: true,
    });
    const measured = result.result?.value;
    if (!measured) throw new IpsenavError(Codes.UNSUPPORTED, '跨进程 iframe 暂不支持按元素定位');
    return {
      x: measured.x + measured.w / 2,
      y: measured.y + measured.h / 2,
      box: [measured.x, measured.y, measured.w, measured.h],
      frameId,
      matches: 1,
      covered: measured.covered,
    };
  } finally {
    await session.send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

async function resolveSelector(session, selector, frameId) {
  if (frameId) return frameSelector(session, selector, frameId);
  const root = await getDocumentRoot(session, null);
  const found = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!found.nodeId) {
    throw new IpsenavError(
      Codes.TARGET_NOT_FOUND,
      `选择器未匹配到元素: ${selector}；先 observe({level:"compact"}) 确认控件存在，或改用 ref`,
    );
  }
  const all = await session.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector }).catch(() => ({ nodeIds: [found.nodeId] }));
  return { nodeId: found.nodeId, backendNodeId: found.backendNodeId, frameId: null, matches: all.nodeIds?.length ?? 1 };
}

async function resolveAx(session, { role, name }, frameId, strict) {
  const params = { depth: -1 };
  if (frameId) params.frameId = frameId;
  const { nodes } = await session.send('Accessibility.getFullAXTree', params);
  const wanted = String(name ?? '').trim();
  const matches = (nodes ?? []).filter((node) => {
    if (node.ignored) return false;
    const nodeRole = node.role?.value;
    if (role && nodeRole !== role) return false;
    if (wanted && !String(node.name?.value ?? '').includes(wanted)) return false;
    return Boolean(node.backendDOMNodeId);
  });
  if (matches.length === 0) {
    throw new IpsenavError(
      Codes.TARGET_NOT_FOUND,
      `找不到 ${role ?? '*'}「${name ?? ''}」；先 observe({level:"compact"}) 看可点的 role/name，再按 ref 点`,
    );
  }
  if (strict && matches.length > 1) {
    throw new IpsenavError(Codes.TARGET_AMBIGUOUS, `匹配到 ${matches.length} 个 ${role ?? '*'}「${name}」；先 observe({level:"compact"}) 用 ref 点，或加 selector / strict:false`, {
      candidates: matches.slice(0, 5).map((node) => ({ role: node.role?.value, name: node.name?.value })),
    });
  }
  const preferred = matches.find((node) => INTERACTIVE_ROLES.has(node.role?.value)) ?? matches[0];
  if (frameId) {
    const measured = await frameAx(session, preferred, frameId);
    return { ...measured, matches: matches.length };
  }
  return { backendNodeId: preferred.backendDOMNodeId, frameId: null, matches: matches.length };
}

async function resolveText(session, text, frameId) {
  // DOM.performSearch 在 157 上会返回 nodeId=0（文本节点不可寻址），改用一次
  // 页面内求值。文本定位是启发式的：优先命中真正能点的控件（按钮/链接/输入框，
  // 或它们内部的文本），找不到控件才退回"包含文本的最小元素"。否则点标题/包裹层
  // 常常"点了没反应"——LLM 会误以为工具点不了，转去 eval DOM 点击。
  const expression = `(() => {
    ${FRAME_RECT_HELPER}
    const wanted = ${JSON.stringify(String(text))};
    const compact = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
    const label = (el) => compact(el.innerText || '')
      || compact(el.value || '')
      || compact(el.getAttribute('aria-label') || '')
      || compact(el.getAttribute('title') || '');
    const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'combobox', 'textbox']);
    const isControl = (el) => {
      const tag = el.tagName.toLowerCase();
      if (['button', 'a', 'input', 'select', 'textarea', 'summary', 'label', 'option'].includes(tag)) return true;
      if (CONTROL_ROLES.has((el.getAttribute('role') || '').toLowerCase())) return true;
      return el.hasAttribute('onclick') || el.hasAttribute('tabindex') || el.isContentEditable === true;
    };
    const controlOf = (el) => {
      let current = el;
      for (let depth = 0; depth < 3 && current && current !== document.body; depth += 1, current = current.parentElement) {
        if (isControl(current)) return current;
      }
      return null;
    };
    const candidates = [...document.querySelectorAll('body *')].filter((el) => {
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return false;
      if (!label(el).includes(wanted)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (candidates.length === 0) return null;

    // 同一个控件可能被文本节点、内层 span 各命中一次；收敛到控件本身再比面积。
    const controls = [];
    const seen = new Set();
    for (const el of candidates) {
      const control = controlOf(el);
      if (control && !seen.has(control)) {
        seen.add(control);
        controls.push(control);
      }
    }
    // 没有控件的候选里只留"最内层"的那几个：祖先容器的 innerText 也含这段字，
    // 全算进来会让一个按钮报出十个匹配（模型会以为有十个同名控件）。
    const loose = candidates.filter(
      (el) => !controlOf(el) && !candidates.some((other) => other !== el && el.contains(other)),
    );
    // 有控件就按控件点（同一个按钮里的文本节点、内层 span 收敛成 1 个）；
    // 没有控件才退回文本元素。matches 报的是"去重后的不同目标数"。
    const pool = controls.length > 0 ? controls : loose.length > 0 ? loose : candidates;
    const targetCount = new Set([...controls, ...loose]).size;
    const exact = (el) => compact(label(el)) === wanted;
    const area = (el) => {
      const r = el.getBoundingClientRect();
      return r.width * r.height;
    };
    pool.sort((a, b) => {
      const exactA = exact(a) ? 0 : 1;
      const exactB = exact(b) ? 0 : 1;
      if (exactA !== exactB) return exactA - exactB;
      return area(a) - area(b);
    });

    // 给每个候选一条可以直接用的 CSS 路径：同名控件靠它区分，不用再猜 nth。
    const pathOf = (el) => {
      const parts = [];
      let current = el;
      for (let depth = 0; depth < 8 && current && current !== document.body; depth += 1) {
        if (current.id && document.querySelectorAll('#' + CSS.escape(current.id)).length === 1) {
          parts.unshift('#' + CSS.escape(current.id));
          break;
        }
        let part = current.tagName.toLowerCase();
        const parent = current.parentElement;
        const sameTag = parent ? [...parent.children].filter((sibling) => sibling.tagName === current.tagName) : [];
        if (sameTag.length > 1) part += ':nth-of-type(' + (sameTag.indexOf(current) + 1) + ')';
        parts.unshift(part);
        current = current.parentElement;
      }
      return parts.join(' > ');
    };
    const described = pool.slice(0, 5).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        role: (el.getAttribute('role') || '').toLowerCase() || null,
        text: label(el).slice(0, 60),
        path: pathOf(el),
        box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      };
    });

    const el = pool[0];
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const measured = measure(el);
    return {
      ...measured,
      matches: Math.max(1, targetCount),
      controls: controls.length,
      interactive: controls.length > 0,
      tag: el.tagName.toLowerCase(),
      ...(targetCount > 1 ? { candidates: described } : {}),
    };
  })()`;
  const measured = await session.eval(expression, { frameId });
  if (!measured) {
    throw new IpsenavError(
      Codes.TARGET_NOT_FOUND,
      `页面里找不到可见文本「${text}」；文本定位是启发式的，先 observe({level:"compact"}) 拿 ref 更稳`,
    );
  }
  return {
    x: measured.x + measured.w / 2,
    y: measured.y + measured.h / 2,
    box: [measured.x, measured.y, measured.w, measured.h],
    frameId: frameId ?? null,
    matches: measured.matches ?? 1,
    covered: measured.covered,
    interactive: measured.interactive === true,
    tag: measured.tag,
    ...(measured.candidates ? { candidates: measured.candidates } : {}),
  };
}

/**
 * 解析一个目标。
 * @param {import('./session.js').Session} session
 * @param {{ref?: string, selector?: string, role?: string, name?: string, text?: string, point?: number[], frameId?: string|null, strict?: boolean, scroll?: boolean}} spec
 */
export async function resolveTarget(session, spec = {}) {
  if (typeof session.resolveFirefoxTarget === 'function') return session.resolveFirefoxTarget(spec);
  const frameId = spec.frameId ?? session.frameId ?? null;

  if (Array.isArray(spec.point)) {
    const [x, y] = spec.point;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, '坐标必须是数字');
    }
    return { x, y, box: null, frameId, matches: 1, covered: false };
  }

  let found;
  if (spec.ref) found = await resolveRef(session, spec.ref);
  else if (spec.selector) found = await resolveSelector(session, spec.selector, frameId);
  else if (spec.role || spec.name) found = await resolveAx(session, spec, frameId, spec.strict ?? false);
  else if (spec.text) found = await resolveText(session, spec.text, frameId);
  else if (Number.isFinite(spec.x) && Number.isFinite(spec.y)) {
    throw new IpsenavError(
      Codes.INVALID_ARGUMENT,
      '坐标点击请写成 point:[x,y]（不是 x/y）；或改用 ref / selector / role+name / text',
    );
  } else throw new IpsenavError(Codes.INVALID_ARGUMENT, '需要 ref / selector / role+name / text / point');

  // iframe 路径已经返回顶层视口坐标与命中信息，不再走顶层 DOM 的盒模型。
  if (Number.isFinite(found.x) && Array.isArray(found.box)) {
    return {
      x: found.x,
      y: found.y,
      box: found.box,
      frameId: found.frameId ?? frameId,
      matches: found.matches ?? 1,
      covered: Boolean(found.covered),
      ...(found.interactive === false ? { interactive: false } : {}),
      ...(found.tag ? { tag: found.tag } : {}),
      ...(found.candidates ? { candidates: found.candidates } : {}),
      ...(spec.ref ? { ref: spec.ref } : {}),
    };
  }

  const box = found.box ?? await boxFor(session, found, found.frameId ?? null, { scroll: spec.scroll !== false });
  const x = box[0] + box[2] / 2;
  const y = box[1] + box[3] / 2;

  let nodeId = found.nodeId;
  if (!nodeId && found.backendNodeId) {
    const pushed = await session.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [found.backendNodeId] }).catch(() => null);
    nodeId = pushed?.nodeIds?.[0];
  }
  const covered = nodeId ? await hitTest(session, x, y, nodeId) : false;

  return {
    x,
    y,
    box,
    frameId: found.frameId ?? null,
    matches: found.matches ?? 1,
    covered,
    ...(found.candidates ? { candidates: found.candidates } : {}),
    ...(spec.ref ? { ref: spec.ref } : {}),
    ...(found.backendNodeId ? { backendNodeId: found.backendNodeId } : {}),
  };
}
