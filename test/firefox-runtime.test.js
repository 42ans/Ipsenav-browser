/** Firefox 固定运行时清单与路径解析，不下载、不启动浏览器。 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import { findFirefox, findGeckodriver, firefoxPlatformKey, readFirefoxManifest, resolvePinnedFirefox } from '../src/runtime-firefox.js';

test('runtime.json 固定 Firefox 162.0.1、geckodriver 0.37.1 与四个平台校验值', async () => {
  const spec = await readFirefoxManifest();
  assert.equal(spec.version, '162.0.1');
  assert.equal(spec.geckodriver.version, '0.37.1');
  assert.match(spec.platforms.win64.sha256, /^[0-9a-f]{64}$/);
  assert.match(spec.platforms.linux64.sha256, /^[0-9a-f]{64}$/);
  assert.match(spec.geckodriver.platforms.win64.sha256, /^[0-9a-f]{64}$/);
  assert.match(spec.geckodriver.platforms.linux64.sha256, /^[0-9a-f]{64}$/);
  assert.equal(spec.platforms.win64.archive, 'installer');
  assert.equal(spec.platforms.linux64.archive, 'tar.xz');
});

test('Firefox 固定运行时只支持 Windows x64 与 Linux x64 平台键', () => {
  assert.equal(firefoxPlatformKey('win32', 'x64'), 'win64');
  assert.equal(firefoxPlatformKey('linux', 'x64'), 'linux64');
  assert.equal(firefoxPlatformKey('darwin', 'arm64'), null);
  assert.equal(firefoxPlatformKey('win32', 'arm64'), null);
});

test('系统 Firefox 与 geckodriver 查找支持标准路径与环境覆盖', () => {
  const envSource = { ProgramFiles: 'C:/Program Files', PATH: 'C:/tools' };
  const expectedFirefox = path.win32.join('C:/Program Files', 'Mozilla Firefox', 'firefox.exe');
  assert.equal(findFirefox({ platform: 'win32', envSource, exists: (file) => file === expectedFirefox }), expectedFirefox);
  assert.equal(findFirefox({ platform: 'linux', envSource: { PATH: '/usr/local/bin:/usr/bin', IPSENAV_FIREFOX: '/opt/firefox/firefox' }, exists: (file) => file === '/opt/firefox/firefox' }), '/opt/firefox/firefox');
  assert.equal(findGeckodriver({ platform: 'linux', envSource: { PATH: '/usr/local/bin:/usr/bin' }, exists: (file) => file === '/usr/bin/geckodriver' }), '/usr/bin/geckodriver');
  const expectedDriver = path.win32.resolve('C:/custom/geckodriver.exe');
  assert.equal(findGeckodriver({ platform: 'win32', envSource: { PATH: 'C:/tools', IPSENAV_GECKODRIVER: 'C:/custom/geckodriver.exe' }, exists: (file) => path.win32.resolve(file) === expectedDriver }), expectedDriver);
});

test('固定版本 Firefox 解析可以使用显式路径覆盖，关闭覆盖后只认缓存', async () => {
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
    const overridden = await resolvePinnedFirefox({ cacheDir: path.join(dir, 'cache') });
    assert.equal(overridden.firefoxPath, firefox);
    assert.equal(overridden.driverPath, driver);
    assert.equal(overridden.version, '162.0.1');
    const noOverride = await resolvePinnedFirefox({ cacheDir: path.join(dir, 'cache'), allowEnvOverride: false });
    assert.equal(noOverride, null);
  } finally {
    if (oldFirefox === undefined) delete process.env.IPSENAV_FIREFOX;
    else process.env.IPSENAV_FIREFOX = oldFirefox;
    if (oldDriver === undefined) delete process.env.IPSENAV_GECKODRIVER;
    else process.env.IPSENAV_GECKODRIVER = oldDriver;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
