/**
 * profile 主机：一个 profile 对应一个浏览器，由这个进程持有；多个 DSH/LLM
 * 会话作为客户端链接到同一个 profile，共享标签页与登录态。
 *
 * 传输是本机 IPC（Windows 命名管道 / Unix 域套接字），NDJSON JSON-RPC。
 * 每个 profile 的工具调用在主机内排队、一次只执行一个，保证调用原子；
 * 写入调用会让其他客户端的旧 ref 失效，并可通过 expectRevision 检测观察后的变化。
 */

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { createCore } from './server.js';
import { ROOT, PROFILES_DIR } from './paths.js';
import { listProfiles, normalizeProfileName, removeProfile, resolveProfileDir } from './profile.js';
import { IpsenavError, Codes } from './errors.js';

const HOST_PROTOCOL_VERSION = 1;
const DEFAULT_IDLE_MS = 5 * 60 * 1000;
const HOST_EXIT_DELAY_MS = 1200;
const MAX_CHANGES = 40;

const MUTATING_METHODS = new Set([
  'act',
  'eval',
  'session.recover',
  'script.add',
  'script.remove',
  'extensions.install',
  'extensions.remove',
  'record.start',
  'record.stop',
]);

const READ_METHODS = new Set([
  'observe',
  'extract',
  'events',
  'events.subscribe',
  'state',
  'devtools',
  'screenshot',
  'script.list',
  'extensions.list',
  'record.status',
]);

const OPEN_OPTION_KEYS = [
  'mode', 'headless', 'width', 'height', 'chromePath', 'extensions',
  'extensionRuntime', 'allowUntrustedExtensions', 'chromeVersion', 'recover', 'touch', 'url',
];

export function hostIdleMs(env = process.env) {
  const raw = env.IPSENAV_PROFILE_IDLE_MS;
  if (raw === undefined || raw === '') return DEFAULT_IDLE_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_IDLE_MS;
}

/** 同一个 profile 根对应同一个主机端点。 */
export function hostEndpoint(profileHome = PROFILES_DIR) {
  const resolved = path.resolve(profileHome);
  const canonical = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const hash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 20);
  if (process.platform === 'win32') return `\\\\.\\pipe\\ipsenav-profile-${hash}`;
  return path.join(os.tmpdir(), `ipsenav-profile-${hash}.sock`);
}

/* ------------------------------------------------------------------ *
 * 客户端：连接主机、自动唤起主机
 * ------------------------------------------------------------------ */

