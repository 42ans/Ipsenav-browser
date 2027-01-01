/**
 * stdio JSON-RPC 服务：宿主（任意语言）通过管道驱动 Ipsenav。
 * 一行一条消息（NDJSON），与 SDK 是同一个协议。
 */

import readline from 'node:readline';
import { Session } from './session.js';
import { IpsenavError, Codes } from './errors.js';
import { PROFILES_DIR } from './paths.js';
import { listProfiles, normalizeProfileName, removeProfile } from './profile.js';
import { listSecrets, removeSecret, setSecret } from './vault.js';
import { importLoginState, parseLoginExport } from './login-state.js';
import { captureLoginCookies, openLoginBrowser, commitFirefoxLoginProfile, cancelFirefoxLoginProfile } from './login-browser.js';
import { imageMime, imageSize } from './image.js';
import { connectHost } from './profile-host.js';

const PROTOCOL_VERSION = 1;
const MAX_SESSIONS = 4;

/**
 * 一个 JSON-RPC 核心实例：持有若干浏览器 Session 与登录窗口。
 * stdio serve 每个进程一个实例；profile 主机每个 profile 一个实例。
 */
export function createCore({ sessions = new Map(), logins = new Map() } = {}) {
  async function closeAll() {
    for (const entry of [...logins.values()]) {
      await cancelFirefoxLoginProfile(entry.session).catch(() => {});
    }
    logins.clear();
    for (const session of [...sessions.values()]) {
      await session.close().catch(() => {});
    }
    sessions.clear();
  }

  const handlers = {
    'protocol/version': async () => ({
      protocolVersion: PROTOCOL_VERSION,
      capabilities: ['act', 'observe', 'extract', 'state', 'screenshot', 'record', 'events', 'recover', 'login'],
    }),

    /** 宿主退出前的收尾：关掉所有会话，避免留下孤儿浏览器。 */
    shutdown: async () => {
      await closeAll();
      return { closed: true };
    },

    'session.open': async (params = {}) => {
      if (sessions.size >= MAX_SESSIONS) {
        throw new IpsenavError(Codes.UNSUPPORTED, `会话数已达上限 ${MAX_SESSIONS}`);
      }
      const session = await Session.open({
        mode: params.mode,
        headless: params.headless,
        width: params.width ?? 1280,
        height: params.height ?? 800,
        chromePath: params.chromePath,
        extensions: params.extensions,
        extensionRuntime: params.extensionRuntime,
        allowUntrustedExtensions: params.allowUntrustedExtensions,
        chromeVersion: params.chromeVersion,
        profile: params.profile,
        recover: params.recover,
        touch: params.touch,
      });
      const sessionId = `sess_${sessions.size + 1}_${Date.now().toString(36)}`;
      sessions.set(sessionId, session);
      if (params.url) await session.navigate(params.url);
      return {
        sessionId,
        browser: session.browser,
        viewport: session.viewport,
        mode: session.mode,
        desktop: session.chrome.desktop ?? null,
        profile: session.chrome.profile ?? null,
        recoverable: session.recoverEnabled,
        extensionRuntime: session.extensionRuntime,
        extensions: session.extensions.map((item) => ({ path: item.dir, source: item.source, id: item.id ?? null })),
      };
    },

    'session.list': async () => ({
      sessions: [...sessions.entries()].map(([sessionId, session]) => ({
        sessionId,
        closed: session.closed,
        alive: session.health().alive,
        recoveries: session.recoveries,
      })),
    }),

    /** 崩溃恢复：只在调用方显式要求时重建（不会重放任何步骤）。 */
    'session.recover': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.recover({ url: params.url });
    },

    /** 持久 profile 的管理面：只读列举与显式删除（不提供 RPC 直接改 cookie）。 */
    'profile.list': async () => ({ dir: PROFILES_DIR, profiles: await listProfiles() }),

    'profile.remove': async (params = {}) => removeProfile(params.name),

    /**
     * 登录态导入：接受扩展导出的 JSON 文本或已归一化的 cookie 数组。
     * 只返回统计，不回任何 cookie 值。
     */
    'profile.importCookies': async (params = {}) => {
      const parsed = params.text !== undefined
        ? parseLoginExport(params.text)
        : parseLoginExport(JSON.stringify({ format: 'ipsenav-login-export', cookies: params.cookies ?? [] }));
      const result = await importLoginState({
        profile: params.profile,
        cookies: parsed.cookies,
        chromePath: params.chromePath,
        mode: params.mode ?? 'headless',
        replace: params.replace === true,
      });
      return { ...result, dropped: parsed.dropped, duplicates: parsed.duplicates };
    },

    /**
     * 内置登录窗口（v0.17）：begin 打开窗口 → 用户在里面登录 → commit 复制 cookie 到 profile。
     *
     * `mode` 只给自动化测试用（headless），宿主不要传；默认 visible。
     * commit 只回统计、不回任何 cookie 值；密码输入从未经过这里。
     */
    'login.begin': async (params = {}) => {
      if (logins.size >= 2) {
        throw new IpsenavError(Codes.UNSUPPORTED, '登录窗口最多同时 2 个，先 commit / cancel 一个');
      }
      const profile = normalizeProfileName(params.profile);
      const session = await openLoginBrowser({
        chromePath: params.chromePath,
        width: params.width,
        height: params.height,
        startUrl: params.url,
        mode: params.mode,
        profile,
      });
      const loginId = `login_${(logins.size + 1).toString(36)}_${Date.now().toString(36)}`;
      const startedAt = new Date().toISOString();
      logins.set(loginId, { session, profile, startedAt });
      return {
        loginId,
        profile,
        startedAt,
        mode: session.mode,
        incognito: session.incognito,
        browser: session.browser,
        desktop: session.chrome.desktop ?? null,
      };
    },

    'login.commit': async (params = {}) => {
      const entry = logins.get(params.loginId);
      if (!entry) throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知登录会话: ${params.loginId}`);

      let captured;
      try {
        captured = await captureLoginCookies(entry.session);
      } catch (error) {
        // 窗口没了：清掉这条登录记录，避免后面重试一个死会话。
        await cancelFirefoxLoginProfile(entry.session).catch(() => {});
        logins.delete(params.loginId);
        throw error;
      }
      if (captured.cookies.length === 0) {
        throw new IpsenavError(
          Codes.INVALID_ARGUMENT,
          '没有捕获到 cookie：先在登录窗口里完成登录，再调用 login.commit（窗口仍然开着）',
        );
      }

      if (entry.session.firefoxLogin) {
        // Firefox：cookie 不逐条重写（会丢失 CHIPS 分区位）；把克隆 profile 原样换回目标。
        try {
          const result = await commitFirefoxLoginProfile(entry.session);
          logins.delete(params.loginId);
          return {
            ...result,
            imported: result.copiedCookies,
            accepted: result.copiedCookies,
            verified: result.copiedCookies,
            domains: captured.domains,
            batches: 0,
            sessionConverted: result.sessionConverted,
            replaced: false,
            dropped: captured.dropped,
            duplicates: captured.duplicates,
            truncated: captured.truncated,
            topDomains: captured.topDomains,
          };
        } catch (error) {
          if (error?.extra?.windowStillOpen) throw error;
          await cancelFirefoxLoginProfile(entry.session).catch(() => {});
          logins.delete(params.loginId);
          throw error;
        }
      }

      // 共享 profile 的浏览器还开着时，直接把 cookie 写进正在运行的实例，
      // 不要再启动第二个浏览器抢同一个目录。
      const running = [...sessions.values()].find(
        (session) => !session.closed && session.chrome?.profile?.name === entry.profile,
      );
      if (running?.engine === 'firefox') {
        throw new IpsenavError(
          Codes.UNSUPPORTED,
          `Firefox profile "${entry.profile}" 的浏览器仍在运行；先关闭该 profile 浏览器，再 commit 登录`,
        );
      }
      const result = await importLoginState({
        profile: entry.profile,
        cookies: captured.cookies,
        chromePath: params.chromePath,
        mode: 'headless',
        replace: params.replace === true,
        ...(running ? { session: running } : {}),
      });

      await cancelFirefoxLoginProfile(entry.session).catch(() => {});
      logins.delete(params.loginId);
      return {
        ...result,
        dropped: captured.dropped,
        duplicates: captured.duplicates,
        truncated: captured.truncated,
        topDomains: captured.topDomains,
      };
    },

    'login.cancel': async (params = {}) => {
      const entry = logins.get(params.loginId);
      if (!entry) return { cancelled: false };
      await cancelFirefoxLoginProfile(entry.session).catch(() => {});
      logins.delete(params.loginId);
      return { cancelled: true };
    },

    /** 凭据库：只回名字与时间；明文只从 fill(secret) 的执行路径走。 */
    'vault.list': async () => ({ secrets: await listSecrets() }),
    'vault.set': async (params = {}) => setSecret(params.name, params.value),
    'vault.remove': async (params = {}) => removeSecret(params.name),

    'session.close': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      await session.close();
      sessions.delete(params.sessionId);
      return { closed: true };
    },

    act: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.act(params.steps, {
        stopOnError: params.stopOnError ?? true,
        seed: params.seed ?? 1,
        checkpoint: params.checkpoint ?? 'step',
      });
    },

    observe: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      const result = await session.observe({
        level: params.level,
        task: params.task,
        mode: params.mode,
        llm: params.llm,
        maxChars: params.maxChars,
        focus: params.focus,
        limit: params.limit,
        offset: params.offset,
        depth: params.depth,
        fresh: params.fresh,
        ocr: params.ocr,
        lang: params.lang,
        base: params.base,
        occlusion: params.occlusion ?? false,
        region: params.region,
        scale: params.scale,
        quality: params.quality,
        width: params.width,
        events: params.events,
      });
      if (params.saveTo && result?.image?.base64) {
        const { writeFile, mkdir } = await import('node:fs/promises');
        const { dirname } = await import('node:path');
        await mkdir(dirname(params.saveTo), { recursive: true });
        await writeFile(params.saveTo, Buffer.from(result.image.base64, 'base64'));
        result.image.path = params.saveTo;
        delete result.image.base64;
      }
      return result;
    },

    extract: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.extract(params);
    },

    events: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.events({ topics: params.topics, since: params.since, limit: params.limit });
    },

    'events.subscribe': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return { topics: await session.subscribe(params.topics ?? ['network']) };
    },

    state: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.state();
    },

    /** 开发者工具面：控制台 / 浏览器日志 / 网络失败；clear 让下一段操作从干净计数开始。 */
    devtools: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.devtools({
        action: params.action ?? 'summary',
        source: params.source,
        level: params.level,
        limit: params.limit,
      });
    },

    eval: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      await session.ensureAlive();
      const value = await session.eval(params.expression, {
        awaitPromise: params.awaitPromise ?? false,
        world: params.world ?? 'main',
        frameId: params.frameId,
        timeoutMs: params.timeoutMs,
      });
      return { value };
    },

    'script.add': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.addInitScript(params.source, { worldName: params.worldName, runImmediately: params.runImmediately });
    },

    'script.remove': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.removeInitScript(params.identifier);
    },

    'script.list': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return { scripts: session.listInitScripts() };
    },

    'extensions.list': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return { extensions: await session.listExtensions() };
    },

    'extensions.install': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.installExtension(params.spec);
    },

    'extensions.remove': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.uninstallExtension(params.id);
    },

    screenshot: async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      await session.ensureAlive();
      const captured = await session.capture({
        format: params.format ?? 'png',
        quality: params.quality,
        fullPage: params.fullPage ?? false,
        clip: params.clip,
        selector: params.selector,
        scale: params.scale,
      });
      const format = params.format ?? 'png';
      const size = imageSize(captured.buffer);
      const page = await session.eval('({ url: location.href, title: document.title })').catch(() => null);
      const result = {
        format,
        mimeType: imageMime(format),
        bytes: captured.buffer.length,
        width: size?.width ?? null,
        height: size?.height ?? null,
        page,
        base64: captured.buffer.toString('base64'),
      };
      if (captured.clip) result.clip = captured.clip;
      if (captured.clamped) {
        result.clamped = true;
        result.contentSize = captured.contentSize;
      }
      if (params.saveTo) {
        const { writeFile, mkdir } = await import('node:fs/promises');
        const { dirname } = await import('node:path');
        await mkdir(dirname(params.saveTo), { recursive: true });
        await writeFile(params.saveTo, captured.buffer);
        result.path = params.saveTo;
        delete result.base64;
      }
      return result;
    },

    /**
     * 录屏（v0.19）：start 之后浏览器里开一个离屏窗口做 WebCodecs 编码，
     * 画面来自 CDP screencast；stop 时把分块封成 .webm 写到 path。
     */
    'record.start': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.recordStart({
        fps: params.fps,
        quality: params.quality,
        bitrate: params.bitrate,
        maxMs: params.maxMs,
      });
    },

    'record.status': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      return session.recordStatus();
    },

    'record.stop': async (params = {}) => {
      const session = requireSession(sessions, params.sessionId);
      if (!params.path) {
        throw new IpsenavError(Codes.INVALID_ARGUMENT, 'record.stop 需要 path：录屏结果就是一个文件');
      }
      const result = await session.recordStop();
      const { writeFile, mkdir } = await import('node:fs/promises');
      const { dirname } = await import('node:path');
      await mkdir(dirname(params.path), { recursive: true });
      await writeFile(params.path, result.buffer);
      const { buffer, ...meta } = result;
      return { ...meta, path: params.path };
    },
  };

  async function handle(method, params = {}) {
    const handler = handlers[method];
    if (!handler) throw new IpsenavError(Codes.UNSUPPORTED, `未知方法: ${method}`);
    return handler(params);
  }

  return { handle, sessions, logins, closeAll };
}

function requireSession(sessions, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知会话: ${sessionId}`);
  return session;
}

