import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';
import { extractZip, listZip } from '../src/zip.js';

/** 生成一个最小 ZIP（store / deflate 两种方式）。 */
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const content = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content);
    const method = entry.method ?? 8;
    const data = method === 8 ? deflateRawSync(content) : content;
    const crc = crc32(content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.madeBy ?? 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    if (entry.mode !== undefined) central.writeUInt32LE((entry.mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    locals.push(local, name, data);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }

  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, directory, eocd]);
}

test('extractZip：store 与 deflate 都能还原', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-zip-'));
  try {
    const zip = buildZip([
      { name: 'a.txt', content: 'hello', method: 0 },
      { name: 'nested/b.txt', content: 'ipsenav'.repeat(100), method: 8 },
    ]);
    const result = extractZip(zip, dir);
    assert.equal(result.extracted, 2);
    assert.equal(await readFile(path.join(dir, 'a.txt'), 'utf8'), 'hello');
    assert.equal(await readFile(path.join(dir, 'nested/b.txt'), 'utf8'), 'ipsenav'.repeat(100));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('extractZip：拒绝路径穿越', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-zip-'));
  try {
    const zip = buildZip([{ name: '../evil.txt', content: 'nope' }]);
    assert.throws(() => extractZip(zip, dir), /越界/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('listZip：列出条目名', () => {
  const zip = buildZip([{ name: 'x/y.txt', content: '1' }]);
  assert.deepEqual(listZip(zip), ['x/y.txt']);
});

test('extractZip：在 POSIX 上恢复执行位，且不授予 setuid', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-zip-mode-'));
  try {
    const zip = buildZip([
      { name: 'bin/chrome', content: 'stub', madeBy: 3 << 8 | 20, mode: 0o104755 },
      { name: 'README', content: 'text', madeBy: 3 << 8 | 20, mode: 0o100644 },
    ]);
    extractZip(zip, dir);
    assert.equal((await stat(path.join(dir, 'bin/chrome'))).mode & 0o7777, 0o755);
    assert.equal((await stat(path.join(dir, 'README'))).mode & 0o777, 0o644);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('extractZip：损坏的归档报错', () => {
  assert.throws(() => extractZip(Buffer.from('not a zip'), os.tmpdir()), /不是有效的 ZIP/);
});
