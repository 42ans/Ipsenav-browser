#!/usr/bin/env node
// Test double for the small `secret-tool` surface used by Linux vault tests.
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const action = process.argv[2];
const rest = process.argv.slice(3);
let at = 0;
if (rest[at] === '--label') at += 2;
const attrs = {};
for (; at + 1 < rest.length; at += 2) attrs[rest[at]] = rest[at + 1];
const dir = process.env.FAKE_SECRET_DIR;
if (!dir || attrs.service !== 'ipsenav-browser') process.exit(2);
const file = path.join(dir, `${attrs.namespace}-${attrs.name}`);

if (action === 'store') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, readFileSync(0), { mode: 0o600 });
  process.exit(0);
}
if (action === 'lookup') {
  if (!existsSync(file)) process.exit(1);
  process.stdout.write(readFileSync(file));
  process.exit(0);
}
if (action === 'clear') {
  rmSync(file, { force: true });
  process.exit(0);
}
process.exit(2);
