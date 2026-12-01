/**
 * 确定性召回：把"任务 + 页面索引"压成一份证据包。
 *
 * 这里不调用模型；关键词/IDF 打分、可见性、交互性、OCR 都只是代码。
 * 模型只负责读这份证据并写自然语言答案（见 observer.js）。
 */

const MAX_EVIDENCE_CHARS = 8000;
const MAX_DOM_ITEMS = 30;
const MAX_OCR_ITEMS = 20;
const STOP_TOKENS = new Set([
  '页面',
  '什么',
  '怎么',
  '如何',
  '帮我',
  '请',
  '一下',
  '里面',
  '这个',
  '那个',
  '我的',
  '我们',
  '是否',
  '哪些',
  '有没',
  '可以',
  '现在',
  '然后',
  '以及',
  '关于',
  '进行',
  '一个',
  '该页',
  '当前',
  '内容',
]);

const SUMMARY_PATTERN =
  /总结|概括|摘要|概览|介绍|讲讲|说说|主要内容|讲了什么|是什么页面|做什么|干什么|用途|目的|列出|对比|归纳|分析.*(页面|网站|内容)|(页面|网站).*分析|overview|summar|analy[sz]e|what.*(page|site)|describe/i;

/** 判断任务更像"概括整页"还是"找具体东西"。 */
export function detectMode(task, requested) {
  if (requested === 'lookup' || requested === 'summary') return requested;
  return SUMMARY_PATTERN.test(task) ? 'summary' : 'lookup';
}

/**
 * 生成证据包。
 * @returns {Promise<{mode: string, items: Array<object>, text: string, stats: object, warnings: string[]}>}
 */
export async function buildEvidence({ session, index, meta, outline, task, mode, maxChars = MAX_EVIDENCE_CHARS }) {
  const warnings = [];
  const items = [];
  const visual = isVisualPage(meta, index);

  if (mode === 'summary') {
    const digest = await pageDigest(session, Math.min(6000, Math.floor(maxChars * 0.7)));
    if (digest) items.push({ kind: 'digest', text: digest });

    // 摘要也保留几个可点击候选，方便主模型继续动作。
    const sample = sampleNodes(index, outline);
    for (const node of sample.slice(0, 10)) items.push({ kind: 'dom', node, score: 0 });

    if (visual) {
      const ocr = await readOcr(session);
      if (ocr.error) warnings.push(`OCR 不可用：${ocr.error.message}`);
      else for (const line of ocr.lines.slice(0, 30)) items.push({ kind: 'ocr', line, score: 0 });
    }
  } else {
    const ranked = rankNodes(index, meta, task);
    for (const entry of ranked) items.push({ kind: 'dom', node: entry.node, score: entry.score });

    if (items.length < 3) {
      for (const node of sampleNodes(index, outline)) {
        if (items.some((item) => item.kind === 'dom' && item.node.backendNodeId === node.backendNodeId)) continue;
        items.push({ kind: 'dom', node, score: 0 });
        if (items.length >= 10) break;
      }
    }

    if (visual || items.length === 0) {
      const ocr = await readOcr(session);
      if (ocr.error) {
        if (visual) warnings.push(`OCR 不可用：${ocr.error.message}`);
      } else {
        const lines = rankOcr(ocr.lines, task);
        for (const line of lines) items.push({ kind: 'ocr', line, score: line.score });
        if (items.length === 0 && visual) {
          for (const line of ocr.lines.slice(0, 8)) items.push({ kind: 'ocr', line, score: 0 });
        }
      }
    }
  }

  assignRefs(items);
  const text = renderEvidence({ meta, index, outline, items, mode, maxChars });
  const stats = {
    mode,
    nodes: items.filter((item) => item.kind === 'dom').length,
    ocrLines: items.filter((item) => item.kind === 'ocr').length,
    chars: text.length,
    truncated: text.truncated,
  };
  return { mode, items, text: text.text, stats, warnings };
}

/**
 * 把召回结果登记成可点击 ref（e* / o*），并返回给调用方的候选。
 */
