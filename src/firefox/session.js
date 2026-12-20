/**
 * Firefox 会话：WebDriver BiDi + geckodriver 的独立实现。
 *
 * 对外方法与 Chromium Session 对齐，但输入、观察、网络、截图与录屏直接走
 * Firefox 的能力，不经过 CDP；不支持的语义明确报 UNSUPPORTED 或如实降级。
 */

import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';

import { launchFirefox, firefoxProfileDir } from './driver.js';
import { FirefoxInput } from './input.js';
import { collectFirefoxCandidates, captureFirefoxIndex, markFirefoxOcclusion } from './observe.js';
import { deserialize } from './serialize.js';
import { resolveBrowser } from '../engine.js';
import { resolveLaunchMode } from '../chrome.js';
import { runSteps } from '../actions.js';
import { observe } from '../observe.js';
import { extract } from '../extract.js';
import { waitNetworkIdle } from '../state.js';
import { IpsenavError, Codes } from '../errors.js';
import { STATE_DIR, TMP_DIR } from '../paths.js';
import { describeStats, nowUs, sleep } from '../util.js';
import { imageSize } from '../image.js';
import { env } from '../identity.js';

const MAX_CAPTURE_SIDE = 16384;
const MAX_CAPTURE_PIXELS = 64_000_000;

const DEVICE_PRESETS = {
  'iphone-13': { width: 390, height: 844, dpr: 3, mobile: true, touch: true, maxTouchPoints: 5 },
  'iphone-se': { width: 375, height: 667, dpr: 2, mobile: true, touch: true, maxTouchPoints: 5 },
  'pixel-5': { width: 393, height: 851, dpr: 2.75, mobile: true, touch: true, maxTouchPoints: 5 },
  'ipad-mini': { width: 768, height: 1024, dpr: 2, mobile: true, touch: true, maxTouchPoints: 5 },
};

/**
 * Firefox 没有标准 BiDi 命令在会话中途打开触摸能力。这里在启动时一次性设置与
 * Firefox 触摸主设备一致的偏好：触摸事件开启、5 个触点、主指针 coarse 且无 hover。
 * 这些偏好在真实 Firefox 162 上已验证；若未来版本移除 testing 偏好，退回 Chromium
 * 后端的会话内设备模拟，或继续使用仅宽高/DPR/UA 的桌面降级。
 */
const TOUCH_PREFS = {
  'dom.w3c_touch_events.enabled': 1,
  'dom.w3c_touch_events.legacy_apis.enabled': true,
  'dom.maxtouchpoints.testing.value': 5,
  'ui.primaryPointerCapabilities': 1,
  'ui.allPointerCapabilities': 1,
};
export const FIREFOX_TOUCH_POINTS = 5;

const NAV_HINTS = [
  [/NS_ERROR_CONNECTION_REFUSED/i, '连接被拒绝，目标端口没有服务'],
  [/NS_ERROR_UNKNOWN_HOST|NS_ERROR_DNS/i, '域名解析失败（DNS）'],
  [/NS_ERROR_CONNECTION_TIMED_OUT|NS_ERROR_NET_TIMEOUT/i, '连接超时，目标可能被网络拦截'],
  [/NS_ERROR_NET_INTERRUPT/i, '连接被中断'],
  [/NS_ERROR_ABORT/i, '导航被中止（常见于下载或跳转）'],
];

function describeNavigationError(error, url) {
  const text = String(error?.message ?? error ?? '');
  for (const [pattern, hint] of NAV_HINTS) {
    if (pattern.test(text)) return `导航失败：${hint}：${url}`;
  }
  return `导航失败：${text.split('\n')[0]}：${url}`;
}

function normalizeClip(clip) {
  const source = Array.isArray(clip)
    ? { x: clip[0], y: clip[1], width: clip[2], height: clip[3] }
    : clip;
  const numbers = ['x', 'y', 'width', 'height'].map((key) => Number(source?.[key]));
  if (!numbers.every((value) => Number.isFinite(value))) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'clip 需要 {x, y, width, height} 或 [x, y, width, height]（文档坐标，CSS 像素）');
  }
  const [x, y, width, height] = numbers;
  if (width <= 0 || height <= 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `clip 的宽高必须大于 0（${width}×${height}）`);
  }
  return { x, y, width, height, ...(Number(source.scale) > 0 ? { scale: Number(source.scale) } : {}) };
}

function emptyCounters() {
  return { consoleErrors: 0, pageErrors: 0, cspViolations: 0, networkFailures: 0 };
}

function lostActResult(info) {
  return {
    ok: false,
    executed: 0,
    steps: [],
    error: {
      ok: false,
      code: Codes.SESSION_LOST,
      step: 0,
      message: `Firefox 在步骤执行前中断；${info.recovered ? '已重启并回到原页面' : '未能恢复'}；步骤未执行（executed: 0），可直接重发同样的步骤`,
      recoverable: true,
      recovered: info.recovered,
      ...(info.resumeError ? { resumeError: info.resumeError } : {}),
    },
    durationMs: 0,
    timing: { events: 0, deviationMs: describeStats([]) },
  };
}

const SUBSCRIBED_EVENTS = [
  'log.entryAdded',
  'browsingContext.contextCreated',
  'browsingContext.contextDestroyed',
  'browsingContext.navigationStarted',
  'browsingContext.navigationCommitted',
  'browsingContext.navigationFailed',
  'browsingContext.load',
  'browsingContext.domContentLoaded',
  'browsingContext.userPromptOpened',
  'browsingContext.userPromptClosed',
  'browsingContext.downloadWillBegin',
  'browsingContext.downloadEnd',
  'network.beforeRequestSent',
  'network.responseCompleted',
  'network.fetchError',
];

export class FirefoxSession {
  static async open(options = {}) {
    const resolved = options.resolved ?? await resolveBrowser({ browserMode: options.browserMode });
    if (resolved.engine !== 'firefox') throw new IpsenavError(Codes.UNSUPPORTED, 'FirefoxSession 只接受 Firefox 运行时');
    if (options.extensions?.length) {
      throw new IpsenavError(Codes.UNSUPPORTED, 'Firefox 后端暂不支持通过会话启动参数预装扩展；可在打开后用 extensions.install 安装 XPI');
    }
    const mode = options.mode ?? (options.headless === true ? 'headless' : options.headless === false ? 'visible' : resolveLaunchMode());
    const width = options.width ?? 1280;
    const height = options.height ?? 800;
    const touch = options.touch === true || (options.touch !== false && env('FIREFOX_TOUCH') === '1');
    const chrome = await launchFirefox({
      firefoxPath: resolved.firefoxPath,
      driverPath: resolved.driverPath,
      mode,
      headless: mode === 'headless',
      width,
      height,
      profile: options.profile,
      reuseProfileDir: options.reuseProfileDir,
      keepProfile: options.keepProfile === true,
      prefs: {
        ...(touch ? TOUCH_PREFS : {}),
        ...(options.incognito ? { 'browser.privatebrowsing.autostart': true } : {}),
      },
    });
    const session = new FirefoxSession({
      chrome,
      mode,
      width,
      height,
      resolved,
      incognito: options.incognito === true,
      recover: options.recover !== false,
      profile: options.profile,
      touch,
      reuseProfileDir: options.reuseProfileDir,
      keepProfile: options.keepProfile === true,
    });
    try {
      await session.#init();
      return session;
    } catch (error) {
      await session.close().catch(() => {});
      throw error;
    }
  }

