/**
 * 浏览器后端选择。
 *
 * 显式配置只有四种取值；未配置时返回 null，由调用方沿用既有自动顺序，
 * 避免升级后悄悄改变已经在运行的配置。环境变量优先于 config.json。
 */

export const BROWSER_MODES = ['system-chrome', 'chromium', 'system-firefox', 'firefox'];

export const BROWSER_MODE_HELP = 'system-chrome（系统 Chrome，无则回退固定 Chromium）/ chromium（固定 Chromium）/ system-firefox（仅 Linux x64：系统 Firefox，无则回退固定版本 Firefox）/ firefox（仅 Linux x64：固定版本 Firefox）';

export function normalizeBrowserMode(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  return BROWSER_MODES.includes(normalized) ? normalized : null;
}

export function isValidBrowserMode(value) {
  return normalizeBrowserMode(value) !== null;
}