export function registerCandidates(session, items, snapshotId, meta) {
  session.refs.clear();
  session.ocrRefs.clear();

  const candidates = [];
  for (const item of items) {
    if (item.kind === 'dom' && item.node) {
      const node = item.node;
      const box = viewportBox(node, meta);
      session.refs.set(item.ref, { backendNodeId: node.backendNodeId, box, snapshotId });
      const candidate = {
        ref: item.ref,
        source: 'dom',
        role: node.role,
        name: node.name.slice(0, 160),
        value: node.value === null ? null : node.value.slice(0, 120),
        box: box.map(round2),
      };
      if (!isVisible(node, meta)) {
        candidate.visible = false;
        candidate.docBox = node.docBox.map(round2);
      }
      candidates.push(candidate);
    } else if (item.kind === 'ocr' && item.line) {
      const line = item.line;
      session.ocrRefs.set(item.ref, { x: line.point[0], y: line.point[1], box: line.box });
      candidates.push({
        ref: item.ref,
        source: 'ocr',
        text: line.text.slice(0, 160),
        box: line.box,
        docBox: line.docBox,
        point: line.point,
      });
    }
  }
  return candidates;
}

function rankNodes(index, meta, task) {
  const { tokens, phrases } = analyze(task);
  if (tokens.length === 0 && phrases.length === 0) return [];

  const texts = index.order.map((node) => searchText(node));
  const idf = new Map();
  for (const token of tokens) {
    let df = 0;
    for (const text of texts) if (text.includes(token)) df += 1;
    idf.set(token, Math.log(1 + texts.length / (df + 1)));
  }

  return index.order
    .map((node) => ({ node, score: scoreText(searchText(node), tokens, phrases, idf, node, meta) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.node.docBox[1] - b.node.docBox[1])
    .slice(0, MAX_DOM_ITEMS);
}

function rankOcr(lines, task) {
  const { tokens, phrases } = analyze(task);
  const texts = lines.map((line) => String(line.text).toLowerCase());
  const idf = new Map();
  for (const token of tokens) {
    let df = 0;
    for (const text of texts) if (text.includes(token)) df += 1;
    idf.set(token, Math.log(1 + texts.length / (df + 1)));
  }

  return lines
    .map((line) => ({ line, score: scoreText(String(line.text).toLowerCase(), tokens, phrases, idf) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.line.box[1] - b.line.box[1])
    .slice(0, MAX_OCR_ITEMS);
}

function scoreText(text, tokens, phrases, idf, node = null, meta = null) {
  let score = 0;
  for (const phrase of phrases) {
    if (text.includes(phrase.toLowerCase())) score += 60 + phrase.length;
  }
  for (const token of tokens) {
    if (text.includes(token)) score += (1 + Math.min(4, token.length / 2)) * (idf.get(token) ?? 1);
  }
  if (node) {
    if (node.interactive) score += 3;
    if (meta && isVisible(node, meta)) score += 2;
    if (node.role === 'heading') score += 2;
    score += Math.min(2, 200 / (node.name.length + 20));
  }
  return score;
}

function analyze(task) {
  const lower = String(task).toLowerCase();
  const tokens = new Set();
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_.-]{1,}/g)) tokens.add(match[0]);
  for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length <= 8) tokens.add(run);
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }

  const phrases = [];
  for (const match of task.matchAll(/["“”'‘’]([^"“”'‘’]{2,40})["“”'‘’]/g)) phrases.push(match[1]);
  const trimmed = String(task).trim();
  if (trimmed.length <= 24) phrases.push(trimmed);

  return {
    tokens: [...tokens].filter((token) => token.length >= 2 && !STOP_TOKENS.has(token)).slice(0, 24),
    phrases: [...new Set(phrases)].slice(0, 4),
  };
}

function assignRefs(items) {
  let dom = 0;
  let ocr = 0;
  for (const item of items) {
    if (item.kind === 'dom') item.ref = `e${++dom}`;
    else if (item.kind === 'ocr') item.ref = `o${++ocr}`;
  }
}

