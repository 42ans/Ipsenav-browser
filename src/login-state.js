/**
 * 登录态导入：把浏览器自己导出的 cookie 写进我们的持久 profile。
 *
 * 为什么必须绕这一圈（2026-11-26 本机实测）：
 * - Chrome 136+ 对默认 user-data-dir 禁用 `--remote-debugging-port` / `-pipe`，
 *   所以 attach 不到用户日常那个已登录的 Chrome；
 * - Chrome 127+ 的 cookie 是 v20（App-Bound Encryption），复制 profile 后
 *   **同一个 chrome.exe、同一个 Windows 账户**也解不开：源库 503 条 v20 cookie，
 *   复制到新目录启动后 `Storage.getCookies` 返回 0 条，库文件一个字节都没被改；
 *   换成 junction/不同二进制结果一样。
 *
 * 唯一还能拿到明文的是"页面所在的浏览器自己"：扩展的 `chrome.cookies` API（D27），
 * 或由我们启动的浏览器直接读 CDP `Storage.getCookies`（D28，`login-browser.js`）。
 * 因此这里负责接收两种来源的 cookie，校验、归一化，再用 CDP `Storage.setCookies`
 * 写进 profile——AI 全程不需要密码，也不需要接管用户的窗口。
 *
 * 隐私边界：cookie 就是登录凭证。本模块不打印值、不落盘临时副本；CLI 导入成功后
 * 默认删除源文件。导出文件本身就是明文，用户必须自己保管/删除。
 */

import { IpsenavError, Codes } from './errors.js';
import { Session } from './session.js';

export const LOGIN_EXPORT_FORMAT = 'ipsenav-login-export';
export const LOGIN_EXPORT_VERSION = 1;

/** 上限：cookie 数量与导出字节数。8000 条已经覆盖重度浏览器用户。 */
export const MAX_COOKIES = 8000;
export const MAX_EXPORT_BYTES = 8 * 1024 * 1024;

/** 每次 `Storage.setCookies` 的批量；批失败时退化为逐条，避免一颗坏 cookie 拖垮全部。 */
const BATCH_SIZE = 200;

/**
 * 没有过期时间的 session cookie，导入时改成 30 天后过期。
 *
 * 为什么必须改：Chrome 在浏览器正常退出时会丢掉 session cookie。登录态是写进
 * 持久 profile、关掉浏览器之后再用的，原样写进去等于打开就没了——扩展导出里的
 * `session: true` 也有同样问题。30 天是"复制"的实用寿命，不是安全承诺；
 * 到期后重新登一次即可。
 */
const SESSION_COOKIE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 给没有过期时间的 cookie 一个可跨浏览器重启的过期时间。 */
function persistSessionCookie(cookie, now = Date.now()) {
  if (typeof cookie.expires === 'number' && cookie.expires > 0) return { cookie, converted: false };
  return {
    cookie: { ...cookie, expires: Math.floor((now + SESSION_COOKIE_TTL_MS) / 1000) },
    converted: true,
  };
}

const SAME_SITE = new Map([
  ['no_restriction', 'None'],
  ['none', 'None'],
  ['lax', 'Lax'],
  ['strict', 'Strict'],
]);

const DOMAIN_PATTERN = /^\.?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?))*$/;
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const COOKIE_NAME_PATTERN = /^[^\s;=,]+$/;

function reject(message, extra = {}) {
  throw new IpsenavError(Codes.INVALID_ARGUMENT, message, extra);
}

/**
 * 把扩展给的一条 cookie 归一化成 CDP `CookieParam`。
 * 不合法（名字/域/路径/值有问题、已过期）返回 null，由调用方计入 dropped。
 * @param {unknown} raw
 * @returns {object|null}
 */
