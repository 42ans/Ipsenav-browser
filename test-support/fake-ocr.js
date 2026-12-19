#!/usr/bin/env node
import { existsSync } from 'node:fs';

const at = process.argv.indexOf('--input');
if (at === -1 || !existsSync(process.argv[at + 1])) process.exit(2);
process.stdout.write(JSON.stringify({
  width: 320,
  height: 200,
  lines: [
    { text: '开始', box: [10, 20, 40, 16], words: [{ text: '开始', box: [10, 20, 40, 16] }] },
    { text: '设置', box: [10, 50, 40, 16], words: [] },
  ],
}));