class HostConnection {
  constructor(socket, endpoint) {
    this.socket = socket;
    this.endpoint = endpoint;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.stderr = '';
    this.rl = readline.createInterface({ input: socket, crlfDelay: Infinity });
    this.rl.on('line', (line) => this.#onLine(line));
    socket.on('error', (error) => this.#disconnect(error));
    socket.on('close', () => this.#disconnect(Object.assign(new Error('Ipsenav profile 主机连接已关闭'), { code: 'HOST_DISCONNECTED' })));
  }

  #onLine(line) {
    const text = line.trim();
    if (!text) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (message.error) {
      const error = new IpsenavError(
        message.error.data?.code ?? 'HOST_ERROR',
        message.error.message || 'Ipsenav profile 主机调用失败',
        { ...(message.error.data ?? {}), code: message.error.data?.code ?? 'HOST_ERROR' },
      );
      entry.reject(error);
      return;
    }
    entry.resolve(message.result);
  }

  #disconnect(error) {
    if (this.closed) return;
    this.closed = true;
    this.rl.close();
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
    const failure = Object.assign(
      new Error(`Ipsenav profile 主机连接中断：${error?.message ?? error}`),
      { code: 'HOST_DISCONNECTED', cause: error },
    );
    for (const entry of this.pending.values()) entry.reject(failure);
    this.pending.clear();
  }

  call(method, params = {}) {
    if (this.closed) {
      return Promise.reject(Object.assign(new Error('Ipsenav profile 主机连接已关闭'), { code: 'HOST_DISCONNECTED' }));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close() {
    this.#disconnect(Object.assign(new Error('客户端关闭连接'), { code: 'HOST_DISCONNECTED' }));
  }
}

function connectSocket(endpoint, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(endpoint);
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('connect', onConnect);
      socket.removeListener('error', onError);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        resolve(socket);
      }
    };
    const onConnect = () => finish(null);
    const onError = (error) => finish(error);
    const timer = setTimeout(() => {
      finish(Object.assign(new Error('连接 Ipsenav profile 主机超时'), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

export async function connectHost({ spawnIfMissing = true, waitMs = 12000, endpoint = hostEndpoint() } = {}) {
  try {
    const socket = await connectSocket(endpoint, 1500);
    return new HostConnection(socket, endpoint);
  } catch (firstError) {
    if (!spawnIfMissing) throw firstError;
  }

  const env = { ...process.env, IPSENAV_PROFILE_HOST: '1' };
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'cli.js'), 'host'], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => {});
  child.unref();

  const deadline = Date.now() + waitMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const socket = await connectSocket(endpoint, 800);
      return new HostConnection(socket, endpoint);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  throw Object.assign(
    new Error(`无法连接 Ipsenav profile 主机（${endpoint}）：${lastError?.message ?? lastError}`),
    { code: 'HOST_UNAVAILABLE' },
  );
}

/* ------------------------------------------------------------------ *
 * 服务端
 * ------------------------------------------------------------------ */

function createRefState() {
  return {
    refs: new Map(),
    snapshots: new Map(),
    observationIndex: null,
    ocrCache: new Map(),
    ocrRefs: new Map(),
    snapshotSeq: 0,
  };
}

function resetRefState(state) {
  if (!state) return;
  state.refs = new Map();
  state.snapshots = new Map();
  state.observationIndex = null;
  state.ocrCache = new Map();
  state.ocrRefs = new Map();
  state.snapshotSeq = 0;
}

/** 把某个客户端的 ref/快照状态换进共享 Session；调用结束后换出保存。 */
function swapIn(session, state) {
  session.refs = state.refs;
  session.snapshots = state.snapshots;
  session.observationIndex = state.observationIndex;
  session.ocrCache = state.ocrCache;
  session.ocrRefs = state.ocrRefs;
  session.snapshotSeq = state.snapshotSeq;
}

function captureRefState(session, state) {
  if (!session) return;
  state.refs = session.refs ?? new Map();
  state.snapshots = session.snapshots ?? new Map();
  state.observationIndex = session.observationIndex ?? null;
  state.ocrCache = session.ocrCache ?? new Map();
  state.ocrRefs = session.ocrRefs ?? new Map();
  if (typeof session.snapshotSeq === 'number') state.snapshotSeq = session.snapshotSeq;
}

function pickOpenOptions(params = {}) {
  const options = {};
  for (const key of OPEN_OPTION_KEYS) {
    if (params[key] !== undefined) options[key] = params[key];
  }
  return options;
}

function describeActSteps(params) {
  if (!Array.isArray(params?.steps)) return '';
  const ops = [];
  for (const step of params.steps) {
    if (step && typeof step.op === 'string') ops.push(step.op);
  }
  return ops.join(',');
}

function summarizeCall(method, params = {}) {
  if (method === 'act') {
    const ops = describeActSteps(params);
    return `act(${ops})`;
  }
  if (method === 'extensions.install') return 'extensions.install';
  if (method === 'extensions.remove') return 'extensions.remove';
  if (method === 'script.add') return 'script.add';
  if (method === 'script.remove') return 'script.remove';
  if (method === 'record.start') return 'record.start';
  if (method === 'record.stop') return 'record.stop';
  if (method === 'eval') return 'eval';
  if (method === 'session.recover') return 'session.recover';
  if (method === 'login.begin') return 'login.begin';
  if (method === 'login.commit') return 'login.commit';
  if (method === 'login.cancel') return 'login.cancel';
  return method;
}

function withRevision(result, revision, extra = {}) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return Object.keys(extra).length > 0 ? { result, ...extra, revision } : result;
  }
  return { ...result, revision, ...(extra.beforeRevision !== undefined ? { revisionBefore: extra.beforeRevision } : {}) };
}

export function startHost({
  endpoint = hostEndpoint(),
  idleMs = hostIdleMs(),
  exitProcess = false,
  exitDelayMs = HOST_EXIT_DELAY_MS,
} = {}) {
  const profiles = new Map();
  const attachments = new Map();
  const runtimeByLogin = new Map();
  const connections = new Set();
  let attachmentSeq = 0;
  let emptyTimer = null;
  let closed = false;
  let server = null;

  function write(conn, message) {
    if (conn.closed) return;
    try {
      conn.socket.write(`${JSON.stringify(message)}\n`);
    } catch {
      // 连接已断
    }
  }

  function respond(conn, id, result) {
    write(conn, { jsonrpc: '2.0', id, result });
  }

  function fail(conn, id, error) {
    const code = error instanceof IpsenavError ? error.code : (error?.code && typeof error.code === 'string' ? error.code : 'INTERNAL');
    write(conn, {
      jsonrpc: '2.0',
      id,
      error: {
        code: typeof code === 'string' ? -32000 : -32603,
        message: error?.message ?? String(error),
        data: { code, ...(error?.extra ?? {}) },
      },
    });
  }

  function createRuntime(name) {
    const quietCore = createCore();
    return {
      name,
      dir: resolveProfileDir(name),
      core: quietCore,
      sessionId: null,
      openOptions: {},
      clients: new Map(),
      revision: 0,
      changes: [],
      queue: Promise.resolve(),
      lastTabs: [],
      lastUrl: null,
      lastTitle: null,
      lastStateAt: 0,
      idleTimer: null,
      idleAt: null,
      closing: false,
      installedExtensions: [],
      openResult: null,
    };
  }

  function enqueue(runtime, task) {
    const run = runtime.queue.then(task, task);
    runtime.queue = run.then(() => {}, () => {});
    return run;
  }

  function recordChange(runtime, att, method, params) {
    runtime.revision += 1;
    const item = {
      revision: runtime.revision,
      by: att ? { id: att.clientId, label: att.label } : { id: 'host', label: 'host' },
      method,
      summary: summarizeCall(method, params),
      at: new Date().toISOString(),
    };
    runtime.changes.push(item);
    while (runtime.changes.length > MAX_CHANGES) runtime.changes.shift();
    return item;
  }

  function invalidateOtherRefs(runtime, keepAttachmentId) {
    for (const attachmentId of runtime.clients.keys()) {
      if (attachmentId === keepAttachmentId) continue;
      const other = attachments.get(attachmentId);
      if (other) resetRefState(other.refState);
    }
  }

  function runtimeStatus(runtime) {
    const session = runtime.sessionId ? runtime.core.sessions.get(runtime.sessionId) : null;
    const open = Boolean(session && !session.closed);
    return {
      profile: runtime.name,
      browser: {
        open,
        alive: open ? session.health().alive !== false : false,
        url: runtime.lastUrl,
        title: runtime.lastTitle,
        tabs: runtime.lastTabs,
      },
      revision: runtime.revision,
      clients: [...runtime.clients.values()].map((att) => ({
        id: att.clientId,
        label: att.label,
        attachedAt: new Date(att.attachedAt).toISOString(),
        lastActivityAt: new Date(att.lastActivityAt).toISOString(),
      })),
      changes: runtime.changes.slice(-12),
      idleMs,
      idleAt: runtime.idleTimer ? runtime.idleAt ?? null : null,
      revisionNote: '同一 profile 的调用按到达顺序串行执行；写入后其他会话的 ref 失效。',
    };
  }

  function emptyRuntimeStatus(name) {
    return {
      profile: name,
      browser: { open: false, alive: false, url: null, title: null, tabs: [] },
      revision: 0,
      clients: [],
      changes: [],
      idleMs,
      idleAt: null,
    };
  }

  function noteObservation(runtime, method, result) {
    if (!result || typeof result !== 'object') return;
    if (method === 'state') {
      runtime.lastTabs = Array.isArray(result.tabs) ? result.tabs : runtime.lastTabs;
      runtime.lastUrl = result.url ?? runtime.lastUrl;
      const active = runtime.lastTabs.find((item) => item.active) ?? runtime.lastTabs[0];
      runtime.lastTitle = active?.title ?? runtime.lastTitle;
      runtime.lastStateAt = Date.now();
    }
    const checkpoint = result.checkpoint;
    if (checkpoint && typeof checkpoint === 'object') {
      if (typeof checkpoint.url === 'string') {
        runtime.lastUrl = checkpoint.url;
        runtime.lastStateAt = Date.now();
      }
      if (typeof checkpoint.title === 'string') runtime.lastTitle = checkpoint.title;
    }
    if (Array.isArray(result.steps)) {
      for (const step of result.steps) {
        const point = step?.checkpoint;
        if (!point || typeof point !== 'object') continue;
        if (typeof point.url === 'string') {
          runtime.lastUrl = point.url;
          runtime.lastStateAt = Date.now();
        }
        if (typeof point.title === 'string' && point.title) runtime.lastTitle = point.title;
      }
    }
    if (Array.isArray(result.tabs) && method !== 'state') {
      runtime.lastTabs = result.tabs;
    }
  }

  async function ensureOpen(runtime, options = {}) {
    const current = runtime.sessionId ? runtime.core.sessions.get(runtime.sessionId) : null;
    if (current && !current.closed) return current;
    const params = { ...options, profile: runtime.name };
    for (const key of ['clientId', 'clientLabel', 'client', 'expectRevision']) delete params[key];
    const result = await runtime.core.handle('session.open', params);
    runtime.sessionId = result.sessionId;
    runtime.openResult = result;
    runtime.openOptions = { ...runtime.openOptions, ...pickOpenOptions(options) };
    runtime.lastUrl = result.url ?? runtime.lastUrl;
    runtime.lastTabs = [];
    runtime.lastStateAt = 0;
    return runtime.core.sessions.get(runtime.sessionId);
  }

  async function closeRuntimeSession(runtime, { invalidate = true } = {}) {
    const sessionId = runtime.sessionId;
    runtime.sessionId = null;
    if (sessionId) {
      await runtime.core.handle('session.close', { sessionId }).catch(() => {});
    }
    if (invalidate) {
      for (const attachmentId of runtime.clients.keys()) {
        const att = attachments.get(attachmentId);
        if (att) resetRefState(att.refState);
      }
    }
    runtime.lastTabs = [];
    runtime.lastUrl = null;
    runtime.lastTitle = null;
    runtime.lastStateAt = 0;
    runtime.closing = false;
  }

  function cancelIdle(runtime) {
    if (runtime.idleTimer) {
      clearTimeout(runtime.idleTimer);
      runtime.idleTimer = null;
      runtime.idleAt = null;
    }
  }

  function scheduleIdle(runtime) {
    cancelIdle(runtime);
    if (runtime.clients.size > 0) return;
    runtime.idleAt = Date.now() + idleMs;
    runtime.idleTimer = setTimeout(() => {
      runtime.idleTimer = null;
      runtime.idleAt = null;
      if (runtime.clients.size > 0) return;
      enqueue(runtime, async () => {
        if (runtime.clients.size > 0) return;
        runtime.closing = true;
        await closeRuntimeSession(runtime);
      }).then(() => {
        if (profiles.get(runtime.name) === runtime && runtime.clients.size === 0) {
          profiles.delete(runtime.name);
          scheduleExit();
        }
      }).catch(() => {});
    }, idleMs);
    runtime.idleTimer.unref?.();
  }

  function scheduleExit() {
    if (!exitProcess || closed) return;
    if (connections.size > 0 || profiles.size > 0) return;
    if (emptyTimer) return;
    emptyTimer = setTimeout(() => {
      emptyTimer = null;
      if (connections.size > 0 || profiles.size > 0) return;
      shutdownHost({ exit: true }).catch(() => process.exit(0));
    }, exitDelayMs);
    emptyTimer.unref?.();
  }

  function cancelExit() {
    if (emptyTimer) {
      clearTimeout(emptyTimer);
      emptyTimer = null;
    }
  }

  function detachAttachment(att, { explicitClose = false } = {}) {
    if (!att || att.detached) return;
    att.detached = true;
    attachments.delete(att.id);
    att.runtime.clients.delete(att.id);
    att.connection.attachments.delete(att.id);
    const runtime = att.runtime;
    if (explicitClose && runtime.clients.size === 0) {
      unlinkRuntimeLockSoon(runtime);
    } else if (runtime.clients.size === 0) {
      scheduleIdle(runtime);
    } else {
      // 其他客户端还在：旧 ref 不属于任何人了，不影响继续使用。
      cancelIdle(runtime);
    }
    cancelExit();
  }

  /** 显式关闭最后一个客户端：立即关闭浏览器并释放 profile 锁。 */
  function unlinkRuntimeLockSoon(runtime) {
    cancelIdle(runtime);
    enqueue(runtime, async () => {
      if (runtime.clients.size > 0) return;
      runtime.closing = true;
      await closeRuntimeSession(runtime);
    }).then(() => {
      if (profiles.get(runtime.name) === runtime && runtime.clients.size === 0) {
        profiles.delete(runtime.name);
        scheduleExit();
      }
    }).catch(() => {});
  }

  async function attach(conn, params = {}) {
    const name = normalizeProfileName(params.profile);
    let runtime = profiles.get(name);
    if (!runtime) {
      runtime = createRuntime(name);
      profiles.set(name, runtime);
    }
    cancelExit();
    cancelIdle(runtime);

    // 同一个 DSH 会话重连时替换旧链接，避免留下看不见的幽灵客户端。
    const clientId = typeof params.clientId === 'string' && params.clientId
      ? params.clientId
      : `client-${attachmentSeq + 1}`;
    for (const existing of [...runtime.clients.values()]) {
      if (existing.clientId === clientId) detachAttachment(existing, { explicitClose: false });
    }

    const id = `att_${++attachmentSeq}_${Date.now().toString(36)}`;
    const att = {
      id,
      runtime,
      profile: name,
      clientId,
      label: typeof params.clientLabel === 'string' && params.clientLabel ? params.clientLabel : clientId,
      connection: conn,
      refState: createRefState(),
      attachedAt: Date.now(),
      lastActivityAt: Date.now(),
      detached: false,
    };
    attachments.set(id, att);
    runtime.clients.set(id, att);
    conn.attachments.add(id);
    cancelIdle(runtime);

    const options = pickOpenOptions(params);
    const wantsExtensions = options.extensionRuntime === true && runtime.openOptions.extensionRuntime !== true;
    const wantsUntrusted = options.allowUntrustedExtensions === true && runtime.openOptions.allowUntrustedExtensions !== true;
    await enqueue(runtime, async () => {
      if (att.detached) throw new IpsenavError(Codes.INVALID_ARGUMENT, '链接已取消');
      let reopened = false;
      if (runtime.sessionId && runtime.core.sessions.has(runtime.sessionId) && (wantsExtensions || wantsUntrusted)) {
        await closeRuntimeSession(runtime);
        reopened = true;
      }
      await ensureOpen(runtime, { ...runtime.openOptions, ...options });
      if (reopened) await reinstallExtensions(runtime);
    });
    // 让 session.open 的响应保持完整，但 sessionId 用主机链接 id。
    const openResult = {
      ...(runtime.openResult ?? {}),
      sessionId: id,
      revision: runtime.revision,
      profileStatus: runtimeStatus(runtime),
    };
    return openResult;
  }

  async function reinstallExtensions(runtime) {
    if (!runtime.openOptions.extensionRuntime) return;
    if (runtime.installedExtensions.length === 0) return;
    if (!runtime.sessionId) return;
    const alive = [];
    for (const spec of runtime.installedExtensions) {
      try {
        await runtime.core.handle('extensions.install', { sessionId: runtime.sessionId, spec });
        alive.push(spec);
      } catch {
        // 已失效的扩展跳过
      }
    }
    runtime.installedExtensions = alive;
  }

  async function runAttachment(att, method, params = {}) {
    const runtime = att.runtime;
    att.lastActivityAt = Date.now();
    return enqueue(runtime, async () => {
      if (att.detached || !runtime.clients.has(att.id)) {
        throw new IpsenavError(Codes.INVALID_ARGUMENT, '会话链接已结束');
      }
      const mutating = MUTATING_METHODS.has(method);
      const expected = params.expectRevision;
      if (expected !== undefined && expected !== null) {
        if (!mutating) {
          throw new IpsenavError(Codes.INVALID_ARGUMENT, 'expectRevision 只能用于会改动页面的工具调用');
        }
        if (Number(expected) !== runtime.revision) {
          throw new IpsenavError(
            Codes.STALE_REVISION,
            `profile "${runtime.name}" 已从 revision ${expected} 变为 ${runtime.revision}，观察后页面已被其他会话改动；请重新 observe/state 后再操作`,
            { expectedRevision: Number(expected), currentRevision: runtime.revision, changes: runtime.changes.slice(-3) },
          );
        }
      }
      const beforeRevision = runtime.revision;
      const session = await ensureOpen(runtime, runtime.openOptions);
      swapIn(session, att.refState);
      let result;
      try {
        const callParams = { ...params };
        delete callParams.expectRevision;
        delete callParams.clientId;
        delete callParams.clientLabel;
        delete callParams.profile;
        delete callParams.sessionId;
        callParams.sessionId = runtime.sessionId;
        result = await runtime.core.handle(method, callParams);
      } finally {
        captureRefState(session, att.refState);
      }
      if (mutating) {
        recordChange(runtime, att, method, params);
        invalidateOtherRefs(runtime, att.id);
        if (method === 'extensions.install' && typeof params.spec === 'string') {
          if (!runtime.installedExtensions.includes(params.spec)) runtime.installedExtensions.push(params.spec);
        }
        if (method === 'extensions.remove') {
          // 卸载在 core 里按 id 处理，这里保守地清空后由各自会话重新声明。
          runtime.installedExtensions = [];
        }
      }
      noteObservation(runtime, method, result);
      return withRevision(result, runtime.revision, mutating ? { beforeRevision } : {});
    });
  }

  async function statusFor(name, { refresh = false } = {}) {
    const runtime = profiles.get(name);
    if (!runtime) return emptyRuntimeStatus(name);
    if (refresh) {
      const session = runtime.sessionId ? runtime.core.sessions.get(runtime.sessionId) : null;
      if (session && !session.closed && Date.now() - runtime.lastStateAt > 1500) {
        await enqueue(runtime, async () => {
          if (!runtime.sessionId) return;
          const current = runtime.core.sessions.get(runtime.sessionId);
          if (!current || current.closed) return;
          try {
            const state = await runtime.core.handle('state', { sessionId: runtime.sessionId });
            noteObservation(runtime, 'state', state);
          } catch {
            // 状态刷新失败不打断调用
          }
        });
      }
    }
    return runtimeStatus(runtime);
  }

  async function runLoginForRuntime(runtime, method, params) {
    return enqueue(runtime, async () => {
      if (method === 'login.commit') {
        const entry = runtime.core.logins.get(params.loginId);
        if (entry) {
          const running = runtime.core.sessions.get(runtime.sessionId);
          if (running && running.engine === 'firefox' && !running.closed) {
            await closeRuntimeSession(runtime);
          }
        }
      }
      const result = await runtime.core.handle(method, params);
      if (method === 'login.commit') {
        recordChange(runtime, null, method, params);
        invalidateOtherRefs(runtime, null);
      }
      return result;
    });
  }

  async function handleLogin(conn, method, params = {}) {
    if (method === 'login.begin') {
      const name = normalizeProfileName(params.profile);
      let runtime = profiles.get(name);
      if (!runtime) {
        runtime = createRuntime(name);
        profiles.set(name, runtime);
      }
      cancelExit();
      const result = await runLoginForRuntime(runtime, method, { ...params, profile: name });
      if (result?.loginId) {
        runtimeByLogin.set(result.loginId, { runtime, connection: conn });
        conn.logins.add(result.loginId);
      }
      return result;
    }
    if (method === 'login.commit' || method === 'login.cancel') {
      let runtime = null;
      for (const item of profiles.values()) {
        if (item.core.logins.has(params.loginId)) {
          runtime = item;
          break;
        }
      }
      if (!runtime) {
        if (method === 'login.cancel') return { cancelled: false };
        throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知登录会话: ${params.loginId}`);
      }
      const result = await runLoginForRuntime(runtime, method, params);
      if (method === 'login.commit' || method === 'login.cancel') {
        const owner = runtimeByLogin.get(params.loginId);
        if (owner) owner.connection.logins.delete(params.loginId);
        runtimeByLogin.delete(params.loginId);
        if (runtime.clients.size === 0 && !runtime.sessionId) {
          profiles.delete(runtime.name);
          scheduleExit();
        }
      }
      return result;
    }
    throw new IpsenavError(Codes.UNSUPPORTED, `未知登录方法: ${method}`);
  }

  async function reopen(runtime, params = {}) {
    const options = pickOpenOptions(params);
    await enqueue(runtime, async () => {
      await closeRuntimeSession(runtime);
      runtime.openOptions = { ...runtime.openOptions, ...options };
      if (options.extensionRuntime === true) runtime.openOptions.extensionRuntime = true;
      if (options.allowUntrustedExtensions === true) runtime.openOptions.allowUntrustedExtensions = true;
      const session = await ensureOpen(runtime, runtime.openOptions);
      await reinstallExtensions(runtime);
      return session;
    });
    const listed = await enqueue(runtime, async () =>
      runtime.core.handle('extensions.list', { sessionId: runtime.sessionId }).catch(() => ({ extensions: [] })));
    runtime.revision += 1;
    runtime.changes.push({
      revision: runtime.revision,
      by: { id: 'host', label: 'host' },
      method: 'profile.reopen',
      summary: 'profile.reopen',
      at: new Date().toISOString(),
    });
    while (runtime.changes.length > MAX_CHANGES) runtime.changes.shift();
    return { ...(runtimeStatus(runtime)), reopened: true, extensions: listed.extensions ?? [] };
  }

  async function handleMessage(conn, method, params = {}) {
    switch (method) {
      case 'protocol/version':
        return { protocolVersion: HOST_PROTOCOL_VERSION, host: true, capabilities: ['profile.attach', 'profile.detach', 'profile.status', 'profile.reopen', 'profile.list', 'profile.remove'] };
      case 'host.info':
        return {
          protocolVersion: HOST_PROTOCOL_VERSION,
          pid: process.pid,
          endpoint,
          profileHome: PROFILES_DIR,
          idleMs,
          profiles: [...profiles.values()].map((runtime) => runtimeStatus(runtime)),
          clients: attachments.size,
        };
      case 'profile.attach':
        return attach(conn, params);
      case 'profile.detach': {
        const att = attachments.get(params.sessionId);
        if (!att) return { detached: false };
        detachAttachment(att, { explicitClose: false });
        return { detached: true };
      }
      case 'session.close': {
        const att = attachments.get(params.sessionId);
        if (!att) return { closed: false };
        const runtime = att.runtime;
        detachAttachment(att, { explicitClose: true });
        if (runtime.clients.size === 0) {
          // 等排在前面的关闭浏览器任务结束，调用方拿到的结果就是锁已释放。
          await enqueue(runtime, async () => {});
        }
        return { closed: true };
      }
      case 'profile.status':
        return statusFor(normalizeProfileName(params.profile), { refresh: params.refresh === true });
      case 'profile.list': {
        const listed = await listProfiles();
        return {
          dir: PROFILES_DIR,
          profiles: listed.map((item) => {
            const runtime = profiles.get(item.name);
            return {
              ...item,
              attached: runtime ? runtime.clients.size : 0,
              clients: runtime ? [...runtime.clients.values()].map((att) => ({ id: att.clientId, label: att.label })) : [],
              browser: Boolean(runtime?.sessionId),
              revision: runtime?.revision ?? 0,
            };
          }),
        };
      }
      case 'profile.remove': {
        const name = normalizeProfileName(params.name);
        const runtime = profiles.get(name);
        if (runtime && runtime.clients.size > 0) {
          const labels = [...runtime.clients.values()].map((att) => att.label).join(', ');
          throw new IpsenavError(
            Codes.PROFILE_BUSY,
            `profile "${name}" 仍链接到会话：${labels}；先解除链接或让这些会话关闭`,
            { profile: name, clients: [...runtime.clients.values()].map((att) => ({ id: att.clientId, label: att.label })) },
          );
        }
        if (runtime) {
          cancelIdle(runtime);
          await enqueue(runtime, async () => {
            await closeRuntimeSession(runtime);
          });
          profiles.delete(name);
        }
        const result = await removeProfile(name);
        scheduleExit();
        return result;
      }
      case 'profile.reopen': {
        const name = normalizeProfileName(params.profile);
        let runtime = profiles.get(name);
        if (!runtime) throw new IpsenavError(Codes.INVALID_ARGUMENT, `profile "${name}" 尚未打开`);
        return reopen(runtime, params);
      }
      case 'login.begin':
      case 'login.commit':
      case 'login.cancel':
        return handleLogin(conn, method, params);
      case 'shutdown': {
        await shutdownHost({ exit: false });
        return { closed: true };
      }
      default:
        break;
    }

    // 会话级方法：params.sessionId 是 profile 主机的链接 id。
    if (MUTATING_METHODS.has(method) || READ_METHODS.has(method)) {
      const att = attachments.get(params.sessionId);
      if (!att) throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知会话: ${params.sessionId}`);
      return runAttachment(att, method, params);
    }
    if (method === 'session.list') {
      const sessions = [];
      for (const att of attachments.values()) {
        if (att.connection !== conn) continue;
        const open = Boolean(att.runtime.sessionId);
        sessions.push({ sessionId: att.id, profile: att.profile, closed: false, alive: open, clientId: att.clientId });
      }
      return { sessions };
    }
    throw new IpsenavError(Codes.UNSUPPORTED, `未知方法: ${method}`);
  }

  async function closeConnection(conn) {
    if (!connections.has(conn)) return;
    connections.delete(conn);
    conn.closed = true;
    try {
      conn.rl.close();
    } catch {
      // ignore
    }
    for (const attachmentId of [...conn.attachments]) {
      const att = attachments.get(attachmentId);
      if (att) detachAttachment(att, { explicitClose: false });
    }
    for (const loginId of [...conn.logins]) {
      const owner = runtimeByLogin.get(loginId);
      runtimeByLogin.delete(loginId);
      conn.logins.delete(loginId);
      if (owner) {
        try {
          await owner.runtime.core.handle('login.cancel', { loginId });
        } catch {
          // ignore
        }
      }
    }
    scheduleExit();
  }

  async function shutdownHost({ exit = false } = {}) {
    if (closed) {
      if (exit) process.exit(0);
      return;
    }
    closed = true;
    cancelExit();
    for (const conn of [...connections]) {
      try {
        conn.socket.destroy();
        conn.socket.end();
      } catch {
        // ignore
      }
      connections.delete(conn);
    }
    const list = [...profiles.values()];
    profiles.clear();
    for (const runtime of list) {
      cancelIdle(runtime);
      try {
        await enqueue(runtime, async () => closeRuntimeSession(runtime));
      } catch {
        // ignore
      }
    }
    try {
      for (const loginId of [...runtimeByLogin.keys()]) {
        for (const runtime of list) {
          try {
            await runtime.core.handle('login.cancel', { loginId });
          } catch {
            // ignore
          }
        }
      }
      runtimeByLogin.clear();
    } catch {
      // ignore
    }
    await new Promise((resolve) => {
      if (!server) return resolve();
      server.close(() => resolve());
      if (process.platform === 'win32') return;
      setTimeout(resolve, 500).unref?.();
    });
    if (process.platform !== 'win32') {
      try {
        const { rmSync } = await import('node:fs');
        rmSync(endpoint, { force: true });
      } catch {
        // ignore
      }
    }
    if (exit) process.exit(0);
  }

  async function listen() {
    server = net.createServer((socket) => {
      const conn = {
        socket,
        rl: null,
        attachments: new Set(),
        logins: new Set(),
        closed: false,
      };
      connections.add(conn);
      cancelExit();
      conn.rl = readline.createInterface({ input: socket, crlfDelay: Infinity });
      conn.rl.on('line', (line) => {
        const text = line.trim();
        if (!text) return;
        let message;
        try {
          message = JSON.parse(text);
        } catch {
          write(conn, { jsonrpc: '2.0', id: null, error: { code: -32000, message: '不是合法的 JSON', data: { code: 'INVALID_ARGUMENT' } } });
          return;
        }
        const { id, method, params } = message;
        handleMessage(conn, method, params ?? {}).then((result) => {
          respond(conn, id, result);
        }, (error) => {
          fail(conn, id, error);
        });
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        closeConnection(conn).catch(() => {});
      });
    });

    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.removeListener('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(endpoint);
    });

    return {
      endpoint,
      close: () => shutdownHost({ exit: false }),
    };
  }