export function normalizeCookie(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const name = typeof raw.name === 'string' ? raw.name : '';
  const value = typeof raw.value === 'string' ? raw.value : '';
  if (!name || name.length > 256 || !COOKIE_NAME_PATTERN.test(name)) return null;
  // 控制字符会破坏 HTTP 头；制表符/换行尤其危险。
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;

  let domain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
  if (!domain) return null;
  // host-only cookie 不带前导点；带点的保持原样（CDP 用前导点表示域 cookie）。
  if (raw.hostOnly === true && domain.startsWith('.')) domain = domain.slice(1);
  const bare = domain.startsWith('.') ? domain.slice(1) : domain;
  if (bare.length > 253) return null;
  if (!DOMAIN_PATTERN.test(domain) && !IPV4_PATTERN.test(bare)) return null;

  let cookiePath = typeof raw.path === 'string' && raw.path ? raw.path : '/';
  if (!cookiePath.startsWith('/')) cookiePath = `/${cookiePath}`;

  let expires = -1;
  if (raw.session === true) {
    expires = -1;
  } else {
    // Firefox BiDi storage.getCookies 使用 expiry（秒）；Chromium/扩展使用后两个字段。
    const rawExpires = raw.expirationDate ?? raw.expires ?? raw.expiry;
    if (typeof rawExpires === 'number' && Number.isFinite(rawExpires) && rawExpires > 0) {
      expires = Math.floor(rawExpires);
    }
  }
  // 已过期的 cookie 写不进去，还会让整批失败；直接丢弃。
  if (expires > 0 && expires * 1000 < Date.now() - 60_000) return null;

  const cookie = {
    name,
    value,
    domain,
    path: cookiePath,
    secure: raw.secure === true,
    httpOnly: raw.httpOnly === true,
  };
  if (expires > 0) cookie.expires = expires;

  const sameSite = typeof raw.sameSite === 'string' ? raw.sameSite.toLowerCase() : '';
  const mapped = SAME_SITE.get(sameSite);
  if (mapped) cookie.sameSite = mapped;

  // CHIPS（分区 cookie）：扩展给对象，CDP 也要对象。
  const partition = raw.partitionKey;
  if (partition && typeof partition === 'object' && typeof partition.topLevelSite === 'string' && partition.topLevelSite) {
    cookie.partitionKey = {
      topLevelSite: partition.topLevelSite,
      hasCrossSiteAncestor: partition.hasCrossSiteAncestor === true,
    };
  }

  return cookie;
}

function cookieKey(cookie) {
  return `${cookie.domain}|${cookie.path}|${cookie.name}`;
}

/**
 * 解析扩展导出（对象包装或裸数组都接受）。
 * 返回的 cookies 已经去重、丢掉非法项；`dropped` / `duplicates` 如实计数。
 * @param {string|Buffer} text
 */
export function parseLoginExport(text) {
  const source = Buffer.isBuffer(text) ? text : Buffer.from(String(text ?? ''), 'utf8');
  if (source.length === 0) reject('导出内容为空：请先在浏览器扩展里点“导出登录态”');
  if (source.length > MAX_EXPORT_BYTES) {
    reject(`导出文件过大（${(source.length / 1024 / 1024).toFixed(1)}MB，上限 8MB）`);
  }

  let parsed;
  try {
    parsed = JSON.parse(source.toString('utf8'));
  } catch (error) {
    reject(`不是合法 JSON：${error.message}`);
  }

  let rawCookies;
  let browser = null;
  let exportedAt = null;
  if (Array.isArray(parsed)) {
    rawCookies = parsed;
  } else if (parsed && typeof parsed === 'object') {
    if (parsed.format !== undefined && parsed.format !== LOGIN_EXPORT_FORMAT) {
      reject(`不认识的导出格式: ${String(parsed.format)}（期望 ${LOGIN_EXPORT_FORMAT}）`);
    }
    if (parsed.version !== undefined && Number(parsed.version) > LOGIN_EXPORT_VERSION) {
      reject(`导出文件版本过新（${parsed.version}），请升级 ipsenav`);
    }
    browser = typeof parsed.browser === 'string' ? parsed.browser : null;
    exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null;
    rawCookies = parsed.cookies;
  }

  if (!Array.isArray(rawCookies)) reject('导出内容里没有 cookies 数组');
  if (rawCookies.length > MAX_COOKIES) {
    reject(`cookie 数量过多（${rawCookies.length}，上限 ${MAX_COOKIES}）`);
  }

  const byKey = new Map();
  let dropped = 0;
  let duplicates = 0;
  for (const raw of rawCookies) {
    const cookie = normalizeCookie(raw);
    if (!cookie) {
      dropped += 1;
      continue;
    }
    const key = cookieKey(cookie);
    if (byKey.has(key)) duplicates += 1;
    byKey.set(key, cookie);
  }

  const cookies = [...byKey.values()];
  const domains = new Set(cookies.map((cookie) => cookie.domain.replace(/^\./, ''))).size;
  return {
    format: LOGIN_EXPORT_FORMAT,
    version: LOGIN_EXPORT_VERSION,
    browser,
    exportedAt,
    cookies,
    count: cookies.length,
    dropped,
    duplicates,
    domains,
    bytes: source.length,
  };
}

/**
 * 把 cookie 写进一个持久 profile（会短暂启动一个 headless Chrome，写完即关）。
 *
 * 没有过期时间的 session cookie 会被改成 30 天后过期（`sessionConverted` 计数），
 * 否则浏览器一关就丢，导入等于白做。
 *
 * @param {{profile: string, cookies: object[], chromePath?: string, mode?: string, replace?: boolean, session?: object}} options
 * @returns {Promise<{profile: string, imported: number, accepted: number, verified: number,
 *   domains: number, batches: number, sessionConverted: number, replaced: boolean, durationMs: number}>}
 */
