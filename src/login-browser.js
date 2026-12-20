/**
 * 内置登录窗口（v0.17）：用户在我们的临时浏览器里手动登录，再把 cookie 复制进持久 profile。
 *
 * 为什么不复用日常 Chrome：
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
 * Chromium 路径只读 cookie；Firefox 路径克隆并替换目标 profile。两条路径都不读取密码。
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';

import { FIXTURES_DIR, TEMP_PROFILES_DIR } from './paths.js';
import { Session } from './session.js';
import { resolveBrowser } from './engine.js';
import { IpsenavError, Codes } from './errors.js';
import { MAX_COOKIES, normalizeCookie } from './login-state.js';
import { firefoxProfileDir } from './firefox/driver.js';
import { LOCK_FILE, acquireProfileLock, releaseProfileLock } from './profile.js';

/** 登录窗口的起始提示页（file://，不产生 cookie）。 */
export const LOGIN_START_PAGE = pathToFileURL(path.join(FIXTURES_DIR, 'login-start.html')).href;

/** 默认窗口尺寸：比常规会话大一点，够看到完整登录表单与地址栏。 */
export const LOGIN_WINDOW = { width: 1100, height: 780 };

/**
 * 打开登录窗口。返回的 Session 关闭时临时 profile 会被整目录删除。
 *
 * `visible` 是给人看的真实窗口（正常用法）；`headless` 只给自动化测试，用来验证取 cookie 的链路，
 * 不承担任何界面。
 *
 * @param {{chromePath?: string, width?: number, height?: number, startUrl?: string, mode?: 'visible'|'headless'}} [options]
 */
