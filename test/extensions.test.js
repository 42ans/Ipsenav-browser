/** CRX/ZIP 解包与扩展加载（单元 + 集成）。 */
import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';
import { stripCrxHeader } from '../src/crx.js';
import { prepareExtension } from '../src/extensions.js';
import { resolvePinnedChrome } from '../src/runtime.js';
import { STATE_DIR_NAME } from '../src/identity.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const EXT_DIR = path.join(FIXTURES_DIR, 'extension-hello');

/**
 * 扩展加载测试需要 pinned Chrome for Testing：标准版 Chrome 137+ 已禁止 `--load-extension`。
 * 本机没有 pinned 运行时（例如删掉缓存后）就跳过，而不是假装失败。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pinnedCacheDir = path.join(ROOT, STATE_DIR_NAME, 'cache');
const pinned = existsSync(pinnedCacheDir) ? await resolvePinnedChrome({ cacheDir: pinnedCacheDir }) : null;
const EXT_SKIP = pinned ? false : '需要 pinned Chrome for Testing（系统 Chrome 137+ 禁 --load-extension）';

/** 极简 ZIP 写入（store，无压缩），只为构造测试用 CRX。 */
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.from(data, 'utf8');
    const crc = crc32(dataBuf);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + dataBuf.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function makeCrx3(zip, header = Buffer.from([0x0a, 0x00])) {
  const head = Buffer.alloc(12);
  head.write('Cr24', 0, 'latin1');
  head.writeUInt32LE(3, 4);
  head.writeUInt32LE(header.length, 8);
  return Buffer.concat([head, header, zip]);
}

let cacheDir;
let server;
let base;

test.before(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-ext-cache-'));
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>ext</title><p>extension fixture</p>');
  });
  base = `http://127.0.0.1:${await listenSafe(server)}/`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(cacheDir, { recursive: true, force: true });
});

test('CRX 头解析：v2/v3 剥头、坏魔数/版本报 INVALID_ARGUMENT', () => {
  const zip = makeZip([{ name: 'manifest.json', data: '{"name":"x","version":"1"}' }]);
  const v3 = makeCrx3(zip);
  const stripped = stripCrxHeader(v3);
  assert.equal(stripped.version, 3);
  assert.deepEqual(stripped.zip, zip);

  const v2Head = Buffer.alloc(16);
  v2Head.write('Cr24', 0, 'latin1');
  v2Head.writeUInt32LE(2, 4);
  v2Head.writeUInt32LE(4, 8);
  v2Head.writeUInt32LE(6, 12);
  const v2 = Buffer.concat([v2Head, Buffer.alloc(10), zip]);
  assert.equal(stripCrxHeader(v2).version, 2);

  assert.throws(() => stripCrxHeader(Buffer.from('PK1234')), /CRX/);
  const badVersion = Buffer.alloc(16);
  badVersion.write('Cr24', 0, 'latin1');
  badVersion.writeUInt32LE(9, 4);
  assert.throws(() => stripCrxHeader(badVersion), /CRX 版本/);
});

test('prepareExtension：目录、zip、crx 都能变成可加载目录', async () => {
  const dirMeta = await prepareExtension(EXT_DIR);
  assert.equal(dirMeta.source, 'dir');
  assert.equal(dirMeta.name, 'Ipsenav Hello');

  const zipPath = path.join(cacheDir, 'hello.zip');
  const zip = makeZip([
    { name: 'manifest.json', data: JSON.stringify({ manifest_version: 3, name: 'Zip Ext', version: '2.0.0' }) },
    { name: 'content.js', data: 'window.__zipExt = true;' },
  ]);
  await writeFile(zipPath, zip);
  const zipMeta = await prepareExtension(zipPath, { cacheDir });
  assert.equal(zipMeta.source, 'zip');
  assert.equal(zipMeta.name, 'Zip Ext');
  assert.equal((await readFile(path.join(zipMeta.dir, 'content.js'), 'utf8')).includes('__zipExt'), true);

  const crxPath = path.join(cacheDir, 'hello.crx');
  await writeFile(crxPath, makeCrx3(zip));
  const crxMeta = await prepareExtension(crxPath, { cacheDir });
  assert.equal(crxMeta.source, 'crx');
  assert.equal(crxMeta.name, 'Zip Ext');
});

test('启动时加载扩展：content script 生效，listExtensions 能读到 id/name', { skip: EXT_SKIP }, async () => {
  const session = await Session.open({ mode: 'headless', extensions: [EXT_DIR] });
  try {
    await session.navigate(base);
    assert.equal(await session.eval('document.documentElement.dataset.ipsenavExt'), 'hello');
    const list = await session.listExtensions();
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'Ipsenav Hello');
    assert.match(list[0].id, /^[a-p]{32}$/);
    assert.equal(list[0].state, 'ENABLED');
  } finally {
    await session.close();
  }
});

test('运行时安装/卸载：extensionRuntime 下 loadUnpacked 生效', async () => {
  const session = await Session.open({ mode: 'headless', extensionRuntime: true });
  try {
    const installed = await session.installExtension(EXT_DIR);
    assert.match(installed.id, /^[a-p]{32}$/);
    assert.equal(installed.reloadRequired, true);
    assert.equal(installed.pages?.popup, 'popup.html');
    await session.navigate(base);
    assert.equal(await session.eval('document.documentElement.dataset.ipsenavExt'), 'hello');
    // 扩展页（popup/options）能当标签页打开，页面里有 chrome.* API。
    await session.navigate(`chrome-extension://${installed.id}/popup.html`);
    assert.equal(await session.eval('chrome.runtime.id'), installed.id);
    assert.equal(await session.eval('document.body.dataset.popup'), 'ready');
    await session.eval("document.getElementById('popup-btn').click()");
    assert.equal(await session.eval('document.body.dataset.clicked'), '1');
    const list = await session.listExtensions();
    assert.ok(list.some((item) => item.id === installed.id && item.name === 'Ipsenav Hello'));
    assert.equal(list.find((item) => item.id === installed.id)?.pages?.popup, 'popup.html');
    await session.uninstallExtension(installed.id);
    assert.equal((await session.listExtensions()).length, 0);
  } finally {
    await session.close();
  }
});

test('未开启 extensionRuntime 时安装报 UNSUPPORTED', async () => {
  const session = await Session.open({ mode: 'headless' });
  try {
    await assert.rejects(() => session.installExtension(EXT_DIR), (error) => error.code === 'UNSUPPORTED');
  } finally {
    await session.close();
  }
});
