/**
 * browser_mode 与 IPSENAV_BROWSER_MODE 的选择、优先级与回退边界。
 * 纯决策测试注入运行时查找函数，不启动浏览器。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';

import { BROWSER_MODES, isValidBrowserMode, normalizeBrowserMode } from '../src/browser-mode.js';
import { ensureConfig } from '../src/config.js';
import { configuredBrowserMode, resolveBrowser } from '../src/engine.js';
import { STATE_DIR_NAME } from '../src/identity.js';

const pinnedChrome = { engine: 'chromium', source: 'pinned', path: '/cache/chromium', version: '157.0.0.0', platform: 'win64' };
const pinnedFirefox = { engine: 'firefox', source: 'pinned', firefoxPath: '/cache/firefox', driverPath: '/cache/geckodriver', version: '162.0.1', driverVersion: '0.37.1', platform: 'linux64' };

function deps(overrides = {}) {
  return {
    findChrome: () => null,
    findFirefox: () => null,
    findGeckodriver: () => null,
    resolvePinnedChrome: async () => null,
    resolvePinnedFirefox: async () => null,
    resolveChrome: async () => null,
    platform: 'linux',
    arch: 'x64',
    ...overrides,
  };
}

test('browser_mode 只有四个规范取值，大小写与首尾空白归一化', () => {
  assert.deepEqual(BROWSER_MODES, ['system-chrome', 'chromium', 'system-firefox', 'firefox']);
  assert.equal(normalizeBrowserMode(' Firefox '), 'firefox');
  assert.equal(normalizeBrowserMode('SYSTEM-FIREFOX'), 'system-firefox');
  assert.equal(isValidBrowserMode('system-chrome'), true);
  assert.equal(isValidBrowserMode('chrome'), false);
  assert.equal(isValidBrowserMode('gecko'), false);
  assert.equal(isValidBrowserMode(''), false);
  assert.equal(isValidBrowserMode(42), false);
});

test('环境变量优先于 config.json；两边都空时没有显式模式', () => {
  assert.deepEqual(configuredBrowserMode({ envValue: 'firefox', config: { browser_mode: 'chromium' } }), { mode: 'firefox', source: 'env' });
  assert.deepEqual(configuredBrowserMode({ envValue: '', config: { browser_mode: 'chromium' } }), { mode: 'chromium', source: 'config' });
  assert.deepEqual(configuredBrowserMode({ envValue: undefined, config: {} }), { mode: null, source: 'default' });
});

test('环境变量非法时报 CONFIG_INVALID，不静默回退 config', () => {
  assert.throws(
    () => configuredBrowserMode({ envValue: 'gecko', config: { browser_mode: 'firefox' } }),
    (error) => error.code === 'CONFIG_INVALID' && /IPSENAV_BROWSER_MODE/.test(error.message),
  );
});

test('config.json 校验 browser_mode，保留合法值并合并写入', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-browser-mode-'));
  try {
    const stateDir = path.join(home, STATE_DIR_NAME);
    await mkdir(stateDir, { recursive: true });
    const file = path.join(stateDir, 'config.json');
    await writeFile(file, JSON.stringify({ profileHome: path.join(home, 'profiles'), browser_mode: 'system-firefox' }), 'utf8');
    assert.equal(ensureConfig({ stateDir, homeDir: home }).value.browser_mode, 'system-firefox');
    await writeFile(file, JSON.stringify({ browser_mode: 'netscape' }), 'utf8');
    assert.throws(
      () => ensureConfig({ stateDir, homeDir: home }),
      (error) => error.code === 'CONFIG_INVALID' && /browser_mode/.test(error.message),
    );
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('chromium 只接受固定 Chromium，缺少时不回退系统 Chrome', async () => {
  await assert.rejects(
    () => resolveBrowser({ envValue: 'chromium' }, deps({ findChrome: () => '/system/chrome', resolvePinnedChrome: async () => null })),
    (error) => error.code === 'CONTAINER_ERROR' && /ipsenav up/.test(error.message),
  );
  const selected = await resolveBrowser({ envValue: 'chromium' }, deps({ resolvePinnedChrome: async () => pinnedChrome }));
  assert.equal(selected.engine, 'chromium');
  assert.equal(selected.path, pinnedChrome.path);
  assert.equal(selected.source, 'pinned');
  assert.equal(selected.fallback, false);
});

test('system-chrome 有系统 Chrome 用它，没有则回退固定 Chromium', async () => {
  const system = await resolveBrowser({ envValue: 'system-chrome' }, deps({ findChrome: () => '/system/chrome', resolvePinnedChrome: async () => pinnedChrome }));
  assert.equal(system.source, 'system');
  assert.equal(system.path, '/system/chrome');
  assert.equal(system.fallback, false);
  const fallback = await resolveBrowser({ envValue: 'system-chrome' }, deps({ resolvePinnedChrome: async () => pinnedChrome }));
  assert.equal(fallback.source, 'pinned');
  assert.equal(fallback.path, pinnedChrome.path);
  assert.equal(fallback.fallback, true);
});

test('firefox 只接受固定版本 Firefox，缺少时不回退系统 Firefox', async () => {
  await assert.rejects(
    () => resolveBrowser({ envValue: 'firefox' }, deps({ findFirefox: () => '/system/firefox', findGeckodriver: () => '/system/geckodriver' })),
    (error) => error.code === 'CONTAINER_ERROR' && /up --firefox/.test(error.message),
  );
  const selected = await resolveBrowser({ envValue: 'firefox' }, deps({ resolvePinnedFirefox: async () => pinnedFirefox }));
  assert.equal(selected.engine, 'firefox');
  assert.equal(selected.firefoxPath, pinnedFirefox.firefoxPath);
  assert.equal(selected.driverPath, pinnedFirefox.driverPath);
  assert.equal(selected.source, 'pinned');
});

test('Firefox 两个模式在 Windows、macOS 与 Linux arm64 上直接拒绝，不调用任何查找或启动依赖', async () => {
  for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['linux', 'arm64']]) {
    for (const mode of ['firefox', 'system-firefox']) {
      const calls = [];
      const record = (name, value) => async () => {
        calls.push(name);
        return value;
      };
      await assert.rejects(
        () => resolveBrowser(
          { envValue: mode },
          deps({
            platform,
            arch,
            findFirefox: () => { calls.push('findFirefox'); return '/system/firefox'; },
            findGeckodriver: () => { calls.push('findGeckodriver'); return '/system/geckodriver'; },
            resolvePinnedFirefox: record('resolvePinnedFirefox', pinnedFirefox),
            resolvePinnedChrome: record('resolvePinnedChrome', pinnedChrome),
            resolveChrome: record('resolveChrome', pinnedChrome),
          }),
        ),
        (error) => error.code === 'CONTAINER_ERROR'
          && /仅支持 Linux x64/.test(error.message)
          && error.message.includes(`${platform} ${arch}`)
          && /Chromium/.test(error.message)
          && error.extra.browserMode === mode,
      );
      assert.deepEqual(calls, [], `${platform} ${arch} 的 ${mode} 不应触发任何运行时查找或回退`);
    }
  }
});

test('system-firefox 优先系统 Firefox 与 geckodriver，没有 Firefox 时回退固定版本 Firefox', async () => {
  const system = await resolveBrowser(
    { envValue: 'system-firefox' },
    deps({
      findFirefox: () => '/system/firefox',
      findGeckodriver: () => '/system/geckodriver',
      resolvePinnedFirefox: async () => pinnedFirefox,
    }),
  );
  assert.equal(system.engine, 'firefox');
  assert.equal(system.source, 'system');
  assert.equal(system.firefoxPath, '/system/firefox');
  assert.equal(system.driverPath, '/system/geckodriver');
  assert.equal(system.fallback, false);

  const fallback = await resolveBrowser({ envValue: 'system-firefox' }, deps({ resolvePinnedFirefox: async () => pinnedFirefox }));
  assert.equal(fallback.source, 'pinned');
  assert.equal(fallback.firefoxPath, pinnedFirefox.firefoxPath);
  assert.equal(fallback.fallback, true);
});

test('system-firefox 找到系统 Firefox 但完全没有 geckodriver 时明确报错', async () => {
  await assert.rejects(
    () => resolveBrowser({ envValue: 'system-firefox' }, deps({ findFirefox: () => '/system/firefox', findGeckodriver: () => null })),
    (error) => error.code === 'CONTAINER_ERROR' && /geckodriver/.test(error.message),
  );
});

test('环境变量覆盖 config：config=chromium 但环境为 firefox 时选固定版本 Firefox', async () => {
  const selected = await resolveBrowser(
    { envValue: 'firefox', config: { browser_mode: 'chromium' } },
    deps({ resolvePinnedChrome: async () => pinnedChrome, resolvePinnedFirefox: async () => pinnedFirefox }),
  );
  assert.equal(selected.engine, 'firefox');
  assert.equal(selected.requestedMode, 'firefox');
  assert.equal(selected.modeSource, 'env');
});

test('未配置 browser_mode 时沿用既有自动解析，不改变默认引擎', async () => {
  const selected = await resolveBrowser({ envValue: '', config: {} }, deps({ resolveChrome: async () => pinnedChrome }));
  assert.equal(selected.engine, 'chromium');
  assert.equal(selected.requestedMode, null);
  assert.equal(selected.modeSource, 'default');
  const system = await resolveBrowser({ envValue: '', config: {} }, deps({ resolveChrome: async () => null, findChrome: () => '/legacy/chrome' }));
  assert.equal(system.source, 'system');
  assert.equal(system.path, '/legacy/chrome');
});