  constructor({ chrome, mode, width, height, resolved, incognito = false, recover = true, profile, touch = false, reuseProfileDir, keepProfile = false }) {
    this.engine = 'firefox';
    this.chrome = chrome;
    this.bidi = chrome.bidi;
    this.http = chrome.http;
    this.capabilities = chrome.capabilities;
    this.browser = chrome.browser;
    this.mode = mode;
    this.headless = mode === 'headless';
    this.incognito = incognito;
    this.touchCapable = touch === true;
    this.width = width;
    this.height = height;
    this.profile = chrome.profile;
    this.launchOptions = {
      mode,
      width,
      height,
      resolved,
      profile: profile ?? null,
      reuseProfileDir: reuseProfileDir ?? null,
      keepProfile: keepProfile === true,
      incognito,
      touch: touch === true,
    };
    this.recoverEnabled = recover !== false;
    this.recoveries = 0;
    this.lastRecovery = null;
    this.recovering = null;
    this.lost = false;
    this.lostAt = null;
    this.lostReason = null;
    this.closed = false;
    this.activeContext = null;
    this.targetId = null;
    this.frameId = null;
    this.inputContext = null;
    this.contexts = new Map();
    this.epoch = 1;
    this.backendNodes = new Map();
    this.sharedIds = new Map();
    this.nextBackendId = 1;
    this.refs = new Map();
    this.snapshots = new Map();
    this.observationIndex = null;
    this.ocrCache = new Map();
    this.ocrRefs = new Map();
    this.snapshotSeq = 0;
    this.extensions = [];
    this.initScripts = [];
    this.pendingDialog = null;
    this.dialogs = [];
    this.downloads = [];
    this.downloadDir = null;
    this.consoleLogs = [];
    this.pageErrors = [];
    this.logEntries = [];
    this.failedRequests = [];
    this.pendingRequests = new Map();
    this.counters = emptyCounters();
    this.network = { inflight: 0, lastActivityAt: 0, enabled: true };
    this.eventLog = [];
    this.eventSeq = 0;
    this.eventDropped = 0;
    this.eventTopics = new Set(['navigation', 'dialog', 'download', 'console', 'error', 'session']);
    this.lastUrl = 'about:blank';
    this.navigations = 0;
    this.loading = false;
    this.lastLoadAt = 0;
    this.lastLoadTimedOut = false;
    this.viewport = { w: width, h: height, dpr: 1 };
    this.baseViewport = { w: width, h: height, dpr: 1 };
    this.viewportOverride = null;
    this.uaOverride = null;
    this.recorder = null;
    this.input = new FirefoxInput(this);
    this.startedAt = nowUs();
  }

  get alive() {
    return !this.closed && !this.lost && Boolean(this.bidi) && !this.bidi.closed;
  }

