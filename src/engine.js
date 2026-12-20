/**
 * 浏览器后端选择：config.json 的 browser_mode 与环境变量 IPSENAV_BROWSER_MODE。
 *
 * 优先级：环境变量 > config.json > 既有自动顺序。显式模式只会在规定范围内回退，
 * 不跨浏览器静默回退：system-chrome 回退到固定 Chromium，system-firefox 在 Linux x64
 * 回退到固定版本 Firefox；chromium / firefox 不回退到系统浏览器。Firefox 两个模式
 * 暂时只在 Linux x64 开放，其他平台直接拒绝，不下载也不启动 Firefox。
 */

import { CONFIG } from './paths.js';
import { env, envLabel } from './identity.js';
import { Codes, IpsenavError } from './errors.js';
import { BROWSER_MODES, normalizeBrowserMode } from './browser-mode.js';
import { findChrome } from './chrome.js';
import { resolveChrome, resolveInstalledChromium } from './runtime.js';
import { findFirefox, findGeckodriver, firefoxUnavailableReason, resolvePinnedFirefox } from './runtime-firefox.js';

/**
 * 读出显式模式与来源；都不存在时返回 { mode: null, source: 'default' }。
 */
export function configuredBrowserMode({ envValue = env('BROWSER_MODE'), config = CONFIG } = {}) {
  if (envValue !== undefined && envValue !== null && String(envValue).trim() !== '') {
    const mode = normalizeBrowserMode(String(envValue));
    if (!mode) {
      throw new IpsenavError(
        Codes.CONFIG_INVALID,
        `${envLabel('BROWSER_MODE')} 无效: ${envValue}（可用 ${BROWSER_MODES.join(' / ')}）`,
      );
    }
    return { mode, source: 'env' };
  }
  const configured = config?.browser_mode;
  if (configured !== undefined && configured !== null && String(configured).trim() !== '') {
    const mode = normalizeBrowserMode(String(configured));
    if (!mode) {
      throw new IpsenavError(
        Codes.CONFIG_INVALID,
        `browser_mode 无效: ${configured}（可用 ${BROWSER_MODES.join(' / ')}）`,
      );
    }
    return { mode, source: 'config' };
  }
  return { mode: null, source: 'default' };
}

function unavailable(message, requestedMode, source, extra = {}) {
  return new IpsenavError(Codes.CONTAINER_ERROR, message, { browserMode: requestedMode ?? 'auto', source, ...extra });
}

function chromiumResult({ path, version = null, source, platform = null, requestedMode = null, modeSource = 'default', fallback = false }) {
  return {
    engine: 'chromium',
    path,
    version,
    platform,
    source,
    requestedMode,
    modeSource,
    effectiveMode: source === 'system' ? 'system-chrome' : 'chromium',
    fallback,
  };
}

function firefoxResult({ firefoxPath, driverPath, version = null, driverVersion = null, source, requestedMode, modeSource, fallback = false }) {
  return {
    engine: 'firefox',
    path: firefoxPath,
    firefoxPath,
    driverPath,
    version,
    driverVersion,
    source,
    requestedMode,
    modeSource,
    effectiveMode: source === 'system' ? 'system-firefox' : 'firefox',
    fallback,
  };
}

/**
 * 按当前配置与环境解析本次使用的引擎与可执行文件。
 * @returns {Promise<object>} 后端无关的解析结果；调用方按 engine 分派。
 */