function renderEvidence({ meta, index, outline, items, mode, maxChars }) {
  const parts = [];
  parts.push(`页面：${meta.title || '(无标题)'}`);
  parts.push(`URL：${meta.url}`);
  parts.push(`视口：${meta.w}×${meta.h}  scroll=${meta.sx},${meta.sy}  页面高=${meta.scrollHeight ?? '?'}`);
  parts.push(
    `计数：节点 ${index.counts.nodes}，可交互 ${index.counts.interactive}，文本 ${index.counts.text}`,
  );

  const sections = (outline.outline?.sections ?? []).slice(0, 8);
  if (sections.length > 0) {
    parts.push('区块：');
    for (const section of sections) {
      const [x, y, w, h] = section.docBox;
      parts.push(`- [${section.kind}] y=${Math.round(y)}..${Math.round(y + h)} 交互=${section.interactive} ${section.name ? `"${section.name}"` : ''}`);
    }
  }

  if (mode === 'summary') {
    const digest = items.find((item) => item.kind === 'digest');
    if (digest) {
      parts.push('正文（截断）：');
      parts.push(digest.text);
    }
  }

  const dom = items.filter((item) => item.kind === 'dom');
  if (dom.length > 0) {
    parts.push(mode === 'summary' ? '可点击候选：' : '候选节点（按相关度）：');
    for (const item of dom) {
      const node = item.node;
      const box = viewportBox(node, meta);
      const visible = isVisible(node, meta);
      const value = node.value ? ` value=${JSON.stringify(node.value.slice(0, 80))}` : '';
      parts.push(
        `[${item.ref}] ${node.role} ${JSON.stringify(node.name.slice(0, 120))}${value} box=${box.map(round2).join(',')}${visible ? '' : ' (视口外)'}`,
      );
    }
  }

  const ocr = items.filter((item) => item.kind === 'ocr');
  if (ocr.length > 0) {
    parts.push('OCR 文本：');
    for (const item of ocr) {
      const line = item.line;
      parts.push(`[${item.ref}] ${JSON.stringify(line.text.slice(0, 160))} point=${line.point.join(',')}`);
    }
  }

  let text = parts.join('\n');
  let truncated = false;
  if (text.length > maxChars) {
    text = text.slice(0, maxChars);
    truncated = true;
  }
  return { text, truncated };
}

async function readOcr(session) {
  try {
    const result = await session.observe({ level: 'ocr' });
    return { lines: result.lines ?? [], engine: result.engine };
  } catch (error) {
    return { error };
  }
}

async function pageDigest(session, maxChars) {
  try {
    const text = await session.eval(
      `(() => {
        const root = document.querySelector('main, article, [role="main"]') || document.body;
        if (!root) return '';
        const text = (root.innerText || '').replace(/[\\t ]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
        return text.slice(0, ${Math.max(500, Math.floor(maxChars))});
      })()`,
      { timeoutMs: 5000 },
    );
    return String(text ?? '');
  } catch {
    return '';
  }
}

function sampleNodes(index, outline) {
  return (outline.page?.nodes ?? [])
    .map((node) => (node.backendNodeId ? index.byBackend.get(node.backendNodeId) : null))
    .filter(Boolean);
}

function searchText(node) {
  return `${node.name} ${node.value ?? ''}`.toLowerCase();
}

function isVisualPage(meta, index) {
  const area = meta.w * meta.h || 1;
  let canvasArea = 0;
  for (const [x, y, w, h] of meta.canvas ?? []) {
    const ix = Math.max(0, Math.min(x + w, meta.w) - Math.max(x, 0));
    const iy = Math.max(0, Math.min(y + h, meta.h) - Math.max(y, 0));
    canvasArea += ix * iy;
  }
  if (canvasArea / area >= 0.3) return true;
  const visibleInteractive = index.order.filter((node) => node.interactive && isVisible(node, meta)).length;
  return visibleInteractive < 3 && canvasArea > 0;
}

export function viewportBox(node, meta) {
  return [node.docBox[0] - meta.sx, node.docBox[1] - meta.sy, node.docBox[2], node.docBox[3]];
}

export function isVisible(node, meta) {
  const [x, y, w, h] = node.docBox;
  return !(x + w < meta.sx || y + h < meta.sy || x > meta.sx + meta.w || y > meta.sy + meta.h);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

export const RECALL_LIMITS = { MAX_EVIDENCE_CHARS, MAX_DOM_ITEMS, MAX_OCR_ITEMS };