export async function openLoginBrowser({ chromePath, width, height, startUrl, mode = 'visible', profile } = {}) {
  if (mode !== 'visible' && mode !== 'headless') {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `登录窗口只支持 visible / headless（测试用），收到 ${mode}`);
  }
  // Firefox 的私密浏览分区不会由 BiDi storage.getCookies 返回；一次性 profile 在关窗时
  // 整目录删除，已经满足"不留历史、不碰日常浏览器"，因此仅 Chromium 使用 OTR 上下文。
  const resolved = chromePath ? null : await resolveBrowser();
  if (resolved?.engine === 'firefox' && profile) {
    return openFirefoxProfileLogin({ profile, width, height, startUrl, mode });
  }
  const session = await Session.open({
    mode,
    width: width ?? LOGIN_WINDOW.width,
    height: height ?? LOGIN_WINDOW.height,
    chromePath,
    // 无痕：cookie/缓存/历史只在内存里，关窗即灭；不落磁盘，不碰用户日常 Chrome。
    incognito: resolved?.engine !== 'firefox',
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
 * Firefox 登录窗口的目标 profile 模式：先把目标 Firefox profile 克隆到临时目录，
 * 让用户在克隆里登录；commit 时关窗并用克隆替换目标，cancel 时丢弃克隆。
 *
 * 为什么不用 BiDi 逐条复制 cookie：Firefox 162 的 storage.getCookies 不返回
 * CHIPS Partitioned 位，分区 cookie 与普通 cookie 字段完全相同；逐条重写会把分区
 * cookie 降级成非分区 cookie。克隆整个 profile 保留 cookies.sqlite 原样，包括分区
 * 属性、localStorage 与 IndexedDB，也不会把临时登录态提前写进目标。
 */
async function openFirefoxProfileLogin({ profile, width, height, startUrl, mode }) {
  const targetDir = firefoxProfileDir(profile);
  await mkdir(TEMP_PROFILES_DIR, { recursive: true });
  const tempDir = await mkdtemp(path.join(TEMP_PROFILES_DIR, 'ff-login-'));
  let lock = null;
  try {
    if (existsSync(targetDir)) {
      for (const entry of await readdir(targetDir)) {
        if (entry === LOCK_FILE) continue;
        await cp(path.join(targetDir, entry), path.join(tempDir, entry), { recursive: true });
      }
    }
    lock = await acquireProfileLock(targetDir, { name: `firefox-login:${profile}` });
    const session = await Session.open({
      mode,
      width: width ?? LOGIN_WINDOW.width,
      height: height ?? LOGIN_WINDOW.height,
      recover: false,
      incognito: false,
      reuseProfileDir: tempDir,
      keepProfile: true,
    });
    session.firefoxLogin = { profile, targetDir, tempDir, lock };
    try {
      await session.navigate(startUrl ?? LOGIN_START_PAGE);
    } catch {
      // 起始提示页打不开不影响登录：地址栏仍然可用。
    }
    return session;
  } catch (error) {
    if (lock) await lock.release().catch(() => {});
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/**
 * 提交 Firefox profile 克隆：关窗落盘后把克隆目录换到目标位置。
 * 返回非空对象表示走的是 profile 克隆路径；普通临时窗口返回 null。
 */
export async function commitFirefoxLoginProfile(session) {
  const meta = session?.firefoxLogin;
  if (!meta) return null;
  const captured = await captureLoginCookies(session);
  const persistent = captured.cookies.filter((cookie) => typeof cookie.expires === 'number' && cookie.expires > 0);
  const sessionCookies = captured.cookies.filter((cookie) => !(typeof cookie.expires === 'number' && cookie.expires > 0));
  // 非 Secure 的 session cookie 不可能是 CHIPS 分区 Cookie（分区要求 Secure），
  // 可在同一 Firefox 会话内改成 30 天后过期写进克隆库。Secure 的 session cookie
  // 无法从 BiDi 判断是否分区，宁可跳过也不降级成普通 Cookie。
  const convertible = sessionCookies.filter((cookie) => cookie.secure !== true);
  const skippedSecureSession = sessionCookies.length - convertible.length;
  if (persistent.length + convertible.length === 0) {
    throw new IpsenavError(
      Codes.UNSUPPORTED,
      '登录只留下了 Secure 状态的会话 Cookie；Firefox BiDi 无法区分它是否带分区属性，不能安全持久化。窗口保持打开；请改用 Chromium 后端或手动在持久 Firefox profile 中登录',
      { windowStillOpen: true, skippedSecureSession },
    );
  }
  let sessionConverted = 0;
  const expires = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
  for (const cookie of convertible) {
    try {
      await session.bidi.send('storage.setCookie', {
        cookie: {
          name: cookie.name,
          value: { type: 'string', value: cookie.value },
          domain: cookie.domain,
          path: cookie.path,
          httpOnly: cookie.httpOnly === true,
          secure: cookie.secure === true,
          expiry: expires,
          ...(cookie.sameSite && ['none', 'lax', 'strict'].includes(cookie.sameSite.toLowerCase())
            ? { sameSite: cookie.sameSite.toLowerCase() }
            : {}),
        },
      });
      sessionConverted += 1;
    } catch {
      // 写入失败不抛；最终以实际保留数量报告，不虚报已验证。
    }
  }
  await session.close();
  const parent = path.dirname(meta.targetDir);
  await mkdir(parent, { recursive: true });
  const backup = `${meta.targetDir}.login-backup-${Date.now().toString(36)}`;
  await lockRelease(meta);
  let movedOld = false;
  try {
    if (existsSync(meta.targetDir)) {
      await rename(meta.targetDir, backup);
      movedOld = true;
    }
    await rename(meta.tempDir, meta.targetDir);
    if (movedOld) await rm(backup, { recursive: true, force: true }).catch(() => {});
    session.firefoxLogin = null;
    return {
      profile: meta.profile,
      method: 'firefox-profile-clone',
      copiedProfile: true,
      copiedCookies: persistent.length + sessionConverted,
      sessionConverted,
      skippedSecureSession,
    };
  } catch (error) {
    if (movedOld && !existsSync(meta.targetDir)) {
      await rename(backup, meta.targetDir).catch(() => {});
    }
    throw new IpsenavError(Codes.CONTAINER_ERROR, `写入 Firefox 登录 profile 失败：${error.message}`);
  }
}

/** 丢弃 Firefox 登录克隆并释放目标 profile 锁；可重复调用。 */
export async function cancelFirefoxLoginProfile(session) {
  const meta = session?.firefoxLogin;
  if (!meta) {
    await session?.close().catch(() => {});
    return false;
  }
  await session.close().catch(() => {});
  await lockRelease(meta);
  await rm(meta.tempDir, { recursive: true, force: true }).catch(() => {});
  session.firefoxLogin = null;
  return true;
}

async function lockRelease(meta) {
  if (!meta.lock) return;
  await meta.lock.release().catch(() => releaseProfileLock(meta.targetDir).catch(() => {}));
  meta.lock = null;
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
  if (session.engine === 'firefox') return captureFirefoxLoginCookies(session);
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

/**
 * Firefox 登录窗口：经 BiDi storage.getCookies 读取临时 profile 的 cookie。
 * 分区 cookie 在写回阶段会被跳过，这里如实标出数量，绝不降级成非分区 cookie。
 */
export async function captureFirefoxLoginCookies(session) {
  let raw;
  try {
    ({ cookies: raw } = await session.bidi.send('storage.getCookies', {}));
  } catch (error) {
    throw new IpsenavError(
      Codes.SESSION_LOST,
      `读取 Firefox 登录窗口的 cookie 失败（窗口可能已被关闭）：${error.message}`,
    );
  }
  const byKey = new Map();
  let dropped = 0;
  let duplicates = 0;
  let partitioned = 0;
  for (const item of raw ?? []) {
    if (item.partitionKey && Object.keys(item.partitionKey).length > 0) {
      partitioned += 1;
      continue;
    }
    // BiDi 的 value 是 network.BytesValue；normalizeCookie 接收的是普通字符串。
    const rawValue = typeof item.value === 'string'
      ? item.value
      : item.value?.type === 'string'
        ? item.value.value
        : '';
    const cookie = normalizeCookie({ ...item, value: rawValue });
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
  return {
    cookies,
    total: raw?.length ?? 0,
    dropped,
    duplicates,
    partitioned,
    truncated: all.length - cookies.length,
    domains: domains.size,
    topDomains: [...domains.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([domain, count]) => ({ domain, count })),
  };
}
