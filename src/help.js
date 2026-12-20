/** `ipsenav help` 命令：只读随运行时发布的用户手册，不启动浏览器。 */

import { MANUAL_TEXT } from './help-content.js';
import { formatManualChapter, formatManualIndex, parseManual } from './manual.js';

export function loadManual() {
  return parseManual(MANUAL_TEXT);
}

/**
 * 处理 `ipsenav help` 的参数并返回进程退出码。
 * 不带参数输出索引；带一个参数输出对应章节；未知章节返回 2。
 */
export function runHelp(args, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const manual = loadManual();
  if (args.length === 0) {
    stdout.write(formatManualIndex(manual));
    return 0;
  }
  if (args.length > 1 || args[0].startsWith('-')) {
    stderr.write('用法: ipsenav help [paramid]\n');
    return 2;
  }
  const section = manual.sections.find((item) => item.id === args[0]);
  if (!section) {
    stderr.write(`未知章节: ${args[0]}\n运行 ipsenav help 查看可用章节。\n`);
    return 2;
  }
  stdout.write(formatManualChapter(section));
  return 0;
}