export async function resolveBrowser({
  browserMode,
  envValue,
  config = CONFIG,
  manifestPath,
  cacheDir,
} = {}, deps = {}) {
  const findSystemChrome = deps.findChrome ?? findChrome;
  const findSystemFirefox = deps.findFirefox ?? findFirefox;
  const findSystemDriver = deps.findGeckodriver ?? findGeckodriver;
  const pinnedChrome = deps.resolvePinnedChrome ?? resolveInstalledChromium;
  const pinnedFirefoxFn = deps.resolvePinnedFirefox ?? resolvePinnedFirefox;
  const legacyChrome = deps.resolveChrome ?? resolveChrome;
  let selection;
  if (browserMode !== undefined && browserMode !== null && String(browserMode).trim() !== '') {
    const mode = normalizeBrowserMode(String(browserMode));
    if (!mode) throw new IpsenavError(Codes.CONFIG_INVALID, `无效的浏览器模式: ${browserMode}（可用 ${BROWSER_MODES.join(' / ')}）`);
    selection = { mode, source: 'option' };
  } else {
    selection = configuredBrowserMode({ envValue, config });
  }
  const { mode, source: modeSource } = selection;
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const runtimeArgs = { ...(manifestPath ? { manifestPath } : {}), ...(cacheDir ? { cacheDir } : {}) };
  const firefoxArgs = { ...(manifestPath ? { manifestPath } : {}), ...(cacheDir ? { cacheDir } : {}), platform, arch };

  if (!mode) {
    const chrome = await legacyChrome(runtimeArgs);
    if (chrome) {
      return chromiumResult({
        path: chrome.path,
        version: chrome.version,
        source: chrome.source,
        requestedMode: null,
        modeSource: 'default',
      });
    }
    const system = findSystemChrome();
    if (system) return chromiumResult({ path: system, source: 'system', requestedMode: null, modeSource: 'default' });
    throw unavailable('没有可用的浏览器运行时。运行 ipsenav up 安装固定版本 Chromium，或安装系统 Chrome', null, 'default');
  }

  if (mode === 'chromium') {
    const pinned = await pinnedChrome(runtimeArgs);
    if (pinned) return chromiumResult({ ...pinned, requestedMode: mode, modeSource });
    throw unavailable('browser_mode=chromium 需要固定版本 Chromium，但尚未安装；先运行 ipsenav up 或 ipsenav up --system', mode, modeSource);
  }

  if (mode === 'system-chrome') {
    const system = findSystemChrome();
    if (system) return chromiumResult({ path: system, source: 'system', requestedMode: mode, modeSource });
    const pinned = await pinnedChrome(runtimeArgs);
    if (pinned) return chromiumResult({ ...pinned, source: 'pinned', requestedMode: mode, modeSource, fallback: true });
    throw unavailable('browser_mode=system-chrome 找不到系统 Chrome，也没有可回退的固定版本 Chromium；运行 ipsenav up 下载固定 Chromium', mode, modeSource);
  }

  const firefoxModes = mode === 'firefox' || mode === 'system-firefox';
  if (firefoxModes) {
    const unsupported = firefoxUnavailableReason(platform, arch);
    if (unsupported) throw unavailable(unsupported, mode, modeSource);
  }

  const pinnedFirefox = await pinnedFirefoxFn(firefoxArgs);

  if (mode === 'firefox') {
    if (pinnedFirefox) return firefoxResult({ ...pinnedFirefox, requestedMode: mode, modeSource });
    throw unavailable('browser_mode=firefox 需要固定版本 Firefox，但尚未安装；先运行 ipsenav up --firefox', mode, modeSource);
  }

  if (mode === 'system-firefox') {
    const systemFirefox = findSystemFirefox();
    const driver = findSystemDriver() ?? pinnedFirefox?.driverPath ?? null;
    if (systemFirefox && driver) {
      return firefoxResult({
        firefoxPath: systemFirefox,
        driverPath: driver,
        version: null,
        driverVersion: pinnedFirefox?.driverVersion ?? null,
        source: 'system',
        requestedMode: mode,
        modeSource,
      });
    }
    if (systemFirefox && !driver) {
      throw unavailable('browser_mode=system-firefox 找到了系统 Firefox，但缺少 geckodriver；运行 ipsenav up --firefox 安装固定 geckodriver 与回退的固定版本 Firefox', mode, modeSource);
    }
    if (pinnedFirefox) {
      return firefoxResult({ ...pinnedFirefox, requestedMode: mode, modeSource, fallback: true });
    }
    throw unavailable('browser_mode=system-firefox 找不到系统 Firefox，也没有可回退的固定版本 Firefox；运行 ipsenav up --firefox 下载，或安装系统 Firefox', mode, modeSource);
  }

  throw new IpsenavError(Codes.CONFIG_INVALID, `不支持的浏览器模式: ${mode}`);
}

/** 供 doctor 展示的安全描述，不启动浏览器。 */
export async function describeBrowserSelection(options = {}) {
  try {
    const resolved = await resolveBrowser(options);
    return {
      ok: true,
      ...resolved,
      label: resolved.engine === 'firefox'
        ? resolved.source === 'system'
          ? '系统 Firefox'
          : `固定版本 Firefox ${resolved.version}${resolved.fallback ? '（系统 Firefox 不可用，已回退）' : ''}`
        : resolved.source === 'system'
          ? '系统 Chrome'
          : `固定 Chromium ${resolved.version}${resolved.fallback ? '（系统 Chrome 不可用，已回退）' : ''}`,
    };
  } catch (error) {
    return { ok: false, code: error.code ?? 'ERROR', message: error.message };
  }
}
