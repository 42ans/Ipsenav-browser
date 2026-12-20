/**
 * 用户手册的分章解析与输出。
 *
 * MANUAL.md 的每个二级标题写成 `## <id> · <标题>`；id 只含小写字母、数字和连字符。
 * `ipsenav help` 用同一份解析结果生成索引与单章正文。
 */

const SECTION_HEADING = /^##\s+([a-z][A-Za-z0-9.-]*)\s+·\s+(.+?)\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** 把用户手册原文解析成标题、前言与章节列表。 */
export function parseManual(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  let title = '';
  let fence = null;
  const intro = [];
  const sections = [];
  let current = null;

  for (const line of lines) {
    const fenceMatch = line.match(FENCE);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }

    if (!fence) {
      const heading = line.match(SECTION_HEADING);
      if (heading) {
        current = { id: heading[1], title: heading[2], lines: [] };
        sections.push(current);
        continue;
      }
      if (/^##\s+/.test(line)) {
        throw new Error(`用户手册章节标题格式无效: ${line}`);
      }
    }

    if (!current) {
      const pageTitle = line.match(/^#\s+(.+?)\s*$/);
      if (pageTitle && !title) title = pageTitle[1];
      else intro.push(line);
      continue;
    }

    current.lines.push(line);
  }

  if (!title) throw new Error('用户手册缺少一级标题');
  const seen = new Set();
  const parsed = sections.map((section) => {
    if (seen.has(section.id)) throw new Error(`用户手册章节 ID 重复: ${section.id}`);
    seen.add(section.id);
    const content = section.lines.join('\n').trim();
    if (!content) throw new Error(`用户手册章节为空: ${section.id}`);
    return { id: section.id, title: section.title, content };
  });
  if (parsed.length === 0) throw new Error('用户手册没有可读取的章节');
  return { title, intro: intro.join('\n').trim(), sections: parsed };
}

/** 输出章节索引。 */
export function formatManualIndex(manual) {
  const width = Math.max(...manual.sections.map((section) => section.id.length)) + 2;
  const rows = manual.sections.map((section) => `  ${section.id.padEnd(width)}${section.title}`);
  return [
    manual.title,
    '',
    '用法:',
    '  ipsenav help              输出章节目录',
    '  ipsenav help <paramid>    输出单个章节',
    '',
    '章节:',
    ...rows,
    '',
  ].join('\n');
}

/** 输出一个章节的 Markdown 正文。 */
export function formatManualChapter(section) {
  return `## ${section.id} · ${section.title}\n\n${section.content}\n`;
}