  #bindEvents(bidi) {
    const current = () => this.bidi === bidi && !this.closed;
    bidi.onClose((reason) => {
      if (!current()) return;
      this.lost = true;
      this.lostAt = Date.now();
      this.lostReason = reason ?? 'bidi-closed';
      this.#logEvent('session', { phase: 'lost', scope: 'browser', reason: this.lostReason });
    });
    bidi.on('log.entryAdded', (params) => {
      if (!current()) return;
      const rawType = params.type ?? 'console';
      const level = params.level ?? 'info';
      const text = String(params.text ?? '').slice(0, 1000);
      const isCsp = /content security policy|\bcsp\b/i.test(text);
      const entry = {
        source: isCsp ? 'security' : rawType === 'javascript' ? 'javascript' : rawType,
        level,
        text,
        url: params.url ?? null,
        line: params.line ?? null,
      };
      if (this.logEntries.length >= 300) this.logEntries.shift();
      this.logEntries.push(entry);
      if (isCsp) this.counters.cspViolations += 1;
      if (rawType === 'console') {
        if (this.consoleLogs.length >= 200) this.consoleLogs.shift();
        this.consoleLogs.push({ type: level, text });
        if (level === 'error') this.counters.consoleErrors += 1;
        this.#logEvent('console', { level, text: text.slice(0, 500) });
      } else if (rawType === 'javascript' && level === 'error') {
        if (this.pageErrors.length >= 50) this.pageErrors.shift();
        this.pageErrors.push({ text: text.split('\n')[0], url: params.url ?? null, line: params.line ?? null });
        if (!isCsp) this.counters.pageErrors += 1;
        this.#logEvent('error', { message: text.split('\n')[0], url: params.url ?? null });
      }
    });
    bidi.on('network.beforeRequestSent', (params) => {
      if (!current()) return;
      const id = params.request?.request ?? params.request?.id ?? `${params.timestamp}-${Math.random()}`;
      this.network.inflight += 1;
      this.network.lastActivityAt = nowUs();
      this.pendingRequests.set(id, { url: params.request?.url ?? null, method: params.request?.method ?? null, type: params.initiatorType ?? null });
      if (this.pendingRequests.size > 300) this.pendingRequests.delete(this.pendingRequests.keys().next().value);
      this.#logEvent('network', { phase: 'request', url: params.request?.url ?? null, method: params.request?.method ?? null });
    });
    bidi.on('network.responseCompleted', (params) => {
      if (!current()) return;
      const id = params.request?.request ?? params.request?.id;
      this.network.inflight = Math.max(0, this.network.inflight - 1);
      this.network.lastActivityAt = nowUs();
      this.pendingRequests.delete(id);
    });
    bidi.on('network.fetchError', (params) => {
      if (!current()) return;
      const id = params.request?.request ?? params.request?.id;
      this.network.inflight = Math.max(0, this.network.inflight - 1);
      this.network.lastActivityAt = nowUs();
      const pending = this.pendingRequests.get(id) ?? null;
      this.pendingRequests.delete(id);
      const item = { url: params.request?.url ?? pending?.url ?? null, type: params.initiatorType ?? pending?.type ?? null, error: params.errorText ?? null };
      if (item.url) {
        if (this.failedRequests.length >= 100) this.failedRequests.shift();
        this.failedRequests.push(item);
        if (!/NS_BINDING_ABORTED|NS_ERROR_ABORT/i.test(String(item.error ?? ''))) this.counters.networkFailures += 1;
      }
      this.#logEvent('network', { phase: 'failed', error: item.error, url: item.url });
    });
    bidi.on('browsingContext.navigationStarted', (params) => {
      if (!current()) return;
      this.loading = true;
      if (params.context === this.activeContext) {
        this.refs.clear();
        this.epoch += 1;
        this.backendNodes.clear();
        this.invalidateObservation();
      }
      this.#logEvent('navigation', { phase: 'started', url: params.url ?? null });
    });
    bidi.on('browsingContext.navigationCommitted', (params) => {
      if (!current()) return;
      if (params.context === this.activeContext) {
        this.navigations += 1;
        if (params.url) this.lastUrl = params.url;
      }
      this.#logEvent('navigation', { phase: 'committed', url: params.url ?? null });
    });
    bidi.on('browsingContext.load', (params) => {
      if (!current()) return;
      this.lastLoadAt = nowUs();
      if (params.context === this.activeContext) this.loading = false;
      this.#logEvent('navigation', { phase: 'load', url: params.url ?? null });
    });
    bidi.on('browsingContext.userPromptOpened', (params) => {
      if (!current()) return;
      this.pendingDialog = { type: params.type ?? 'alert', message: params.message ?? '', defaultPrompt: params.defaultValue ?? '' };
      this.dialogs.push({ type: this.pendingDialog.type, message: this.pendingDialog.message, at: Date.now() });
      this.#logEvent('dialog', { type: this.pendingDialog.type, message: this.pendingDialog.message });
    });
    bidi.on('browsingContext.userPromptClosed', (params) => {
      if (!current()) return;
      this.pendingDialog = null;
    });
    bidi.on('browsingContext.downloadWillBegin', (params) => {
      if (!current()) return;
      this.downloads.push({
        guid: params.download,
        filename: params.suggestedFilename ?? 'download',
        url: params.url ?? null,
        state: 'started',
        receivedBytes: 0,
        totalBytes: 0,
      });
      this.#logEvent('download', { state: 'started', filename: params.suggestedFilename });
    });
    bidi.on('browsingContext.downloadEnd', (params) => {
      if (!current()) return;
      let entry = this.downloads.find((item) => item.guid === params.download);
      if (!entry) {
        entry = { guid: params.download, filename: params.filepath ? path.basename(params.filepath) : 'download', url: params.url ?? null, receivedBytes: 0, totalBytes: 0 };
        this.downloads.push(entry);
      }
      entry.state = params.status === 'complete' ? 'completed' : 'canceled';
      if (params.filepath) {
        entry.filepath = params.filepath;
        if (!entry.filename) entry.filename = path.basename(params.filepath);
      }
      this.#logEvent('download', { state: entry.state, filename: entry.filename });
    });
  }

  async #init() {
    const bidi = this.bidi;
    this.#bindEvents(bidi);
    const tree = await bidi.send('browsingContext.getTree', { maxDepth: 1 });
    const top = (tree.contexts ?? []).find((item) => !item.parent) ?? tree.contexts?.[0];
    if (!top) throw new IpsenavError(Codes.CONTAINER_ERROR, 'Firefox 没有返回可用的顶层标签');
    this.activeContext = top.context;
    this.targetId = top.context;
    this.contexts.clear();
    this.contexts.set(top.context, { url: top.url ?? 'about:blank', title: '' });
    for (const event of SUBSCRIBED_EVENTS) {
      await bidi.send('session.subscribe', { events: [event] }).catch(() => {});
    }
    await this.#refreshViewport();
    this.baseViewport = { ...this.viewport };
  }

  #logEvent(topic, data) {
    if (!this.eventTopics.has(topic)) return;
    this.eventSeq += 1;
    this.eventLog.push({ seq: this.eventSeq, topic, at: Date.now(), ...data });
    if (this.eventLog.length > 500) {
      this.eventLog.shift();
      this.eventDropped += 1;
    }
  }

  events({ topics, since = 0, limit = 100 } = {}) {
    const wanted = topics ? new Set(Array.isArray(topics) ? topics : [topics]) : null;
    const filtered = this.eventLog.filter((event) => event.seq > since && (!wanted || wanted.has(event.topic)));
    return { events: filtered.slice(-Math.max(1, limit)), seq: this.eventSeq, dropped: this.eventDropped };
  }

  async subscribe(topics = ['network']) {
    await this.ensureAlive();
    for (const topic of Array.isArray(topics) ? topics : [topics]) this.eventTopics.add(topic);
    return [...this.eventTopics];
  }

  async eval(expression, { awaitPromise = false, frameId, world = 'main', timeoutMs } = {}) {
    const targetFrame = frameId !== undefined ? frameId : this.frameId;
    const context = !targetFrame || targetFrame === 'top' || targetFrame === 'main' ? this.activeContext : targetFrame;
    if (!context) throw new IpsenavError(Codes.EVAL_ERROR, 'Firefox 没有活动标签上下文');
    const send = async (sandbox) => {
      const params = {
        expression,
        target: { context, ...(sandbox ? { sandbox } : {}) },
        awaitPromise,
        resultOwnership: 'none',
      };
      return this.bidi.send('script.evaluate', params, timeoutMs ? Math.max(1000, timeoutMs + 500) : 30000);
    };
    let result;
    try {
      result = await send(world === 'isolated' ? 'ipsenav' : null);
    } catch (error) {
      if (world === 'isolated' && error?.code === Codes.UNSUPPORTED) result = await send(null);
      else throw error;
    }
    if (result.type === 'exception') {
      const details = result.exceptionDetails ?? {};
      const text = details.exception?.description ?? details.text ?? '页面脚本异常';
      throw new IpsenavError(Codes.EVAL_ERROR, String(text).split('\n')[0]);
    }
    return deserialize(result.result);
  }

  async evalRemote(expression, { frameId, awaitPromise = true } = {}) {
    const targetFrame = frameId !== undefined ? frameId : this.frameId;
    const context = !targetFrame || targetFrame === 'top' || targetFrame === 'main' ? this.activeContext : targetFrame;
    const result = await this.bidi.send('script.evaluate', { expression, target: { context }, awaitPromise, resultOwnership: 'none' }, 30000);
    if (result.type === 'exception') {
      const text = result.exceptionDetails?.exception?.description ?? result.exceptionDetails?.text ?? '页面脚本异常';
      throw new IpsenavError(Codes.EVAL_ERROR, String(text).split('\n')[0]);
    }
    return deserialize(result.result);
  }

  async callOnNode(entry, functionDeclaration, extraArgs = []) {
    const result = await this.bidi.send('script.callFunction', {
      functionDeclaration,
      arguments: [{ sharedId: entry.sharedId }, ...extraArgs],
      target: { context: entry.context },
      awaitPromise: true,
      resultOwnership: 'none',
    });
    if (result.type === 'exception') {
      const text = result.exceptionDetails?.exception?.description ?? result.exceptionDetails?.text ?? '节点操作异常';
      throw new IpsenavError(Codes.EVAL_ERROR, String(text).split('\n')[0]);
    }
    return deserialize(result.result);
  }

  backendIdFor(sharedId) {
    if (this.sharedIds.has(sharedId)) return this.sharedIds.get(sharedId);
    const id = this.nextBackendId++;
    this.sharedIds.set(sharedId, id);
    return id;
  }

  async #refreshViewport() {
    const vp = await this.eval('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })').catch(() => null);
    if (vp?.w) this.viewport = { w: vp.w, h: vp.h, dpr: vp.dpr ?? 1 };
    return this.viewport;
  }

  async listFrames() {
    const tree = await this.bidi.send('browsingContext.getTree', { root: this.activeContext });
    const frames = [];
    const walk = (node, depth, parentId) => {
      frames.push({
        frameId: node.context,
        parentId,
        depth,
        url: node.url ?? '',
        name: node.name ?? '',
        main: depth === 0,
      });
      for (const child of node.children ?? []) walk(child, depth + 1, node.context);
    };
    for (const root of tree.contexts ?? []) walk(root, 0, null);
    return frames;
  }

  async selectFrame(frameId) {
    if (!frameId || frameId === 'top' || frameId === 'main') {
      this.frameId = null;
      this.inputContext = null;
      return { frameId: null, url: await this.eval('location.href').catch(() => null) };
    }
    const frames = await this.listFrames();
    const found = frames.find((frame) => frame.frameId === frameId);
    if (!found) throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知 frameId: ${frameId}`);
    this.frameId = found.frameId;
    this.inputContext = found.frameId;
    return { frameId: found.frameId, url: found.url, depth: found.depth };
  }

  async addInitScript(source, { worldName, runImmediately = false } = {}) {
    if (typeof source !== 'string' || !source.trim()) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'script.add 需要非空 source');
    if (Buffer.byteLength(source) > 256 * 1024) throw new IpsenavError(Codes.INVALID_ARGUMENT, '脚本过大（上限 256KB）');
    const params = { functionDeclaration: `() => {\n${source}\n}` };
    if (worldName && worldName !== 'main') params.sandbox = worldName;
    const added = await this.bidi.send('script.addPreloadScript', params);
    const identifier = added.script;
    this.initScripts.push({
      identifier,
      worldName: worldName ?? 'main',
      bytes: Buffer.byteLength(source),
      addedAt: Date.now(),
      preview: source.slice(0, 120),
      source,
      runImmediately: Boolean(runImmediately),
    });
    if (runImmediately) await this.eval(source).catch(() => {});
    return { identifier, worldName: worldName ?? 'main' };
  }

  async removeInitScript(identifier) {
    if (!identifier) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'script.remove 需要 identifier');
    await this.bidi.send('script.removePreloadScript', { script: identifier });
    this.initScripts = this.initScripts.filter((item) => item.identifier !== identifier);
    return { removed: identifier };
  }

  listInitScripts() {
    return this.initScripts.map(({ identifier, worldName, bytes, addedAt, preview }) => ({ identifier, worldName, bytes, addedAt, preview }));
  }

  async #waitReady(timeout = 20000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const state = await this.eval('({ ready: document.readyState, url: location.href })', { frameId: null, timeoutMs: 1000 }).catch(() => null);
      if (state?.ready === 'complete') return state;
      await sleep(80);
    }
    return null;
  }

  async navigate(url, { waitUntil = 'load', timeout = 20000 } = {}) {
    if (typeof url !== 'string' || !url.trim()) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'navigate 需要 url');
    if (!/^(https?|file|data|about|moz-extension):/i.test(url)) throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的 URL: ${url}`);
    this.refs.clear();
    this.frameId = null;
    this.inputContext = null;
    this.loading = true;
    this.epoch += 1;
    this.backendNodes.clear();
    this.invalidateObservation();
    const wait = waitUntil === 'none' ? 'none' : waitUntil === 'domcontentloaded' || waitUntil === 'interactive' ? 'interactive' : 'complete';
    try {
      await this.bidi.send('browsingContext.navigate', { context: this.activeContext, url, wait }, Math.max(1000, timeout + 1000));
      if (wait !== 'none' && wait !== 'complete') await this.#waitReady(timeout).catch(() => null);
      this.loading = false;
      this.lastLoadAt = nowUs();
      this.lastUrl = url;
      await this.#refreshViewport();
      await sleep(40);
      return { url: await this.eval('location.href', { frameId: null }).catch(() => url), frameId: this.activeContext };
    } catch (error) {
      this.loading = false;
      if (error instanceof IpsenavError && error.code === Codes.TIMEOUT) throw error;
      throw new IpsenavError(Codes.NAVIGATION_INTERRUPTED, describeNavigationError(error, url));
    }
  }

  async reload({ waitUntil = 'load', timeout = 20000, ignoreCache = false } = {}) {
    this.refs.clear();
    this.frameId = null;
    this.inputContext = null;
    this.loading = true;
    this.epoch += 1;
    this.backendNodes.clear();
    this.invalidateObservation();
    const wait = waitUntil === 'none' ? 'none' : waitUntil === 'domcontentloaded' ? 'interactive' : 'complete';
    try {
      // geckodriver 0.37.1 尚未实现 BiDi reload 的 ignoreCache 参数，不发送该字段。
      await this.bidi.send('browsingContext.reload', { context: this.activeContext, wait }, Math.max(1000, timeout + 1000));
      if (wait !== 'complete') await this.#waitReady(timeout).catch(() => null);
      this.loading = false;
      const url = await this.eval('location.href', { frameId: null }).catch(() => null);
      if (url) this.lastUrl = url;
      await this.#refreshViewport();
      return { url };
    } catch (error) {
      this.loading = false;
      throw new IpsenavError(Codes.NAVIGATION_INTERRUPTED, `刷新失败：${String(error?.message ?? error).split('\n')[0]}`);
    }
  }

  async goBack(options = {}) {
    return this.#goHistory(-1, options);
  }

  async goForward(options = {}) {
    return this.#goHistory(1, options);
  }

  async #goHistory(delta, { timeout = 20000 } = {}) {
    this.refs.clear();
    this.frameId = null;
    this.inputContext = null;
    this.loading = true;
    this.epoch += 1;
    this.backendNodes.clear();
    this.invalidateObservation();
    try {
      await this.bidi.send('browsingContext.traverseHistory', { context: this.activeContext, delta });
      await sleep(120);
      await this.#waitReady(timeout);
      this.loading = false;
      const url = await this.eval('location.href', { frameId: null }).catch(() => this.lastUrl);
      if (url) this.lastUrl = url;
      await this.#refreshViewport();
      return { url };
    } catch (error) {
      this.loading = false;
      throw new IpsenavError(Codes.INVALID_ARGUMENT, delta < 0 ? '没有可回退的历史记录' : '没有可前进的历史记录');
    }
  }

  async setViewport({ width, height, dpr, mobile, touch, maxTouchPoints, userAgent, device, reset = false } = {}) {
    if (reset) {
      await this.bidi.send('browsingContext.setViewport', {
        context: this.activeContext,
        viewport: { width: this.baseViewport.w, height: this.baseViewport.h },
        devicePixelRatio: null,
      }).catch(() => {});
      if (this.uaOverride) {
        await this.bidi.send('emulation.setUserAgentOverride', { contexts: [this.activeContext], userAgent: '' }).catch(() => {});
      this.uaOverride = null;
      }
      this.viewportOverride = null;
      return {
        ...(await this.#refreshViewport()),
        reset: true,
        ...(this.touchCapable ? { touch: true, maxTouchPoints: FIREFOX_TOUCH_POINTS } : {}),
      };
    }
    const preset = device ? DEVICE_PRESETS[String(device).toLowerCase()] : null;
    if (device && !preset) throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知设备预设「${device}」；可用：${Object.keys(DEVICE_PRESETS).join(' / ')}`);
    const w = Math.round(Number(preset?.width ?? width));
    const h = Math.round(Number(preset?.height ?? height));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 50 || h < 50) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'viewport.set 需要 width/height（最小 50），或给 device 预设');
    const scale = Number(preset?.dpr ?? dpr ?? 1);
    const dprValue = Number.isFinite(scale) && scale > 0 ? Number(scale.toFixed(2)) : 1;
    const isMobile = Boolean(preset?.mobile ?? mobile);
    const useTouch = Boolean(preset?.touch ?? touch ?? isMobile);
    if (useTouch || isMobile) {
      if (!this.touchCapable) {
        throw new IpsenavError(
          Codes.UNSUPPORTED,
          'Firefox 不能在已启动的会话里切换触摸能力：请用 IPSENAV_FIREFOX_TOUCH=1 或 session.open 的 touch:true 新建触摸会话，再设置 width/height/dpr 或 device；需要同一会话内动态切换设备时改用 Chromium 后端',
          { fallback: 'chromium', launchOption: 'touch:true', env: 'IPSENAV_FIREFOX_TOUCH=1' },
        );
      }
      const requested = Number(preset?.maxTouchPoints ?? maxTouchPoints);
      if (Number.isFinite(requested) && requested > 0 && Math.round(requested) !== FIREFOX_TOUCH_POINTS) {
        throw new IpsenavError(
          Codes.UNSUPPORTED,
          `Firefox 触摸会话在启动时固定为 ${FIREFOX_TOUCH_POINTS} 个触点，不能在会话中改成 ${requested}；可用 Chromium 后端或重新启动会话`,
          { fallback: 'chromium', maxTouchPoints: FIREFOX_TOUCH_POINTS },
        );
      }
    }
    await this.bidi.send('browsingContext.setViewport', {
      context: this.activeContext,
      viewport: { width: w, height: h },
      devicePixelRatio: dprValue,
    });
    if (typeof userAgent === 'string' && userAgent) {
      await this.bidi.send('emulation.setUserAgentOverride', { contexts: [this.activeContext], userAgent }).catch((error) => {
        throw new IpsenavError(Codes.UNSUPPORTED, `Firefox 不支持覆盖 userAgent：${error.message}`);
      });
      this.uaOverride = userAgent;
    }
    const touchActive = this.touchCapable && useTouch;
    this.viewportOverride = {
      width: w,
      height: h,
      dpr: dprValue,
      mobile: touchActive && isMobile,
      touch: touchActive,
      ...(touchActive ? { maxTouchPoints: FIREFOX_TOUCH_POINTS } : {}),
      userAgent: this.uaOverride ?? null,
    };
    return {
      ...(await this.#refreshViewport()),
      reset: false,
      mobile: touchActive && isMobile,
      touch: touchActive,
      ...(touchActive ? { maxTouchPoints: FIREFOX_TOUCH_POINTS } : {}),
      device: preset ? String(device).toLowerCase() : null,
    };
  }

  async resolvePoint(step) {
    const target = await this.resolveFirefoxTarget({ ref: step.ref, point: step.point });
    return target;
  }

  async resolveFirefoxTarget(spec = {}) {
    if (Array.isArray(spec.point)) {
      const [x, y] = spec.point;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new IpsenavError(Codes.INVALID_ARGUMENT, '坐标必须是数字');
      this.inputContext = this.frameId ?? this.activeContext;
      return { x, y, box: null, frameId: spec.frameId ?? this.frameId ?? null, matches: 1, covered: false };
    }
    const topContext = this.activeContext;
    const targetFrame = spec.frameId !== undefined ? spec.frameId : this.frameId;
    const context = !targetFrame || targetFrame === 'top' || targetFrame === 'main' ? topContext : targetFrame;
    const frameResult = context === topContext ? null : context;

    if (spec.ref) {
      const ocr = this.ocrRefs?.get(spec.ref);
      if (ocr) return { x: ocr.x, y: ocr.y, box: ocr.box, frameId: null, matches: 1, covered: false, ref: spec.ref };
      const refEntry = this.refs.get(spec.ref);
      if (!refEntry) throw new IpsenavError(Codes.TARGET_GONE, `未知或已失效的 ref: ${spec.ref}，请重新 observe（要操作控件用 observe({level:"compact"}) 拿新 ref）`);
      const entry = this.backendNodes.get(refEntry.backendNodeId);
      if (!entry || entry.epoch !== this.epoch) throw new IpsenavError(Codes.TARGET_GONE, `ref ${spec.ref} 已失效，页面已变化，请重新 observe`);
      const measured = await this.callOnNode(entry, `(el) => {
        if (!el || !el.isConnected) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { x: r.left, y: r.top, w: r.width, h: r.height, covered: Boolean(hit && hit !== el && !el.contains(hit) && !hit.contains(el)) };
      }`);
      if (!measured) throw new IpsenavError(Codes.TARGET_GONE, `ref ${spec.ref} 已失效，节点已脱离页面`);
      this.inputContext = entry.context;
      return {
        x: measured.x + measured.w / 2,
        y: measured.y + measured.h / 2,
        box: [measured.x, measured.y, measured.w, measured.h],
        frameId: entry.context === topContext ? null : entry.context,
        matches: 1,
        covered: measured.covered,
        ref: spec.ref,
        backendNodeId: refEntry.backendNodeId,
      };
    }

    if (spec.selector) {
      const raw = await this.evalRemote(`(() => {
        const el = document.querySelector(${JSON.stringify(spec.selector)});
        if (!el) return { missing: true, count: 0 };
        const count = document.querySelectorAll(${JSON.stringify(spec.selector)}).length;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { node: el, x: r.left, y: r.top, w: r.width, h: r.height, count, covered: Boolean(hit && hit !== el && !el.contains(hit) && !hit.contains(el)) };
      })()`, { frameId: context });
      if (raw?.missing) {
        throw new IpsenavError(Codes.TARGET_NOT_FOUND, `选择器未匹配到元素: ${spec.selector}；先 observe({level:"compact"}) 确认控件存在，或改用 ref`);
      }
      if (!raw?.node?.sharedId) throw new IpsenavError(Codes.TARGET_GONE, `选择器命中的元素无法定位: ${spec.selector}`);
      const backendNodeId = this.backendIdFor(raw.node.sharedId);
      this.backendNodes.set(backendNodeId, { sharedId: raw.node.sharedId, context, epoch: this.epoch, tag: null });
      this.inputContext = context;
      return {
        x: raw.x + raw.w / 2,
        y: raw.y + raw.h / 2,
        box: [raw.x, raw.y, raw.w, raw.h],
        frameId: frameResult,
        matches: raw.count ?? 1,
        covered: Boolean(raw.covered),
        backendNodeId,
        sharedId: raw.node.sharedId,
        context,
      };
    }

    if (spec.role || spec.name) {
      const wanted = String(spec.name ?? '').trim();
      const rows = await collectFirefoxCandidates(this, context);
      const matches = [];
      for (const row of rows) {
        if (!row.sharedId) continue;
        let role = row.computedRole ?? row.role;
        let name = row.computedLabel ?? row.name;
        if (!row.computedRole) {
          try {
            role = (await this.http('GET', `/element/${encodeURIComponent(row.sharedId)}/computedrole`, undefined, 5000)).value ?? role;
            name = (await this.http('GET', `/element/${encodeURIComponent(row.sharedId)}/computedlabel`, undefined, 5000)).value ?? name;
          } catch {
            // 用启发式值
          }
        }
        if (spec.role && role !== spec.role) continue;
        if (wanted && !String(name ?? '').includes(wanted)) continue;
        matches.push({ ...row, role, name });
      }
      if (matches.length === 0) {
        throw new IpsenavError(Codes.TARGET_NOT_FOUND, `找不到 ${spec.role ?? '*'}「${spec.name ?? ''}」；先 observe({level:"compact"}) 看可点的 role/name，再按 ref 点`);
      }
      if (spec.strict && matches.length > 1) {
        throw new IpsenavError(Codes.TARGET_AMBIGUOUS, `匹配到 ${matches.length} 个 ${spec.role ?? '*'}「${spec.name}」；先 observe({level:"compact"}) 用 ref 点，或加 selector / strict:false`, {
          candidates: matches.slice(0, 5).map((node) => ({ role: node.role, name: node.name })),
        });
      }
      const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'textbox']);
      const preferred = matches.find((node) => INTERACTIVE_ROLES.has(node.role)) ?? matches[0];
      const backendNodeId = this.backendIdFor(preferred.sharedId);
      const entry = { sharedId: preferred.sharedId, context, epoch: this.epoch };
      this.backendNodes.set(backendNodeId, entry);
      const measured = await this.callOnNode(entry, `(el) => {
        if (!el || !el.isConnected) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { x: r.left, y: r.top, w: r.width, h: r.height, covered: Boolean(hit && hit !== el && !el.contains(hit) && !hit.contains(el)) };
      }`);
      if (!measured) throw new IpsenavError(Codes.TARGET_GONE, '目标在定位时消失，请重新 observe');
      this.inputContext = context;
      return {
        x: measured.x + measured.w / 2,
        y: measured.y + measured.h / 2,
        box: [measured.x, measured.y, measured.w, measured.h],
        frameId: frameResult,
        matches: matches.length,
        covered: measured.covered,
        backendNodeId,
        sharedId: preferred.sharedId,
        context,
      };
    }

    if (spec.text) {
      const measured = await this.evalRemote(`(() => {
        const wanted = ${JSON.stringify(String(spec.text))};
        const compact = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
        const label = (el) => compact(el.innerText || '') || compact(el.value || '') || compact(el.getAttribute('aria-label') || '') || compact(el.getAttribute('title') || '');
        const CONTROL_ROLES = new Set(['button','link','checkbox','radio','switch','tab','menuitem','option','combobox','textbox']);
        const isControl = (el) => {
          const tag = el.tagName.toLowerCase();
          if (['button','a','input','select','textarea','summary','label','option'].includes(tag)) return true;
          if (CONTROL_ROLES.has((el.getAttribute('role') || '').toLowerCase())) return true;
          return el.hasAttribute('onclick') || el.hasAttribute('tabindex') || el.isContentEditable === true;
        };
        const controlOf = (el) => {
          let current = el;
          for (let depth = 0; depth < 3 && current && current !== document.body; depth += 1, current = current.parentElement) if (isControl(current)) return current;
          return null;
        };
        const candidates = [...document.querySelectorAll('body *')].filter((el) => {
          if (['SCRIPT','STYLE','NOSCRIPT'].includes(el.tagName)) return false;
          if (!label(el).includes(wanted)) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        if (candidates.length === 0) return null;
        const controls = [];
        const seen = new Set();
        for (const el of candidates) {
          const control = controlOf(el);
          if (control && !seen.has(control)) { seen.add(control); controls.push(control); }
        }
        const loose = candidates.filter((el) => !controlOf(el) && !candidates.some((other) => other !== el && el.contains(other)));
        const pool = controls.length > 0 ? controls : loose.length > 0 ? loose : candidates;
        const targetCount = new Set([...controls, ...loose]).size;
        const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
        pool.sort((a, b) => Number(compact(label(b)) === wanted) - Number(compact(label(a)) === wanted) || area(a) - area(b));
        const el = pool[0];
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          node: el,
          x: r.left,
          y: r.top,
          w: r.width,
          h: r.height,
          matches: Math.max(1, targetCount),
          interactive: controls.length > 0,
          covered: Boolean(hit && hit !== el && !el.contains(hit) && !hit.contains(el)),
          tag: el.tagName.toLowerCase(),
        };
      })()`, { frameId: context });
      if (!measured) throw new IpsenavError(Codes.TARGET_NOT_FOUND, `页面里找不到可见文本「${spec.text}」；先 observe({level:"compact"}) 拿 ref 更稳`);
      let sharedId = measured.node?.sharedId ?? null;
      let backendNodeId = null;
      if (sharedId) {
        backendNodeId = this.backendIdFor(sharedId);
        this.backendNodes.set(backendNodeId, { sharedId, context, epoch: this.epoch, tag: measured.tag });
      }
      this.inputContext = context;
      return {
        x: measured.x + measured.w / 2,
        y: measured.y + measured.h / 2,
        box: [measured.x, measured.y, measured.w, measured.h],
        frameId: frameResult,
        matches: measured.matches ?? 1,
        covered: Boolean(measured.covered),
        interactive: measured.interactive === true,
        tag: measured.tag,
        ...(sharedId ? { sharedId, backendNodeId, context } : {}),
      };
    }

    if (Number.isFinite(spec.x) && Number.isFinite(spec.y)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, '坐标点击请写成 point:[x,y]（不是 x/y）；或改用 ref / selector / role+name / text');
    }
    throw new IpsenavError(Codes.INVALID_ARGUMENT, '需要 ref / selector / role+name / text / point');
  }

  async waitFor({ selector, text, url, expression, networkIdle, timeout = 10000, interval = 100, idleMs = 500 } = {}) {
    const startedAt = nowUs();
    if (networkIdle) {
      const waited = await waitNetworkIdle(this, { timeout, idleMs });
      if (waited < 0) throw new IpsenavError(Codes.TIMEOUT, `等待网络空闲超时（${timeout}ms）`);
      return waited;
    }
    const deadline = startedAt + timeout * 1000;
    while (nowUs() < deadline) {
      try {
        if (selector) {
          if (await this.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)) return nowUs() - startedAt;
        } else if (text) {
          if (await this.eval(`document.body ? document.body.innerText.includes(${JSON.stringify(text)}) : false`)) return nowUs() - startedAt;
        } else if (url) {
          if (await this.eval(`location.href.includes(${JSON.stringify(url)})`)) return nowUs() - startedAt;
        } else if (expression) {
          if (await this.eval(`Boolean(${expression})`)) return nowUs() - startedAt;
        } else {
          throw new IpsenavError(Codes.INVALID_ARGUMENT, 'waitFor 需要 selector/text/url/expression');
        }
      } catch (error) {
        if (error instanceof IpsenavError && error.code === Codes.INVALID_ARGUMENT) throw error;
      }
      await sleep(interval);
    }
    throw new IpsenavError(Codes.TIMEOUT, `waitFor 超时（${timeout}ms）`);
  }

  async act(steps, options) {
    const recovery = await this.ensureAlive();
    if (recovery) return lostActResult(recovery);
    try {
      return await runSteps(this, steps, options);
    } finally {
      this.invalidateObservation();
    }
  }

  invalidateObservation() {
    this.observationIndex = null;
    this.ocrCache.clear();
    this.ocrRefs.clear();
  }

  async mutationVersion() {
    return -1;
  }

  async flush() {
    await this.input.flush();
    await this.eval('void 0');
  }

  async capturePageIndex(meta) {
    const index = await captureFirefoxIndex(this, meta);
    this.observationIndex = index;
    return index;
  }

  async markOcclusion(nodes) {
    return markFirefoxOcclusion(this, nodes);
  }

  async observe(options = {}) {
    const recovery = await this.ensureAlive();
    const result = await observe(this, options);
    if (recovery) result.recovered = this.lastRecovery;
    return result;
  }

  async state() {
    const recovery = await this.ensureAlive();
    const page = await this.eval('({ url: location.href, title: document.title, readyState: document.readyState })').catch(() => null);
    const tabs = await this.listTabs().catch(() => []);
    const result = {
      mode: this.mode,
      engine: 'firefox',
      browser: this.browser,
      alive: this.alive,
      profile: this.profile ?? null,
      recovered: this.lastRecovery ?? null,
      frame: this.frameId,
      scripts: this.listInitScripts(),
      extensions: (this.extensions ?? []).map((item) => ({ path: item.dir ?? item.path ?? null, source: item.source ?? null, id: item.id ?? null })),
      url: page?.url ?? null,
      title: page?.title ?? null,
      tabs,
      loading: this.loading || page?.readyState !== 'complete',
      dialogs: this.dialogs.slice(-5).map((dialog) => ({ type: dialog.type, message: dialog.message })),
      downloads: this.downloads.slice(-5).map((item) => ({ id: item.guid, filename: item.filename, state: item.state, receivedBytes: item.receivedBytes, totalBytes: item.totalBytes })),
      permissions: [],
      recording: this.recordStatus(),
      console: this.consoleLogs.slice(-20),
      errors: this.pageErrors.slice(-10),
      logs: this.logEntries.slice(-5),
      counts: { ...this.counters },
    };
    if (recovery) result.recovered = this.lastRecovery;
    return result;
  }

  async extract(spec = {}) {
    const recovery = await this.ensureAlive();
    const result = await extract(this, spec);
    if (recovery) result.recovered = this.lastRecovery;
    return result;
  }

  async devtools({ action = 'summary', source, level, limit = 20 } = {}) {
    await this.ensureAlive();
    const cap = Math.min(200, Math.max(1, Number(limit) || 20));
    if (action === 'clear') {
      this.consoleLogs = [];
      this.logEntries = [];
      this.failedRequests = [];
      this.pendingRequests.clear();
      this.pageErrors = [];
      this.counters = emptyCounters();
      return { cleared: true, counts: emptyCounters() };
    }
    const counts = { ...this.counters };
    if (action === 'console') return { console: this.consoleLogs.slice(-cap), errors: this.pageErrors.slice(-cap), counts };
    if (action === 'logs') {
      let logs = this.logEntries;
      if (source) logs = logs.filter((entry) => entry.source === source);
      if (level) logs = logs.filter((entry) => entry.level === level);
      return { logs: logs.slice(-cap), counts };
    }
    if (action === 'network') {
      return { failed: this.failedRequests.slice(-cap), pending: [...this.pendingRequests.values()].slice(0, cap), counts };
    }
    const brief = Math.min(cap, 5);
    return { counts, console: this.consoleLogs.slice(-brief), logs: this.logEntries.slice(-brief), failed: this.failedRequests.slice(-brief), pending: this.pendingRequests.size };
  }

  async enableDownloads(dir) {
    this.downloadDir = dir ?? path.join(STATE_DIR, 'downloads');
    await mkdir(this.downloadDir, { recursive: true });
    await this.bidi.send('browser.setDownloadBehavior', {
      downloadBehavior: { type: 'allowed', destinationFolder: this.downloadDir },
    });
    return this.downloadDir;
  }

  async waitForDownload({ timeout = 20000 } = {}) {
    if (!this.downloadDir) await this.enableDownloads();
    const startedAt = nowUs();
    while (nowUs() - startedAt < timeout * 1000) {
      const latest = this.downloads.at(-1);
      if (latest?.state === 'completed') {
        const file = latest.filepath ?? path.join(this.downloadDir, latest.filename);
        const info = await stat(file).catch(() => null);
        const bytes = info?.size ?? latest.totalBytes ?? latest.receivedBytes ?? 0;
        latest.receivedBytes = bytes;
        latest.totalBytes = bytes;
        return { filename: latest.filename, path: file, bytes, url: latest.url };
      }
      if (latest?.state === 'canceled') throw new IpsenavError(Codes.CONTAINER_ERROR, `下载被取消: ${latest.filename}`);
      await sleep(100);
    }
    throw new IpsenavError(Codes.TIMEOUT, `等待下载超时（${timeout}ms）`);
  }

  async listTabs() {
    const tree = await this.bidi.send('browsingContext.getTree', { maxDepth: 0 });
    const tabs = [];
    for (const item of tree.contexts ?? []) {
      if (!item.parent) {
        const meta = this.contexts.get(item.context);
        let title = meta?.title ?? '';
        let url = item.url ?? meta?.url ?? '';
        try {
          const evaluated = await this.bidi.send('script.evaluate', {
            expression: '({ title: document.title, url: location.href })',
            target: { context: item.context },
            awaitPromise: true,
            resultOwnership: 'none',
          }, 5000);
          const value = deserialize(evaluated.result);
          if (value?.title !== undefined) title = value.title;
          if (value?.url) url = value.url;
          this.contexts.set(item.context, { title, url });
        } catch {
          // 标签可能正在关闭或导航
        }
        tabs.push({
          targetId: item.context,
          title,
          url,
          active: item.context === this.activeContext,
        });
      }
    }
    return tabs;
  }

  async openTab(url = 'about:blank') {
    const created = await this.bidi.send('browsingContext.create', { type: 'tab' });
    const targetId = created.context;
    this.contexts.set(targetId, { url: 'about:blank', title: '' });
    await this.switchTab(targetId);
    if (url && url !== 'about:blank') await this.navigate(url);
    return { targetId, url };
  }

  async switchTab(targetId) {
    const tree = await this.bidi.send('browsingContext.getTree', { maxDepth: 0 });
    if (!tree.contexts?.some((item) => item.context === targetId)) throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知标签: ${targetId}`);
    await this.bidi.send('browsingContext.activate', { context: targetId }).catch(() => {});
    this.activeContext = targetId;
    this.targetId = targetId;
    this.refs.clear();
    this.pendingDialog = null;
    this.loading = false;
    this.frameId = null;
    this.inputContext = null;
    this.epoch += 1;
    this.backendNodes.clear();
    this.invalidateObservation();
    await this.#refreshViewport().catch(() => {});
    const url = await this.eval('location.href', { frameId: null }).catch(() => null);
    if (url) this.lastUrl = url;
    return { targetId, url };
  }

  async closeTab(targetId = this.activeContext) {
    await this.bidi.send('browsingContext.close', { context: targetId });
    this.contexts.delete(targetId);
    if (targetId !== this.activeContext) return { closed: targetId };
    const remaining = (await this.bidi.send('browsingContext.getTree', { maxDepth: 0 })).contexts?.filter((item) => !item.parent) ?? [];
    const next = remaining.find((item) => item.context !== targetId);
    if (next) {
      await this.switchTab(next.context);
      return { closed: targetId, active: next.context };
    }
    const created = await this.bidi.send('browsingContext.create', { type: 'tab' });
    this.contexts.set(created.context, { url: 'about:blank', title: '' });
    await this.switchTab(created.context);
    return { closed: targetId, active: created.context };
  }

  async screenshot(options = {}) {
    return (await this.capture(options)).buffer;
  }

  async capture({ format = 'png', quality = undefined, fullPage = false, clip = undefined, selector = undefined, scale = undefined } = {}) {
    if (format !== 'png' && format !== 'jpeg') throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的截图格式: ${format}（png / jpeg）`);
    if (quality !== undefined && (!Number.isFinite(Number(quality)) || Number(quality) < 0 || Number(quality) > 100)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `quality 超出范围：${quality}（0–100）`);
    }
    if (scale !== undefined && Number(scale) !== 1) throw new IpsenavError(Codes.UNSUPPORTED, 'Firefox BiDi 截图不支持额外 scale；请通过视口 DPR 控制像素密度');
    let rect = null;
    let clamped = false;
    let contentSize = null;
    let origin = 'viewport';
    if (selector) {
      if (typeof selector !== 'string' || !selector.trim()) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'selector 必须是非空字符串');
      const measure = "(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (!el) return null; el.scrollIntoView({block:'center',inline:'center'}); const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()";
      const first = await this.eval(measure);
      if (!first) throw new IpsenavError(Codes.TARGET_NOT_FOUND, `选择器未匹配到元素: ${selector}`);
      await sleep(80);
      const measured = await this.eval(measure);
      if (!measured) throw new IpsenavError(Codes.TARGET_GONE, `元素在截图前消失了: ${selector}`);
      if (!(measured.width > 0) || !(measured.height > 0)) throw new IpsenavError(Codes.INVALID_ARGUMENT, `元素没有可见尺寸（${measured.width}×${measured.height}）: ${selector}`);
      rect = normalizeClip(measured);
      origin = 'document';
    } else if (clip) {
      rect = normalizeClip(clip);
      origin = 'document';
    } else if (fullPage) {
      const metrics = await this.eval(`(() => { const d = document.documentElement; const b = document.body; return { width: Math.max(d?.scrollWidth ?? 0, b?.scrollWidth ?? 0, d?.clientWidth ?? 0, innerWidth), height: Math.max(d?.scrollHeight ?? 0, b?.scrollHeight ?? 0, d?.clientHeight ?? 0, innerHeight) }; })()`);
      const contentWidth = Math.max(1, Math.ceil(Number(metrics?.width) || this.viewport.w));
      const contentHeight = Math.max(1, Math.ceil(Number(metrics?.height) || this.viewport.h));
      const width = Math.min(contentWidth, MAX_CAPTURE_SIDE);
      const height = Math.min(contentHeight, MAX_CAPTURE_SIDE, Math.floor(MAX_CAPTURE_PIXELS / width));
      clamped = width < contentWidth || height < contentHeight;
      contentSize = { width: contentWidth, height: contentHeight };
      origin = 'document';
      if (clamped) rect = { x: 0, y: 0, width, height };
    }
    if (rect && (rect.width > MAX_CAPTURE_SIDE || rect.height > MAX_CAPTURE_SIDE || rect.width * rect.height > MAX_CAPTURE_PIXELS)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `clip 超出截图上限（单边 ${MAX_CAPTURE_SIDE}px，总面积 ${MAX_CAPTURE_PIXELS}px）`);
    }
    const params = { context: this.frameId ?? this.activeContext, origin };
    if (format === 'jpeg') params.format = { type: 'image/jpeg', ...(quality !== undefined ? { quality: Math.max(0.01, Number(quality) / 100) } : {}) };
    else params.format = { type: 'image/png' };
    if (rect) params.clip = { type: 'box', x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    const result = await this.bidi.send('browsingContext.captureScreenshot', params, 60000);
    const buffer = Buffer.from(result.data, 'base64');
    const size = imageSize(buffer);
    if (rect && size) {
      const dpr = this.viewport?.dpr ?? 1;
      const expectedWidth = Math.max(1, Math.round(rect.width * dpr));
      const expectedHeight = Math.max(1, Math.round(rect.height * dpr));
      const vpWidth = Math.max(1, Math.round(this.viewport.w * dpr));
      const vpHeight = Math.max(1, Math.round(this.viewport.h * dpr));
      const viewportLike = Math.abs(size.width - vpWidth) <= 2 && Math.abs(size.height - vpHeight) <= 2;
      const expectedDiffers = Math.abs(expectedWidth - vpWidth) > vpWidth * 0.25 || Math.abs(expectedHeight - vpHeight) > vpHeight * 0.25;
      if (viewportLike && expectedDiffers) {
        throw new IpsenavError(Codes.CONTAINER_ERROR, `Firefox 对过大裁剪返回了视口大小的截图（请求 ${expectedWidth}×${expectedHeight}，实际 ${size.width}×${size.height}）`);
      }
    }
    return {
      buffer,
      clip: rect ? { ...rect, scale: 1 } : null,
      clamped,
      contentSize,
    };
  }

  async recordStart(options = {}) {
    if (this.recorder?.state === 'recording') throw new IpsenavError(Codes.INVALID_ARGUMENT, '已经在录屏：先 record.stop');
    const fps = Math.max(1, Math.min(30, Math.trunc(Number(options.fps ?? 10))));
    const maxMs = Math.max(200, Math.min(600000, Math.trunc(Number(options.maxMs ?? 120000))));
    await mkdir(TMP_DIR, { recursive: true });
    const dir = path.join(TMP_DIR, `ffrec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`);
    await mkdir(dir, { recursive: true });
    const vp = this.viewport ?? { w: this.width, h: this.height };
    const started = await this.bidi.send('browsingContext.startScreencast', {
      context: this.frameId ?? this.activeContext,
      destinationFolder: dir,
      mimeType: 'video/webm',
      video: { frameRate: fps, width: Math.max(1, Math.round(vp.w)), height: Math.max(1, Math.round(vp.h)) },
    });
    this.recorder = { state: 'recording', dir, screencast: started.screencast, startedAt: Date.now(), fps, maxMs, autoStopped: false, timer: null, result: null, width: Math.round(vp.w), height: Math.round(vp.h) };
    this.recorder.timer = setTimeout(() => {
      this.recorder.autoStopped = true;
      void this.#finishRecording().catch(() => {});
    }, maxMs);
    this.recorder.timer.unref?.();
    return this.recordStatus();
  }

  recordStatus() {
    const rec = this.recorder;
    if (!rec) return { recording: false, state: 'idle' };
    const running = rec.state === 'recording';
    return {
      recording: running,
      state: rec.state,
      startedAt: new Date(rec.startedAt).toISOString(),
      frames: rec.result?.frames ?? 0,
      dropped: 0,
      durationMs: running ? Date.now() - rec.startedAt : rec.result?.durationMs ?? 0,
      width: rec.width,
      height: rec.height,
      fps: rec.fps,
      maxMs: rec.maxMs,
      ...(rec.result ? { finished: { bytes: rec.result.bytes, frames: rec.result.frames, durationMs: rec.result.durationMs } } : {}),
    };
  }

  async #finishRecording() {
    const rec = this.recorder;
    if (!rec) throw new IpsenavError(Codes.INVALID_ARGUMENT, '没有在录屏（先 record.start）');
    if (rec.state === 'stopped') return rec.result;
    if (rec.finalizing) return rec.finalizing;
    rec.state = 'stopping';
    if (rec.timer) clearTimeout(rec.timer);
    rec.finalizing = (async () => {
      const stopped = await this.bidi.send('browsingContext.stopScreencast', { screencast: rec.screencast }, 30000);
      const file = stopped?.path;
      if (!file || !existsSync(file)) throw new IpsenavError(Codes.CONTAINER_ERROR, 'Firefox 录屏结束但没有生成文件');
      const buffer = await readFile(file);
      const elapsedMs = Date.now() - rec.startedAt;
      rec.result = {
        buffer,
        bytes: buffer.length,
        chunks: 0,
        frames: 0,
        keyframes: 0,
        dropped: 0,
        durationMs: elapsedMs,
        elapsedMs,
        width: rec.width,
        height: rec.height,
        fps: rec.fps,
        autoStopped: rec.autoStopped,
        encoder: 'firefox-native-screencast',
      };
      rec.state = 'stopped';
      await rm(rec.dir, { recursive: true, force: true }).catch(() => {});
      return rec.result;
    })();
    return rec.finalizing;
  }

  async recordStop() {
    if (!this.recorder) throw new IpsenavError(Codes.INVALID_ARGUMENT, '没有在录屏（先 record.start）');
    return this.#finishRecording();
  }

  async checkpoint() {
    if (this.pendingDialog) return { url: null, blocked: true, dialog: this.pendingDialog.type, dialogs: this.dialogs.length };
    const page = await this.eval('({ url: location.href, ready: document.readyState })', { frameId: null, timeoutMs: 600 }).catch(() => null);
    return {
      url: page?.url,
      ready: page?.ready,
      loading: this.loading,
      navigations: this.navigations,
      dialogs: this.dialogs.length,
      focused: await this.eval('document.hasFocus()', { frameId: null, timeoutMs: 600 }).catch(() => null),
      ...(page ? {} : { blocked: true }),
    };
  }

  async checkpointSafe() {
    try {
      return await this.checkpoint();
    } catch (error) {
      return { error: error.message };
    }
  }

  async handleDialog({ accept = true, promptText } = {}) {
    const params = { context: this.activeContext, accept };
    if (promptText !== undefined) params.userText = String(promptText);
    await this.bidi.send('browsingContext.handleUserPrompt', params);
    this.pendingDialog = null;
    return { accepted: accept, promptText };
  }

  async uploadFiles(target, files) {
    if (!Array.isArray(files) || files.length === 0) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'upload 需要 files: [绝对路径]');
    for (const file of files) if (!existsSync(file)) throw new IpsenavError(Codes.INVALID_ARGUMENT, `文件不存在: ${file}`);
    const absolute = files.map((file) => path.resolve(file));
    let entry = null;
    let context = this.inputContext ?? this.frameId ?? this.activeContext;
    if (target.ref) {
      const refEntry = this.refs.get(target.ref);
      if (!refEntry) throw new IpsenavError(Codes.TARGET_GONE, `未知或已失效的 ref: ${target.ref}`);
      entry = this.backendNodes.get(refEntry.backendNodeId);
      if (!entry || entry.epoch !== this.epoch) throw new IpsenavError(Codes.TARGET_GONE, `ref ${target.ref} 已失效，请重新 observe`);
      context = entry.context;
    } else if (target.selector) {
      const raw = await this.evalRemote(`document.querySelector(${JSON.stringify(target.selector)})`, { frameId: context });
      if (!raw?.sharedId) throw new IpsenavError(Codes.TARGET_GONE, `选择器未匹配到元素: ${target.selector}`);
      entry = { sharedId: raw.sharedId, context };
    } else {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'upload 需要 ref 或 selector');
    }
    await this.bidi.send('input.setFiles', { context, element: { sharedId: entry.sharedId }, files: absolute });
    return target.ref ? { files: files.length, ref: target.ref } : { files: files.length, selector: target.selector };
  }

  async listExtensions() {
    return this.extensions.map((item) => ({ ...item }));
  }

  async installExtension(spec) {
    if (typeof spec !== 'string' || !spec.trim()) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'extensions.install 需要本地 XPI 或扩展目录路径');
    if (/^https?:|^[a-p]{32}$/i.test(spec)) {
      throw new IpsenavError(Codes.UNSUPPORTED, 'Firefox 后端只安装本地已签名的 XPI 或临时未打包目录；不支持 Chrome Web Store ID 或 URL');
    }
    const abs = path.resolve(spec);
    if (!existsSync(abs)) throw new IpsenavError(Codes.INVALID_ARGUMENT, `扩展路径不存在: ${abs}`);
    if (/\.crx$/i.test(abs)) {
      throw new IpsenavError(
        Codes.UNSUPPORTED,
        'Firefox 不能直接安装 Chrome CRX；请使用 Firefox 原生 WebExtension（已签名 XPI 或本地未打包目录），或改用 Chromium 后端加载该 CRX',
        { fallback: 'chromium', alternatives: ['firefox-webextension', 'chromium'] },
      );
    }
    const info = await stat(abs);
    const permanent = this.profile?.persistent === true && info.isFile();
    const extensionData = info.isDirectory() ? { type: 'path', path: abs } : { type: 'archivePath', path: abs };
    const installed = await this.bidi.send('webExtension.install', { extensionData, ...(permanent ? { 'moz:permanent': true } : {}) });
    const item = { id: installed.extension ?? installed.id ?? path.basename(abs), dir: abs, path: abs, source: info.isFile() ? 'xpi' : 'directory', permanent };
    this.extensions.push(item);
    return { ...item, extension: item.id, installed: true };
  }

  async uninstallExtension(id) {
    await this.bidi.send('webExtension.uninstall', { extension: id });
    this.extensions = this.extensions.filter((item) => item.id !== id);
    return { uninstalled: id };
  }

  health() {
    return {
      alive: this.alive,
      engine: 'firefox',
      ...(this.lostReason ? { lostReason: this.lostReason } : {}),
    };
  }

  async ensureAlive() {
    if (this.alive) return null;
    if (this.closed) throw new IpsenavError(Codes.SESSION_LOST, 'Firefox 会话已经关闭');
    if (!this.recoverEnabled) throw new IpsenavError(Codes.SESSION_LOST, this.lostReason ?? 'Firefox 会话已中断');
    if (this.recovering) return this.recovering;
    this.recovering = this.recover().finally(() => {
      this.recovering = null;
    });
    return this.recovering;
  }

  async recover({ url } = {}) {
    if (this.closed) throw new IpsenavError(Codes.SESSION_LOST, 'Firefox 会话已经关闭');
    const startedAt = Date.now();
    const previousReason = this.lostReason ?? 'bidi-closed';
    const resumeUrl = url ?? this.lastUrl;
    let resumeError = null;
    try {
      const old = this.chrome;
      this.bidi = null;
      this.lost = false;
      await old.close().catch(() => {});
      const opts = this.launchOptions;
      const chrome = await launchFirefox({
        firefoxPath: opts.resolved.firefoxPath,
        driverPath: opts.resolved.driverPath,
        mode: opts.mode,
        headless: opts.mode === 'headless',
        width: opts.width,
        height: opts.height,
        profile: opts.profile,
        reuseProfileDir: opts.reuseProfileDir,
        keepProfile: opts.keepProfile,
        prefs: {
          ...(opts.touch ? TOUCH_PREFS : {}),
          ...(opts.incognito ? { 'browser.privatebrowsing.autostart': true } : {}),
        },
      });
      this.chrome = chrome;
      this.bidi = chrome.bidi;
      this.http = chrome.http;
      this.capabilities = chrome.capabilities;
      this.browser = chrome.browser;
      this.profile = chrome.profile;
      this.lost = false;
      this.lostReason = null;
      this.refs.clear();
      this.frameId = null;
      this.inputContext = null;
      this.inactive = null;
      await this.#init();
      if (resumeUrl && resumeUrl !== 'about:blank') {
        try {
          await this.navigate(resumeUrl);
        } catch (error) {
          resumeError = error.message;
        }
      }
      this.recoveries += 1;
      this.lastRecovery = {
        at: Date.now(),
        reason: previousReason,
        recovered: true,
        resumeUrl,
        ...(resumeError ? { resumeError } : {}),
        durationMs: Date.now() - startedAt,
      };
      return { ...this.lastRecovery, attempts: [{ recovered: true, url: resumeUrl }] };
    } catch (error) {
      this.lost = true;
      this.lostReason = error.message;
      throw new IpsenavError(Codes.SESSION_LOST, `Firefox 恢复失败：${error.message}`);
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.recorder?.state === 'recording') {
        this.recorder.autoStopped = false;
        await this.#finishRecording().catch(() => {});
      } else if (this.recorder?.finalizing) {
        await this.recorder.finalizing.catch(() => {});
      }
      await this.input.release().catch(() => {});
      await this.chrome?.close().catch(() => {});
    } finally {
      this.bidi = null;
    }
  }
}