export async function importLoginState({ profile, cookies, chromePath, mode = 'headless', replace = false, session: existing = null }) {
  if (!profile) reject('login 需要 --profile <name>');
  if (!Array.isArray(cookies) || cookies.length === 0) reject('没有可导入的 cookie');

  const startedAt = Date.now();
  // 共享 profile 的浏览器已经开着时，直接写进运行中的实例，不再抢目录锁。
  const session = existing ?? await Session.open({ profile, mode, chromePath, recover: false });
  const owned = !existing;
  try {
    if (session.engine === 'firefox') {
      return await importFirefoxLoginState({ session, profile, cookies, replace, startedAt });
    }
    if (replace) await session.cdp.send('Storage.clearCookies').catch(() => {});

    // session cookie 必须先持久化，否则 import 一关浏览器就没了。
    const prepared = [];
    let sessionConverted = 0;
    for (const cookie of cookies) {
      const item = persistSessionCookie(cookie);
      if (item.converted) sessionConverted += 1;
      prepared.push(item.cookie);
    }

    let accepted = 0;
    let batches = 0;
    for (let offset = 0; offset < prepared.length; offset += BATCH_SIZE) {
      const batch = prepared.slice(offset, offset + BATCH_SIZE);
      batches += 1;
      try {
        await session.cdp.send('Storage.setCookies', { cookies: batch });
        accepted += batch.length;
      } catch {
        // 一条坏 cookie 会让整批失败；逐条再试，能写多少写多少。
        for (const cookie of batch) {
          try {
            await session.cdp.send('Storage.setCookies', { cookies: [cookie] });
            accepted += 1;
          } catch {
            // 单条失败：计入未接受数，不中断整次导入
          }
        }
      }
    }

    const { cookies: stored } = await session.cdp.send('Storage.getCookies');
    const wanted = new Set(prepared.map((cookie) => cookieKey(cookie)));
    let verified = 0;
    for (const cookie of stored) {
      if (wanted.has(cookieKey({ ...cookie, domain: cookie.domain.toLowerCase() }))) verified += 1;
    }

    return {
      profile,
      imported: prepared.length,
      accepted,
      verified,
      domains: new Set(prepared.map((cookie) => cookie.domain.replace(/^\./, ''))).size,
      batches,
      sessionConverted,
      replaced: Boolean(replace),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    if (owned) await session.close().catch(() => {});
  }
}

/**
 * Firefox 写回：在真正持久的 Firefox profile 里短暂打开 about:blank，用 BiDi
 * storage.setCookie 写入。分区 cookie 没有对应的 setCookie 分区语义，跳过并报告，
 * 不把它降级写成普通 cookie。
 */
async function importFirefoxLoginState({ session, profile, cookies, replace, startedAt }) {
  if (replace) await session.bidi.send('storage.deleteCookies', {}).catch(() => {});
  const prepared = [];
  const skipped = [];
  let sessionConverted = 0;
  for (const cookie of cookies) {
    if (cookie.partitionKey) {
      skipped.push({ name: cookie.name, domain: cookie.domain, reason: 'partitioned' });
      continue;
    }
    const item = persistSessionCookie(cookie);
    if (item.converted) sessionConverted += 1;
    prepared.push(item.cookie);
  }
  const supported = prepared;
  let accepted = 0;
  let batches = 0;
  for (let offset = 0; offset < supported.length; offset += BATCH_SIZE) {
    const batch = supported.slice(offset, offset + BATCH_SIZE);
    batches += 1;
    for (const cookie of batch) {
      const payload = {
        name: cookie.name,
        value: { type: 'string', value: cookie.value },
        domain: cookie.domain,
        path: cookie.path,
        httpOnly: cookie.httpOnly === true,
        secure: cookie.secure === true,
        expiry: cookie.expires,
      };
      const sameSite = cookie.sameSite?.toLowerCase();
      if (sameSite && ['none', 'lax', 'strict'].includes(sameSite)) payload.sameSite = sameSite;
      try {
        await session.bidi.send('storage.setCookie', { cookie: payload });
        accepted += 1;
      } catch {
        // 单条失败（例如 SameSite=None 但非 secure）不中断整次导入，按 accepted/verified 如实报告。
      }
    }
  }
  const { cookies: stored = [] } = await session.bidi.send('storage.getCookies', {});
  const wanted = new Set(supported.map(cookieKey));
  let verified = 0;
  for (const cookie of stored) {
    const normalized = normalizeCookie(cookie);
    if (normalized && wanted.has(cookieKey(normalized))) verified += 1;
  }
  return {
    profile,
    imported: supported.length,
    accepted,
    verified,
    domains: new Set(supported.map((cookie) => cookie.domain.replace(/^\./, ''))).size,
    batches,
    sessionConverted,
    replaced: Boolean(replace),
    skippedPartitioned: skipped.length,
    skipped,
    durationMs: Date.now() - startedAt,
  };
}
