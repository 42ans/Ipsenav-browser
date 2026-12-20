/** Firefox 固定运行时清单、路径解析与本地 ZIP 解包，不联网、不启动浏览器。 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';

import {
  ensureFirefox,
  findFirefox,
  findGeckodriver,
  firefoxPlatformKey,
  readFirefoxManifest,
  resolvePinnedFirefox,
} from '../src/runtime-firefox.js';

function buildStubZip(entries) {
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

test('runtime.json 的 Firefox 固定运行时暂时只包含 Linux x64 归档与校验值', async () => {
  const spec = await readFirefoxManifest();
  assert.equal(spec.version, '162.0.1');
  assert.equal(spec.geckodriver.version, '0.37.1');
  assert.deepEqual(Object.keys(spec.platforms), ['linux64']);
  assert.deepEqual(Object.keys(spec.geckodriver.platforms), ['linux64']);
  assert.match(spec.platforms.linux64.sha256, /^[0-9a-f]{64}$/);
  assert.match(spec.geckodriver.platforms.linux64.sha256, /^[0-9a-f]{64}$/);
  assert.equal(spec.platforms.linux64.url, 'https://archive.mozilla.org/pub/firefox/releases/162.0.1/linux-x86_64/en-US/firefox-162.0.1.tar.xz');
  assert.equal(spec.platforms.linux64.sha256, '0bba1f8c3c0187f1a1fff7de07ff4eb25a6524eb8ed2de8d638a2eed1e310d1a');
  assert.equal(spec.platforms.linux64.size, 93126232);
  assert.equal(spec.platforms.linux64.root, 'firefox');
  assert.equal(spec.platforms.linux64.executable, 'firefox');
  assert.equal(spec.platforms.linux64.archive, 'tar.xz');
  assert.equal(spec.geckodriver.platforms.linux64.archive, 'tar.gz');
});

test('ensureFirefox 仅在 Linux x64 从本地归档解包并命中缓存', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-firefox-zip-'));
  const platform = 'linux64';
  const firefoxZip = buildStubZip([
    { name: 'firefox/firefox', content: 'archive-browser' },
    { name: 'firefox/application.ini', content: '[App]\nVersion=1.2.3-test\n' },
  ]);
  const driverZip = buildStubZip([{ name: 'geckodriver', content: 'stub-driver' }]);
  const firefoxSha = createHash('sha256').update(firefoxZip).digest('hex');
  const driverSha = createHash('sha256').update(driverZip).digest('hex');
  const firefoxArchive = path.join(dir, 'firefox-portable.zip');
  const driverArchive = path.join(dir, 'geckodriver.zip');
  const manifestPath = path.join(dir, 'runtime.json');
  const cacheDir = path.join(dir, 'cache');
  await writeFile(firefoxArchive, firefoxZip);
  await writeFile(driverArchive, driverZip);
  await writeFile(manifestPath, JSON.stringify({
    firefox: {
      version: '1.2.3-test',
      geckodriver: {
        version: '9.9.9-test',
        platforms: {
          [platform]: {
            url: 'https://invalid.test/geckodriver.zip',
            sha256: driverSha,
            size: driverZip.length,
            archive: 'zip',
            root: '.',
            executable: 'geckodriver',
          },
        },
      },
      platforms: {
        [platform]: {
          url: 'https://invalid.test/firefox-portable.zip',
          sha256: firefoxSha,
          size: firefoxZip.length,
          archive: 'zip',
          root: 'firefox',
          executable: 'firefox',
        },
      },
    },
  }));
  try {
    const first = await ensureFirefox({
      manifestPath,
      cacheDir,
      fromFirefox: firefoxArchive,
      fromDriver: driverArchive,
      platform: 'linux',
      arch: 'x64',
    });
    assert.equal(first.version, '1.2.3-test');
    assert.equal(first.firefoxPath, path.join(cacheDir, 'firefox', '1.2.3-test', platform, 'firefox', 'firefox'));
    assert.equal(first.driverPath, path.join(cacheDir, 'geckodriver', '9.9.9-test', platform, 'geckodriver'));
    assert.equal(first.cached, false);
    assert.equal(await readFile(first.firefoxPath, 'utf8'), 'archive-browser');
    assert.equal(await readFile(first.driverPath, 'utf8'), 'stub-driver');
    const info = JSON.parse(await readFile(path.join(cacheDir, 'firefox', '1.2.3-test', platform, 'install.json'), 'utf8'));
    assert.equal(info.sha256, firefoxSha);
    const second = await ensureFirefox({
      manifestPath,
      cacheDir,
      fromFirefox: firefoxArchive,
      fromDriver: driverArchive,
      platform: 'linux',
      arch: 'x64',
    });
    assert.equal(second.cached, true);
    assert.equal(second.firefoxPath, first.firefoxPath);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test('ensureFirefox 在 Windows、macOS 与 Linux arm64 上拒绝且不创建缓存', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-firefox-unsupported-'));
  try {
    for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['linux', 'arm64']]) {
      const cacheDir = path.join(dir, `cache-${platform}-${arch}`);
      await assert.rejects(
        () => ensureFirefox({ manifestPath: path.join(dir, 'missing-runtime.json'), cacheDir, platform, arch }),
        (error) => /仅支持 Linux x64/.test(error.message) && error.message.includes(`${platform} ${arch}`),
      );
      assert.equal(existsSync(cacheDir), false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test('Firefox 平台键只接受 Linux x64', () => {
  assert.equal(firefoxPlatformKey('win32', 'x64'), null);
  assert.equal(firefoxPlatformKey('linux', 'x64'), 'linux64');
  assert.equal(firefoxPlatformKey('linux', 'arm64'), null);
  assert.equal(firefoxPlatformKey('darwin', 'arm64'), null);
  assert.equal(firefoxPlatformKey('win32', 'arm64'), null);
});

test('系统 Firefox 与 geckodriver 查找只覆盖 Linux x64，Windows 的路径与环境覆盖均忽略', () => {
  assert.equal(findFirefox({ platform: 'linux', arch: 'x64', envSource: { PATH: '/usr/local/bin:/usr/bin', IPSENAV_FIREFOX: '/opt/firefox/firefox' }, exists: (file) => file === '/opt/firefox/firefox' }), '/opt/firefox/firefox');
  assert.equal(findGeckodriver({ platform: 'linux', arch: 'x64', envSource: { PATH: '/usr/local/bin:/usr/bin' }, exists: (file) => file === '/usr/bin/geckodriver' }), '/usr/bin/geckodriver');
  const windowsEnv = { ProgramFiles: 'C:/Program Files', PATH: 'C:/tools', IPSENAV_FIREFOX: 'C:/custom/firefox.exe', IPSENAV_GECKODRIVER: 'C:/custom/geckodriver.exe' };
  assert.equal(findFirefox({ platform: 'win32', envSource: windowsEnv, exists: () => true }), null);
  assert.equal(findGeckodriver({ platform: 'win32', envSource: windowsEnv, exists: () => true }), null);
  assert.equal(findFirefox({ platform: 'linux', arch: 'arm64', envSource: {}, exists: () => true }), null);
  assert.equal(findGeckodriver({ platform: 'darwin', envSource: {}, exists: () => true }), null);
});

test('固定版本 Firefox 解析的显式路径覆盖只在 Linux x64 生效，Windows 无法绕过', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-firefox-runtime-'));
  const oldFirefox = process.env.IPSENAV_FIREFOX;
  const oldDriver = process.env.IPSENAV_GECKODRIVER;
  try {
    const firefox = path.join(dir, 'firefox');
    const driver = path.join(dir, 'geckodriver');
    await writeFile(firefox, 'fake');
    await writeFile(driver, 'fake');
    process.env.IPSENAV_FIREFOX = firefox;
    process.env.IPSENAV_GECKODRIVER = driver;
    const overridden = await resolvePinnedFirefox({ cacheDir: path.join(dir, 'cache'), platform: 'linux', arch: 'x64' });
    assert.equal(overridden.firefoxPath, firefox);
    assert.equal(overridden.driverPath, driver);
    assert.equal(overridden.version, '162.0.1');
    const noOverride = await resolvePinnedFirefox({ cacheDir: path.join(dir, 'cache'), allowEnvOverride: false, platform: 'linux', arch: 'x64' });
    assert.equal(noOverride, null);
    assert.equal(await resolvePinnedFirefox({ cacheDir: path.join(dir, 'cache'), platform: 'win32', arch: 'x64' }), null);
    assert.equal(await resolvePinnedFirefox({ cacheDir: path.join(dir, 'cache'), platform: 'darwin', arch: 'arm64' }), null);
  } finally {
    if (oldFirefox === undefined) delete process.env.IPSENAV_FIREFOX;
    else process.env.IPSENAV_FIREFOX = oldFirefox;
    if (oldDriver === undefined) delete process.env.IPSENAV_GECKODRIVER;
    else process.env.IPSENAV_GECKODRIVER = oldDriver;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
