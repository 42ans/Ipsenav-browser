import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { deflateRawSync, crc32 } from 'node:zlib';
import { ensureChromium, platformKey, resolvePinnedChrome, installDir } from '../src/runtime.js';

function buildStubZip() {
  const entries = [
    { name: 'chrome-win64/chrome.exe', content: 'stub-browser' },
    { name: 'chrome-win64/icudtl.dat', content: 'x'.repeat(1024) },
    { name: 'chrome-linux64/chrome', content: 'stub-browser' },
    { name: 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', content: 'stub-browser' },
  ];

  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const content = Buffer.from(entry.content);
    const data = deflateRawSync(content);
    const crc = crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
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

const zip = buildStubZip();
const sha256 = createHash('sha256').update(zip).digest('hex');
const platform = platformKey();

test('ensureChromium：下载 → 校验 → 解压 → 安装，二次命中缓存', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-runtime-'));
  const cacheDir = path.join(dir, 'cache');
  let requests = 0;

  const server = http.createServer((request, response) => {
    requests += 1;
    response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length });
    response.end(zip);
  });
  const base = `http://127.0.0.1:${await listenSafe(server)}`;

  const manifestPath = path.join(dir, 'runtime.json');
  await writeFile(
    manifestPath,
    JSON.stringify({
      version: '1.2.3-test',
      source: base,
      mirror: null,
      platforms: {
        [platform]: {
          url: '/chrome.zip',
          sha256,
          root: platform.startsWith('win') ? 'chrome-win64' : platform.startsWith('linux') ? 'chrome-linux64' : 'chrome-mac-arm64',
          executable: platform.startsWith('win') ? 'chrome.exe' : platform.startsWith('linux') ? 'chrome' : 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        },
      },
    }),
  );

  try {
    const first = await ensureChromium({ manifestPath, cacheDir });
    assert.equal(first.cached, false);
    assert.equal(first.sha256, sha256);
    assert.ok(existsSync(first.path), `可执行文件不存在: ${first.path}`);
    if (process.platform !== 'win32') {
      assert.ok(((await stat(first.path)).mode & 0o111) !== 0, '没有 Unix mode 的归档也要给主程序补执行位');
    }

    const second = await ensureChromium({ manifestPath, cacheDir });
    assert.equal(second.cached, true);
    assert.equal(requests, 1, '第二次不应再下载');

    const resolved = await resolvePinnedChrome({ manifestPath, cacheDir });
    assert.equal(resolved?.version, '1.2.3-test');
    assert.equal(resolved?.path, first.path);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('ensureChromium：sha256 不匹配时拒绝安装', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-runtime-'));
  const cacheDir = path.join(dir, 'cache');

  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/zip' });
    response.end(zip);
  });
  const base = `http://127.0.0.1:${await listenSafe(server)}`;

  const manifestPath = path.join(dir, 'runtime.json');
  await writeFile(
    manifestPath,
    JSON.stringify({
      version: '9.9.9-test',
      source: base,
      platforms: {
        [platform]: { url: '/chrome.zip', sha256: 'deadbeef', root: 'chrome-win64', executable: 'chrome.exe' },
      },
    }),
  );

  try {
    await assert.rejects(() => ensureChromium({ manifestPath, cacheDir }), /sha256 不匹配/);
    const dirPath = installDir({ version: '9.9.9-test', platforms: { [platform]: {} } }, platform, cacheDir);
    assert.equal(existsSync(dirPath), false, '失败不应留下安装目录');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('ensureChromium：--from 本地归档安装', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-runtime-'));
  const cacheDir = path.join(dir, 'cache');
  const zipPath = path.join(dir, 'chrome.zip');
  await writeFile(zipPath, zip);

  const manifestPath = path.join(dir, 'runtime.json');
  await writeFile(
    manifestPath,
    JSON.stringify({
      version: '2.0.0-test',
      source: 'http://127.0.0.1:1/never',
      platforms: {
        [platform]: {
          url: '/chrome.zip',
          sha256,
          root: platform.startsWith('win') ? 'chrome-win64' : platform.startsWith('linux') ? 'chrome-linux64' : 'chrome-mac-arm64',
          executable: platform.startsWith('win') ? 'chrome.exe' : platform.startsWith('linux') ? 'chrome' : 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        },
      },
    }),
  );

  try {
    const info = await ensureChromium({ manifestPath, cacheDir, from: zipPath });
    assert.equal(info.source, 'file');
    assert.equal(info.cached, false);
    assert.ok(existsSync(info.path));
    const size = (await stat(zipPath)).size;
    assert.equal(info.size, size);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