const HOST_SESSION_METHODS = new Set([
  'act', 'observe', 'extract', 'events', 'events.subscribe', 'state', 'devtools', 'eval',
  'session.recover', 'script.add', 'script.remove', 'script.list',
  'extensions.list', 'extensions.install', 'extensions.remove',
  'screenshot', 'record.start', 'record.status', 'record.stop',
]);

const HOST_GLOBAL_METHODS = new Set([
  'login.begin', 'login.commit', 'login.cancel',
  'profile.list', 'profile.remove', 'profile.status', 'profile.reopen', 'host.info',
]);

/**
 * stdio JSON-RPC 服务：宿主通过管道驱动 Ipsenav。
 *
 * 命名 profile 的浏览器由该 profile 的主机持有，本进程只是它的客户端；
 * 多个 serve 进程可以链接到同一个 profile，共享一个浏览器。没有 profile
 * 的一次性会话仍由本进程自己持有，行为与旧版一致。
 */
export async function serve({ input = process.stdin, output = process.stdout } = {}) {
  const core = createCore();
  /** 本 serve 里的会话 id → profile 主机上的链接 id。 */
  const hostSessions = new Map();
  let hostPromise = null;

  const getHost = () => {
    if (!hostPromise) {
      hostPromise = connectHost().catch((error) => {
        hostPromise = null;
        throw error;
      });
    }
    return hostPromise;
  };

  const send = (message) => {
    output.write(`${JSON.stringify(message)}\n`);
  };
  const respond = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, error) => {
    const code = error instanceof IpsenavError ? error.code : (error?.code && typeof error.code === 'string' ? error.code : 'INTERNAL');
    send({
      jsonrpc: '2.0',
      id,
      error: {
        code: typeof code === 'string' ? -32000 : -32603,
        message: error?.message ?? String(error),
        data: { code, ...(error?.extra ?? {}) },
      },
    });
  };

  async function handle(method, params = {}) {
    if (method === 'session.open') {
      if (params.profile) {
        let lastError = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const host = await getHost();
            const result = await host.call('profile.attach', { ...params });
            hostSessions.set(result.sessionId, {
              attachmentId: result.sessionId,
              profile: normalizeProfileName(params.profile),
              clientId: params.clientId ?? null,
            });
            return result;
          } catch (error) {
            lastError = error;
            if (error?.code === 'HOST_DISCONNECTED' || error?.code === 'HOST_UNAVAILABLE') {
              hostPromise = null;
              await new Promise((resolve) => setTimeout(resolve, 100));
              continue;
            }
            throw error;
          }
        }
        throw lastError;
      }
      return core.handle(method, params);
    }

    if (method === 'session.close') {
      const entry = hostSessions.get(params.sessionId);
      if (entry) {
        hostSessions.delete(params.sessionId);
        const host = await getHost();
        try {
          return await host.call('session.close', { sessionId: entry.attachmentId });
        } catch (error) {
          if (error?.code === 'HOST_DISCONNECTED') hostPromise = null;
          throw error;
        }
      }
      return core.handle(method, params);
    }

    if (method === 'shutdown') {
      await detachHostSessions();
      return core.handle('shutdown', params);
    }

    if (method === 'session.list') {
      const local = await core.handle(method, params);
      return {
        sessions: [
          ...(local.sessions ?? []),
          ...[...hostSessions.values()].map((entry) => ({
            sessionId: entry.attachmentId,
            profile: entry.profile,
            closed: false,
            alive: true,
            clientId: entry.clientId,
          })),
        ],
      };
    }

    if (HOST_SESSION_METHODS.has(method) && hostSessions.has(params.sessionId)) {
      const entry = hostSessions.get(params.sessionId);
      const host = await getHost();
      try {
        return await host.call(method, { ...params, sessionId: entry.attachmentId });
      } catch (error) {
        if (error?.code === 'HOST_DISCONNECTED') hostPromise = null;
        throw error;
      }
    }

    if (HOST_GLOBAL_METHODS.has(method)) {
      const host = await getHost();
      try {
        return await host.call(method, params);
      } catch (error) {
        if (error?.code === 'HOST_DISCONNECTED') hostPromise = null;
        throw error;
      }
    }

    return core.handle(method, params);
  }

  /** 隐式脱离：浏览器属于 profile，不会因为一个 serve 结束就被关掉。 */
  async function detachHostSessions() {
    if (hostPromise) {
      try {
        const host = await hostPromise;
        for (const entry of hostSessions.values()) {
          await host.call('profile.detach', { sessionId: entry.attachmentId }).catch(() => {});
        }
      } catch {
        // 主机可能已经不在了
      }
    }
    hostSessions.clear();
  }

  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  for await (const line of rl) {
    const text = line.trim();
    if (!text) continue;

    let message;
    try {
      message = JSON.parse(text);
    } catch {
      fail(null, new IpsenavError(Codes.INVALID_ARGUMENT, '不是合法的 JSON'));
      continue;
    }

    const { id, method, params } = message;
    try {
      const result = await handle(method, params ?? {});
      respond(id, result);
    } catch (error) {
      fail(id, error);
    }
  }

  // 输入结束：只解除本 serve 的链接，并收掉本进程自己的临时会话。
  await detachHostSessions();
  if (hostPromise) {
    try {
      const host = await hostPromise;
      host.close();
    } catch {
      // ignore
    }
  }
  await core.closeAll();
}
