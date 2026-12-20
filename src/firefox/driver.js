/**
 * Firefox + geckodriver 启动与会话传输。
 *
 * 使用 WebDriver BiDi（geckodriver 自带的 WebSocket）与少量 classic HTTP；
 * 不依赖 CDP，也不把 BiDi 翻译成 CDP。当前只在 Linux x64 启动 Firefox，
 * 进程由私有 Xvfb 监督进程持有；其他平台在创建 profile 或启动驱动前直接拒绝。
 */

import net from 'node:net';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';

import { TEMP_PROFILES_DIR, PROFILES_DIR } from '../paths.js';
import { launchOnDisplay } from '../display.js';
import { acquireProfileLock, clearStaleChromeArtifacts, normalizeProfileName, releaseProfileLock } from '../profile.js';
import { sleep } from '../util.js';
import { IpsenavError, Codes } from '../errors.js';
import { firefoxUnavailableReason } from '../runtime-firefox.js';

export function firefoxProfileDir(name) {
  return path.join(PROFILES_DIR, '.firefox', normalizeProfileName(name));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export class BidiClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.closeHandlers = new Set();
    this.closed = false;
    this.closeReason = null;
  }

  async connect(timeoutMs = 15000) {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`BiDi 连接超时: ${this.url}`)), timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`BiDi 连接失败: ${this.url}`));
      }, { once: true });
    });
    ws.addEventListener('message', (event) => this.#onMessage(event.data));
    ws.addEventListener('close', (event) => {
      this.closed = true;
      this.closeReason = event.reason || `BiDi closed (${event.code})`;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error(this.closeReason));
      }
      this.pending.clear();
      for (const handler of [...this.closeHandlers]) {
        try {
          handler(this.closeReason);
        } catch {
          // 单个关闭监听器异常不影响其它监听器
        }
      }
    });
    return this;
  }

  onClose(handler) {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  on(method, handler) {
    const set = this.listeners.get(method) ?? new Set();
    set.add(handler);
    this.listeners.set(method, set);
    return () => set.delete(handler);
  }

  #onMessage(raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.type === 'error') {
        const error = new IpsenavError(mapBidiError(message.error), `${message.error}: ${message.message}`);
        error.bidiError = message.error;
        entry.reject(error);
      } else {
        entry.resolve(message.result ?? {});
      }
      return;
    }
    if (message.method) {
      for (const handler of this.listeners.get(message.method) ?? []) {
        try {
          handler(message.params ?? {});
        } catch {
          // 页面事件监听器异常不应打断传输
        }
      }
    }
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (!this.ws || this.closed) return Promise.reject(new IpsenavError(Codes.SESSION_LOST, this.closeReason ?? 'BiDi 未连接'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new IpsenavError(Codes.TIMEOUT, `BiDi 命令超时: ${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async close(reason = '主动关闭') {
    if (this.closed) return;
    this.closeReason = reason;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.closed = true;
  }
}

function mapBidiError(name) {
  if (name === 'no such frame' || name === 'no such node' || name === 'stale element reference') return Codes.TARGET_GONE;
  if (name === 'no such alert') return Codes.DIALOG_BLOCKING;
  if (name === 'invalid argument' || name === 'invalid selector') return Codes.INVALID_ARGUMENT;
  if (name === 'unsupported operation' || name === 'unknown command' || name === 'unknown error') return Codes.UNSUPPORTED;
  if (name === 'timeout error') return Codes.TIMEOUT;
  return Codes.CONTAINER_ERROR;
}

const BASE_PREFS = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.aboutwelcome.enabled': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'browser.startup.page': 0,
  'browser.startup.homepage': 'about:blank',
  'app.update.auto': false,
  'app.update.enabled': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.enabled': false,
  'browser.sessionstore.resume_from_crash': false,
  'browser.tabs.warnOnClose': false,
  'browser.download.always_ask_before_handling_new_types': false,
  'browser.download.manager.showWhenStarting': false,
  'browser.helperApps.neverAsk.saveToDisk': 'application/octet-stream,text/plain,application/pdf',
  'network.proxy.type': 0,
};

/**
 * 启动 geckodriver、建立 WebDriver 会话并打开 BiDi。
 */
export async function launchFirefox({
  firefoxPath,
  driverPath,
  mode = 'isolated',
  headless = false,
  width = 1280,
  height = 800,
  profile,
  reuseProfileDir,
  keepProfile = false,
  prefs = {},
  extraDriverArgs = [],
  allowSystemAccess = false,
} = {}) {
  const unsupported = firefoxUnavailableReason();
  if (unsupported) throw new IpsenavError(Codes.CONTAINER_ERROR, unsupported);
  if (!firefoxPath || !existsSync(firefoxPath)) throw new IpsenavError(Codes.CONTAINER_ERROR, `Firefox 可执行文件不存在: ${firefoxPath}`);
  if (!driverPath || !existsSync(driverPath)) throw new IpsenavError(Codes.CONTAINER_ERROR, `geckodriver 不存在: ${driverPath}`);

  let profileDir;
  let persistent = false;
  let profileLock = null;
  let profileName = null;
  if (profile) {
    profileName = normalizeProfileName(profile);
    persistent = true;
    profileDir = firefoxProfileDir(profileName);
    await mkdir(profileDir, { recursive: true });
    profileLock = await acquireProfileLock(profileDir, { name: `firefox:${profileName}` });
  } else if (reuseProfileDir) {
    profileDir = reuseProfileDir;
    await mkdir(profileDir, { recursive: true });
    await clearStaleChromeArtifacts(profileDir);
  } else {
    await mkdir(TEMP_PROFILES_DIR, { recursive: true });
    profileDir = await mkdtemp(path.join(TEMP_PROFILES_DIR, 'ff-run-'));
  }

  const disposeProfile = async () => {
    if (persistent) await profileLock?.release?.().catch(() => {});
    else if (!keepProfile) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  };

  const port = await freePort();
  const websocketPort = await freePort();
  const driverArgs = ['--port', String(port), '--host', '127.0.0.1', '--websocket-port', String(websocketPort), ...extraDriverArgs];
  if (allowSystemAccess) driverArgs.push('--allow-system-access');
  const startedAt = Date.now();
  let host = null;
  let direct = null;
  try {
    if (mode === 'headless') {
      direct = spawn(driverPath, driverArgs, {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      direct.stderr?.on('data', () => {});
    } else {
      host = await launchOnDisplay({ binary: driverPath, args: driverArgs, profileDir, width, height });
    }
  } catch (error) {
    await disposeProfile();
    throw new IpsenavError(Codes.CONTAINER_ERROR, `Firefox 驱动启动失败：${error.message}`);
  }

  const base = `http://127.0.0.1:${port}`;
  const http = async (method, endpoint, body, timeoutMs = 60000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${base}${endpoint}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json; charset=utf-8' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { value: text };
      }
      if (!response.ok) {
        const detail = json?.value?.message ?? text.slice(0, 300);
        throw new Error(`WebDriver HTTP ${method} ${endpoint} -> ${response.status}: ${detail}`);
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  };

  const stopHost = async () => {
    if (host) {
      await host.stop().catch(() => {});
      host = null;
    }
    if (direct) {
      const child = direct;
      direct = null;
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } else {
          try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
        }
      } catch {
        // ignore
      }
    }
  };

  let sessionId = null;
  let bidi = null;
  try {
    const deadline = Date.now() + 20000;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const status = await http('GET', '/status', undefined, 2000);
        if (status?.value?.ready !== false) {
          lastError = null;
          break;
        }
      } catch (error) {
        lastError = error;
      }
      await sleep(100);
    }
    if (lastError) throw lastError;

    const capabilities = {
      alwaysMatch: {
        browserName: 'firefox',
        acceptInsecureCerts: true,
        webSocketUrl: true,
        unhandledPromptBehavior: 'ignore',
        'moz:firefoxOptions': {
          binary: firefoxPath,
          args: ['-profile', profileDir, ...(mode === 'headless' ? ['-headless'] : [])],
          prefs: { ...BASE_PREFS, ...prefs },
        },
      },
    };
    const created = await http('POST', '/session', { capabilities }, 90000);
    sessionId = created.value?.sessionId ?? created.sessionId;
    const caps = created.value?.capabilities ?? created.capabilities ?? {};
    const wsUrl = caps.webSocketUrl ?? caps['webSocketUrl'];
    if (!wsUrl) throw new Error('geckodriver 没有返回 webSocketUrl');
    bidi = new BidiClient(wsUrl);
    await bidi.connect();
    const sessionHttp = (method, endpoint, body, timeoutMs) => http(method, `/session/${sessionId}${endpoint}`, body, timeoutMs);
    const result = {
      engine: 'firefox',
      binary: firefoxPath,
      driverPath,
      port,
      websocketPort,
      pid: host?.pid ?? direct?.pid ?? null,
      host,
      desktop: host?.desktop ?? null,
      hostPid: host?.hostPid ?? null,
      backend: host?.backend ?? 'direct',
      displayTransport: host?.transport ?? null,
      profileDir,
      profile: persistent ? { name: profileName, persistent: true, dir: profileDir, engine: 'firefox' } : { name: null, persistent: false, dir: profileDir, engine: 'firefox' },
      capabilities: caps,
      sessionId,
      bidi,
      http: sessionHttp,
      browser: {
        product: `Firefox/${caps.browserVersion ?? 'unknown'}`,
        revision: caps['moz:geckodriverVersion'] ?? null,
        protocolVersion: 'bidi',
      },
      startedAt,
      async close() {
        bidi.close('会话关闭');
        if (sessionId) await sessionHttp('DELETE', '', undefined, 15000).catch(() => {});
        await stopHost();
        await disposeProfile();
      },
    };
    return result;
  } catch (error) {
    if (sessionId) await http('DELETE', `/session/${sessionId}`, undefined, 15000).catch(() => {});
    await bidi?.close().catch(() => {});
    await stopHost();
    await disposeProfile();
    throw new IpsenavError(Codes.CONTAINER_ERROR, `Firefox 会话启动失败：${error.message}`);
  }
}
