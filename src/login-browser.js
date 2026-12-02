/**
 * 内置登录窗口（v0.17）：用户在我们的临时浏览器里手动登录，再把 cookie 复制进持久 profile。
 *
 * 为什么不复用日常 Chrome（见 docs/04-decisions.md D27）：
 * - Chrome 136+ 在默认 user-data-dir 上忽略调试开关，attach 不进去；
 * - Chrome 127+ 的 cookie 是 v20（App-Bound Encryption），复制 profile 后连 Chrome
 *   自己都解不开（本机 503 条 → 0 条可读）。
 *
 * 所以"成为那个浏览器"是唯一路径。窗口由我们自己启动，CDP 就能直接读到它的 cookie；
 * 用户只需要在里面正常登录一次。与扩展导出（D27）的区别是：不用装扩展、不用倒文件，
 * 代价是窗口必须可见（只在这一步占用用户桌面）。
 *
 * "无痕"的落地（两层）：页面跑在 CDP 的 OTR browser context 里（`--incognito` 标志管不到
 * 我们新建的 target，它总落在默认上下文，见 D30），cookie / 缓存 / 历史只在内存，关闭窗口时
 * 上下文被显式销毁；profile 仍是 `profiles/temp/run-*` 一次性目录，关闭时整目录删除
 * （崩溃残留由 `sweepStaleProfiles` 10 分钟后清）。不写用户日常 Chrome、不留历史、不留密码。
 * 本模块只读 cookie；密码框里输入的内容从未经过我们。
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { FIXTURES_DIR } from './paths.js';
import { Session } from './session.js';
import { IpsenavError, Codes } from './errors.js';
import { MAX_COOKIES, normalizeCookie } from './login-state.js';

/** 登录窗口的起始提示页（file://，不产生 cookie）。 */
export const LOGIN_START_PAGE = pathToFileURL(path.join(FIXTURES_DIR, 'login-start.html')).href;

/** 默认窗口尺寸：比常规会话大一点，够看到完整登录表单与地址栏。 */
export const LOGIN_WINDOW = { width: 1100, height: 780 };

/**
 * 打开登录窗口。返回的 Session 关闭时临时 profile 会被整目录删除。
 *
 * `visible` 是给人看的真实窗口；`isolated` 让窗口落在不可见的隔离桌面上（DSH 内嵌视图用它，
 * 页面帧经 `login-viewer.js` 送进 DSH，见 D31）；`headless` 只给自动化测试。
 *
 * @param {{chromePath?: string, width?: number, height?: number, startUrl?: string, mode?: 'visible'|'isolated'|'headless'}} [options]
 */
export async function openLoginBrowser({ chromePath, width, height, startUrl, mode = 'visible' } = {}) {
  if (mode !== 'visible' && mode !== 'isolated' && mode !== 'headless') {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `登录窗口只支持 visible / isolated / headless（测试用），收到 ${mode}`);
  }
  const session = await Session.open({
    mode,
    width: width ?? LOGIN_WINDOW.width,
    height: height ?? LOGIN_WINDOW.height,
    chromePath,
    // 无痕：cookie/缓存/历史只在内存里，关窗即灭；不落磁盘，不碰用户日常 Chrome。
    incognito: true,
    // 登录窗口不是任务会话：崩了/被关了就重开，不要在同一个临时目录上做恢复。
    recover: false,
  });
  try {
    await session.navigate(startUrl ?? LOGIN_START_PAGE);
  } catch {
    // 起始提示页打不开不影响登录：地址栏仍然可用，用户可以直接输入网址。
  }
  return session;
}

/**
 * 读取登录窗口里的全部 cookie，归一化成可写进 profile 的 `CookieParam`。
 *
 * 只返回统计与 cookie 本身，不打印、不落盘；窗口已关闭时明确报 `SESSION_LOST`。
 * 上限 `MAX_COOKIES` 与扩展导入一致，超出部分截断并如实报告。
 *
 * @param {Session} session
 */
export async function captureLoginCookies(session) {
  let raw;
  try {
    // 无痕窗口的 cookie 在 OTR 上下文里；不带 contextId 读到的是默认上下文（会是空的）。
    const params = session.browserContextId ? { browserContextId: session.browserContextId } : {};
    ({ cookies: raw } = await session.cdp.send('Storage.getCookies', params));
  } catch (error) {
    throw new IpsenavError(
      Codes.SESSION_LOST,
      `读取登录窗口的 cookie 失败（窗口可能已被关闭）：${error.message}`,
    );
  }

  const byKey = new Map();
  let dropped = 0;
  let duplicates = 0;
  for (const item of raw) {
    const cookie = normalizeCookie(item);
    if (!cookie) {
      dropped += 1;
      continue;
    }
    const key = `${cookie.domain}|${cookie.path}|${cookie.name}`;
    if (byKey.has(key)) {
      duplicates += 1;
      continue;
    }
    byKey.set(key, cookie);
  }

  const all = [...byKey.values()];
  const cookies = all.slice(0, MAX_COOKIES);
  const domains = new Map();
  for (const cookie of cookies) {
    const domain = cookie.domain.replace(/^\./, '');
    domains.set(domain, (domains.get(domain) ?? 0) + 1);
  }

  const topDomains = [...domains.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([domain, count]) => ({ domain, count }));

  return {
    cookies,
    /** 浏览器里实际返回的条数（去重/丢弃前）。 */
    total: raw.length,
    dropped,
    duplicates,
    truncated: all.length - cookies.length,
    domains: domains.size,
    topDomains,
  };
}
