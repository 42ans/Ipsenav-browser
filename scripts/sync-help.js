/**
 * 把根目录的 MANUAL.md 同步到随运行时发布的 src/help-content.js。
 *
 *   node scripts/sync-help.js          写入生成文件
 *   node scripts/sync-help.js --check  只检查是否一致
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseManual } from '../src/manual.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SOURCE = path.join(ROOT, 'MANUAL.md');
const TARGET = path.join(ROOT, 'src', 'help-content.js');

const text = (await readFile(SOURCE, 'utf8')).replace(/\r\n?/g, '\n');
parseManual(text);
const escaped = text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const output = [
  '// 由 scripts/sync-help.js 从 MANUAL.md 生成，请勿直接编辑。',
  '/** 随运行时发布的用户手册正文，供 ipsenav help 离线读取。 */',
  `export const MANUAL_TEXT = \`${escaped}\`;`,
  '',
].join('\n');

if (process.argv.includes('--check')) {
  const current = await readFile(TARGET, 'utf8').catch(() => '');
  if (current !== output) {
    process.stderr.write('src/help-content.js 与 MANUAL.md 不一致，运行 node scripts/sync-help.js 同步。\n');
    process.exitCode = 1;
  }
} else {
  await writeFile(TARGET, output, 'utf8');
  process.stdout.write('已同步 src/help-content.js\n');
}
