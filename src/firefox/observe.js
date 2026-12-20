/**
 * Firefox 观察索引：BiDi 没有完整辅助功能树，因此先由页面侧收集候选节点，
 * 再用 WebDriver classic 的 computedrole / computedlabel 逐节点补齐语义。
 * 节点引用是 BiDi sharedId，并带会话代际、上下文与存活校验。
 */

import { deserialize } from './serialize.js';
import { sleep } from '../util.js';

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'slider', 'spinbutton', 'treeitem',
]);
const EDITABLE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const SKIP_ROLES = new Set(['none', 'generic', 'presentation', 'ignored', 'InlineTextBox', 'LineBreak']);
const TEXT_LIKE_ROLES = new Set(['paragraph', 'text', 'StaticText', 'caption', 'listitem']);

const COLLECT_EXPRESSION = `(() => {
  const clean = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
  const roots = [];
  const elements = [];
  const visit = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll('*')) {
      elements.push(el);
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(document);
  const explicitInteractive = new Set(['button','link','checkbox','radio','switch','tab','menuitem','menuitemcheckbox','menuitemradio','textbox','searchbox','combobox','listbox','option','slider','spinbutton','treeitem']);
  const editableRoles = new Set(['textbox','searchbox','combobox','spinbutton']);
  const textTags = new Set(['P','LI','TD','TH','DT','DD','BLOCKQUOTE','PRE','FIGCAPTION','CAPTION','LABEL','LEGEND']);
  const headingTags = new Set(['H1','H2','H3','H4','H5','H6']);
  const skippedTags = new Set(['SCRIPT','STYLE','NOSCRIPT','META','LINK','TITLE','HEAD','BASE','TEMPLATE']);
  const deepActive = () => {
    let active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };
  const roleOf = (el) => {
    const explicit = clean(el.getAttribute('role')).split(' ')[0].toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (['button','submit','reset','image'].includes(type)) return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      if (type === 'hidden') return null;
      return 'textbox';
    }
    if (tag === 'SELECT') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'OPTION') return 'option';
    if (tag === 'IMG') return el.getAttribute('alt') !== null ? 'image' : null;
    if (el.isContentEditable) return 'textbox';
    if (headingTags.has(tag)) return 'heading';
    if (textTags.has(tag)) return 'text';
    if (el.hasAttribute('tabindex') || el.hasAttribute('onclick')) return 'button';
    return null;
  };
  const hidden = (el) => {
    let current = el;
    while (current) {
      if (current.nodeType === 1) {
        if (current.getAttribute && current.getAttribute('aria-hidden') === 'true') return true;
        const style = getComputedStyle(current);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return true;
      }
      if (current.parentElement) current = current.parentElement;
      else if (current.parentNode && current.parentNode.host) current = current.parentNode.host;
      else current = null;
    }
    return false;
  };
  const nameOf = (el, role) => {
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const root = el.getRootNode();
      const text = labelledby.split(/\\s+/).map((id) => clean((root.getElementById ? root.getElementById(id) : document.getElementById(id))?.innerText || '')).join(' ');
      if (text) return text;
    }
    if (el.labels && el.labels.length) {
      const text = [...el.labels].map((label) => clean(label.innerText || label.textContent || '')).join(' ');
      if (text) return text;
    }
    const tag = el.tagName;
    if (tag === 'INPUT' && ['button','submit','reset'].includes((el.getAttribute('type') || '').toLowerCase())) return clean(el.value);
    if (tag === 'IMG') return clean(el.getAttribute('alt'));
    const placeholder = clean(el.getAttribute('placeholder') || el.getAttribute('title'));
    if (placeholder && (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton')) return placeholder;
    const text = clean(el.innerText || el.textContent || '');
    if (text) return text.slice(0, 1000);
    if (placeholder) return placeholder;
    if (tag === 'INPUT' && el.value) return clean(el.value);
    return '';
  };
  const valueOf = (el, role) => {
    const tag = el.tagName;
    if (tag === 'SELECT') {
      const option = el.selectedOptions && el.selectedOptions[0];
      return option ? clean(option.textContent) : null;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (['checkbox','radio','file'].includes((el.type || '').toLowerCase())) return null;
      return el.value === undefined ? null : String(el.value);
    }
    if (el.isContentEditable) return clean(el.innerText).slice(0, 1000);
    return null;
  };
  const active = deepActive();
  const result = [];
  for (const el of elements) {
    if (skippedTags.has(el.tagName)) continue;
    const role = roleOf(el);
    if (!role) continue;
    if (hidden(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const name = nameOf(el, role).slice(0, 1000);
    const interactive = explicitInteractive.has(role);
    if (!interactive && !name) continue;
    const states = ['visible'];
    const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
    if (!disabled) states.push('enabled');
    if (editableRoles.has(role) && !el.readOnly && !el.disabled) states.push('editable');
    if (el === active) states.push('focused');
    if (el.checked === true || el.getAttribute('aria-checked') === 'true') states.push('checked');
    if (el.selected === true || el.getAttribute('aria-selected') === 'true') states.push('selected');
    const ariaChecked = el.getAttribute('aria-checked');
    result.push({
      node: el,
      role,
      name,
      value: valueOf(el, role),
      states,
      interactive,
      tag: el.tagName.toLowerCase(),
      ariaChecked,
      disabled,
      readonly: el.readOnly === true || el.getAttribute('aria-readonly') === 'true',
      focused: el === active,
      checked: el.checked === true || ariaChecked === 'true',
      selected: el.selected === true || el.getAttribute('aria-selected') === 'true',
      rect: [rect.left + scrollX, rect.top + scrollY, rect.width, rect.height],
      text: role === 'text' ? clean(el.innerText || el.textContent || '').slice(0, 1000) : '',
    });
    if (result.length >= 500) break;
  }
  return result;
})()`;

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