  return listen();
}

/** CLI 入口：启动当前 profile 根对应的主机。 */
export async function runHostCli() {
  const endpoint = hostEndpoint();
  const idleMs = hostIdleMs();
  try {
    const host = await startHost({ endpoint, idleMs, exitProcess: true });
    const stop = () => {
      host.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return host;
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      // 已经有一个主机在监听就安静退出；否则是 Unix 套接字残留，清掉后重试。
      try {
        const socket = await connectSocket(endpoint, 800);
        socket.destroy();
        process.exit(0);
      } catch {
        if (process.platform === 'win32') process.exit(0);
      }
    }
    if (process.platform !== 'win32') {
      // Unix 域套接字文件可能已过期；清理后重试一次。
      try {
        const { rmSync } = await import('node:fs');
        rmSync(endpoint, { force: true });
        const host = await startHost({ endpoint, idleMs, exitProcess: true });
        const stop = () => {
          host.close().finally(() => process.exit(0));
        };
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
        return host;
      } catch (retryError) {
        process.stderr.write(`[ipsenav] profile 主机启动失败：${retryError?.message ?? retryError}\n`);
        process.exit(1);
      }
    }
    process.stderr.write(`[ipsenav] profile 主机启动失败：${error?.message ?? error}\n`);
    process.exit(1);
  }
}

export { HostConnection, HOST_PROTOCOL_VERSION, MUTATING_METHODS, READ_METHODS };
