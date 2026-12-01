/**
 * Ipsenav 登录态导出（Chrome MV3）。
 *
 * 只做一件事：调用 `chrome.cookies.getAll({})`，把浏览器自己解好的 cookie 汇总成
 * 一个 JSON，交给用户复制/下载，再由 `ipsenav login` 写进持久 profile。
 *
 * 为什么不是 ipsenav 直接去读 Chrome 的 cookie 库：Chrome 127+ 用 App-Bound
 * Encryption（v20）加密 cookie，复制 profile 后连 Chrome 自己都解不开
 * （见 docs/04-decisions.md D27 的实测）。只有运行中的浏览器自己肯交出明文。
 *
 * 这个文件同时被 Node 单测 import：顶层不碰 chrome/document，浏览器入口在最后。
 */

export const EXPORT_FORMAT = 'ipsenav-login-export';
export const EXPORT_VERSION = 1;

/** 只保留导入需要的字段；`storeId` / `hostOnly` / `session` 保留给归一化判断。 */
export function pickCookie(cookie) {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: cookie.hostOnly === true,
    path: cookie.path,
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    sameSite: cookie.sameSite ?? 'unspecified',
    session: cookie.session === true,
    ...(typeof cookie.expirationDate === 'number' ? { expirationDate: cookie.expirationDate } : {}),
    ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
  };
}

/** 汇总成导出对象；cookies 按域排序，方便人眼看。 */
export function buildExport(cookies, { now = new Date(), browser = 'chrome' } = {}) {
  const list = (Array.isArray(cookies) ? cookies : [])
    .filter((cookie) => cookie && typeof cookie.name === 'string' && typeof cookie.value === 'string')
    .map(pickCookie)
    .sort((a, b) => (a.domain === b.domain ? a.name.localeCompare(b.name) : a.domain.localeCompare(b.domain)));
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    browser,
    exportedAt: now.toISOString(),
    cookies: list,
  };
}

export function summarize(cookies) {
  const domains = new Set((cookies ?? []).map((cookie) => String(cookie?.domain ?? '').replace(/^\./, '')).filter(Boolean));
  return { cookies: (cookies ?? []).length, sites: domains.size };
}

/** 浏览器入口：只有真的在扩展页面里才执行。 */
function initUi() {
  const countEl = document.getElementById('count');
  const sitesEl = document.getElementById('sites');
  const statusEl = document.getElementById('status');
  const copyBtn = document.getElementById('copy');
  const saveBtn = document.getElementById('save');

  let cached = null;

  const collect = async () => {
    const cookies = await chrome.cookies.getAll({});
    const data = buildExport(cookies, { browser: chrome.runtime.getManifest().name });
    return { data, summary: summarize(cookies) };
  };

  const setStatus = (text, warn = false) => {
    statusEl.textContent = text;
    statusEl.className = warn ? 'warn' : 'muted';
  };

  const ready = collect().then(({ data, summary }) => {
    cached = data;
    countEl.textContent = String(summary.cookies);
    sitesEl.textContent = String(summary.sites);
    copyBtn.disabled = false;
    saveBtn.disabled = false;
    return { data, summary };
  }).catch((error) => {
    countEl.textContent = '读取失败';
    setStatus(`无法读取 cookie：${error.message}`, true);
    throw error;
  });

  window.__ipsenavCollect = () => ready.then(({ data }) => data);

  copyBtn.addEventListener('click', async () => {
    try {
      const { data } = await ready;
      await navigator.clipboard.writeText(JSON.stringify(data));
      setStatus(`已复制 ${data.cookies.length} 条 cookie；导入后请清空剪贴板。`);
    } catch (error) {
      setStatus(`复制失败：${error.message}`, true);
    }
  });

  saveBtn.addEventListener('click', async () => {
    try {
      const { data } = await ready;
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      await chrome.downloads.download({ url, filename: `ipsenav-login-${stamp}.json`, saveAs: true });
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus('已保存；用 ipsenav login --file <路径> 导入，导入成功后源文件会被删除。');
    } catch (error) {
      setStatus(`保存失败：${error.message}`, true);
    }
  });
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined' && chrome?.cookies) {
  initUi();
}