/**
 * 收集原始候选，带 BiDi sharedId 与启发式角色/名称。
 * @returns {Promise<Array<{sharedId:string, role:string, name:string, ...}>>}
 */
export async function collectFirefoxCandidates(session, context = session.activeContext) {
  const result = await session.bidi.send('script.evaluate', {
    expression: COLLECT_EXPRESSION,
    target: { context },
    awaitPromise: true,
    resultOwnership: 'none',
  }, 30000);
  if (result.type === 'exception') {
    const text = result.exceptionDetails?.exception?.description ?? result.exceptionDetails?.text ?? '观察脚本异常';
    throw new Error(`Firefox 观察脚本异常: ${String(text).split('\n')[0]}`);
  }
  const rows = deserialize(result.result) ?? [];
  return rows.map((row) => ({
    ...row,
    sharedId: row.node?.sharedId ?? row.node?.value?.sharedId ?? null,
  }));
}

function actionsFor(role) {
  if (role === 'button') return ['click'];
  if (role === 'link') return ['click'];
  if (['textbox', 'searchbox', 'spinbutton', 'combobox', 'slider'].includes(role)) return ['fill', 'click'];
  if (['checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem'].includes(role)) return ['click'];
  return [];
}

/** 生成 observe 共享逻辑需要的索引结构。 */
export async function captureFirefoxIndex(session, meta, options = {}) {
  const context = session.frameId ?? session.activeContext;
  session.backendNodes.clear();
  const rawRows = await collectFirefoxCandidates(session, context);
  const raw = rawRows.filter((row) => row.sharedId);
  // 逐节点取计算角色与可访问名称；失败时退回启发式值，不因单个节点拖垮整次观察。
  const enriched = await mapLimit(raw, 8, async (row) => {
    let computedRole = null;
    let computedLabel = null;
    try {
      const [roleRes, labelRes] = await Promise.all([
        session.http('GET', `/element/${encodeURIComponent(row.sharedId)}/computedrole`, undefined, 5000),
        session.http('GET', `/element/${encodeURIComponent(row.sharedId)}/computedlabel`, undefined, 5000),
      ]);
      computedRole = roleRes?.value ?? null;
      computedLabel = labelRes?.value ?? null;
    } catch {
      // 节点可能在收集后消失；后面按连接性过滤
    }
    return { ...row, computedRole, computedLabel };
  });

  const builtAt = Date.now();
  const nodes = [];
  for (const row of enriched) {
    if (row.computedRole === 'none') continue;
    let role = row.computedRole || row.role;
    if ((role === 'generic' || role === 'none') && row.role && row.role !== 'generic') role = row.role;
    if (TEXT_LIKE_ROLES.has(role) && !INTERACTIVE_ROLES.has(role)) role = 'StaticText';
    if (SKIP_ROLES.has(role)) continue;
    const name = String(row.computedLabel || row.name || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    const interactive = INTERACTIVE_ROLES.has(role);
    if (!interactive && !name) continue;
    const backendNodeId = session.backendIdFor(row.sharedId);
    session.backendNodes.set(backendNodeId, {
      sharedId: row.sharedId,
      context,
      epoch: session.epoch,
      tag: row.tag,
    });
    const value = row.value === null || row.value === undefined ? null : String(row.value).slice(0, 1000);
    const states = [...(row.states ?? ['visible', 'enabled'])];
    if (EDITABLE_ROLES.has(role) && !row.readonly && !row.disabled && !states.includes('editable')) states.push('editable');
    if (!interactive && role !== 'StaticText' && role !== 'heading') {
      // 纯装饰或非交互语义节点只有在带名称时才有观察价值
      if (!name) continue;
    }
    const [x, y, w, h] = row.rect;
    nodes.push({
      axId: `ff-${backendNodeId}`,
      parentAxId: null,
      childAxIds: [],
      backendNodeId,
      role,
      name,
      value,
      docBox: [x, y, w, h],
      states,
      actions: actionsFor(role),
      interactive,
      priority: interactive ? 0 : role === 'StaticText' ? 2 : 1,
      searchText: `${name}\n${value ?? ''}`,
    });
    if (nodes.length >= 400) break;
  }

  const order = [...nodes].sort((a, b) => a.priority - b.priority || a.docBox[1] - b.docBox[1] || a.docBox[0] - b.docBox[0]);
  return {
    builtAt,
    url: meta.url,
    mutationVersion: -1,
    nodes,
    order,
    byAx: new Map(nodes.map((node) => [node.axId, node])),
    byBackend: new Map(nodes.map((node) => [node.backendNodeId, node])),
    counts: {
      nodes: nodes.length,
      interactive: nodes.filter((node) => node.interactive).length,
      text: nodes.filter((node) => node.role === 'StaticText').length,
    },
  };
}

/** 遮挡检测：用页面命中测试与节点自身比较，最多 40 个节点。 */
export async function markFirefoxOcclusion(session, nodes) {
  const targets = nodes.filter((node) => node.actions?.length > 0 && node.visible !== false).slice(0, 40);
  const deadline = Date.now() + 800;
  for (const target of targets) {
    if (Date.now() > deadline) break;
    const entry = session.backendNodes.get(target.backendNodeId);
    if (!entry || entry.epoch !== session.epoch) continue;
    try {
      const result = await session.bidi.send('script.callFunction', {
        functionDeclaration: '(el, x, y) => { if (!el || !el.isConnected) return null; const hit = document.elementFromPoint(x, y); return Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el))); }',
        arguments: [{ sharedId: entry.sharedId }, { type: 'number', value: Math.round(target.box[0] + target.box[2] / 2) }, { type: 'number', value: Math.round(target.box[1] + target.box[3] / 2) }],
        target: { context: entry.context },
        awaitPromise: true,
        resultOwnership: 'none',
      });
      const hit = deserialize(result.result);
      if (hit === false) target.covered = true;
    } catch {
      // 单节点命中失败不影响观察
    }
    await sleep(0);
  }
}
