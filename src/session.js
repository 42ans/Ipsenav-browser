/**
 * 会话：一个隔离的浏览器实例 + 一个页面 target。
 * act / observe / state 是它唯一对外的三个动作面（对应契约里的工具）。
 */

import path from 'node:path';
import { CDP } from './cdp.js';
import { launchChrome } from './chrome.js';
import { resolveBrowser } from './engine.js';
import { prepareExtension, prepareExtensions, readManifest, extensionPages } from './extensions.js';
import { CDPInput } from './input-cdp.js';
import { runSteps } from './actions.js';
import { observe } from './observe.js';
import { extract } from './extract.js';
import { getState, waitNetworkIdle } from './state.js';
import { Recorder } from './record.js';
import { IpsenavError, Codes } from './errors.js';
import { WORLD_NAME } from './identity.js';
import { describeStats, nowUs, sleep } from './util.js';

/** 把 CDP 的 net::ERR_* 翻成一句人话，让调用方知道是网络问题而不是选择器问题。 */
const NAVIGATION_HINTS = {
  'net::ERR_CONNECTION_REFUSED': '连接被拒绝，目标端口没有服务',
  'net::ERR_CONNECTION_TIMED_OUT': '连接超时，目标可能被网络拦截',
  'net::ERR_CONNECTION_RESET': '连接被重置，可能被网络拦截',
  'net::ERR_NAME_NOT_RESOLVED': '域名解析失败（DNS）',
  'net::ERR_INTERNET_DISCONNECTED': '本机网络已断开',
  'net::ERR_ADDRESS_UNREACHABLE': '地址不可达',
  'net::ERR_CERT_AUTHORITY_INVALID': '证书不受信任',
  'net::ERR_SSL_PROTOCOL_ERROR': 'TLS 握手失败',
  'net::ERR_ABORTED': '导航被中止（常见于下载或跳转）',
  'net::ERR_HTTP2_PROTOCOL_ERROR': 'HTTP/2 协议错误',
};

function describeNavigationError(errorText, url) {
  const hint = NAVIGATION_HINTS[errorText];
  return hint ? `导航失败：${errorText}（${hint}）：${url}` : `导航失败：${errorText}`;
}

/**
 * 移动端设备预设：只给几何与输入特性（视口 / DPR / touch）。
 *
 * 故意不带 UA：UA 覆盖会与 Client Hints（sec-ch-ua*）打架，半套移动端指纹比不换更假。
 * 服务端也要看到移动端时，再显式传 userAgent，自己承担一致性。
 */
const DEVICE_PRESETS = {
  'iphone-13': { width: 390, height: 844, dpr: 3, mobile: true, touch: true, maxTouchPoints: 5 },
  'iphone-se': { width: 375, height: 667, dpr: 2, mobile: true, touch: true, maxTouchPoints: 5 },
  'pixel-5': { width: 393, height: 851, dpr: 2.75, mobile: true, touch: true, maxTouchPoints: 5 },
  'ipad-mini': { width: 768, height: 1024, dpr: 2, mobile: true, touch: true, maxTouchPoints: 5 },
};

const emptyCounters = () => ({ consoleErrors: 0, pageErrors: 0, cspViolations: 0, networkFailures: 0 });

/** 整页截图的硬上限：单边 16384 px、总面积 64M px（再大 Chrome 会直接失败）。 */
const MAX_CAPTURE_SIDE = 16384;
const MAX_CAPTURE_PIXELS = 64_000_000;

/** 裁切参数归一化：文档坐标，宽高必须为正；数组 [x, y, width, height] 是对象写法的语法糖。 */
function normalizeClip(clip) {
  const source = Array.isArray(clip)
    ? { x: clip[0], y: clip[1], width: clip[2], height: clip[3] }
    : clip;
  const numbers = ['x', 'y', 'width', 'height'].map((key) => Number(source?.[key]));
  if (!numbers.every((value) => Number.isFinite(value))) {
    throw new IpsenavError(
      Codes.INVALID_ARGUMENT,
      'clip 需要 {x, y, width, height} 或 [x, y, width, height]（文档坐标，CSS 像素）',
    );
  }
  const [x, y, width, height] = numbers;
  if (width <= 0 || height <= 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `clip 的宽高必须大于 0（${width}×${height}）`);
  }
  return {
    x,
    y,
    width,
    height,
    ...(Number(source.scale) > 0 ? { scale: Number(source.scale) } : {}),
  };
}

/**
 * 活动标签的 CDP page session 被关掉时 Chrome 返回的几种报错文本
 * （扩展工具栏弹窗失焦自动关闭、用户从浏览器 UI 关标签等）。
 */
const TARGET_CLOSED = /Session with given id not found|No target with given id|Target closed|Cannot find context with specified id/i;

/**
 * 崩溃恢复后 act 的返回：形状对齐 runSteps 的"步骤前失败"（DIALOG_BLOCKING），
 * 但明确标出 executed: 0 —— 这一步没跑，调用方可以安全地原样重发。
 */
function lostActResult(info) {
  const target = info.profile?.name ? `在 profile "${info.profile.name}" 上` : '在原来的一次性会话里';
  const where = info.resumeUrl && info.resumeUrl !== 'about:blank' ? `并回到 ${info.resumeUrl}` : '';
  const error = {
    ok: false,
    code: Codes.SESSION_LOST,
    step: 0,
    message: `浏览器在步骤执行前中断；已${target}重启${where}；步骤未执行（executed: 0），可直接重发同样的步骤`,
    recoverable: true,
    recovered: true,
    scope: info.scope ?? 'browser',
    resumeUrl: info.resumeUrl,
    attempts: info.attempts,
    durationMs: info.durationMs,
    ...(info.resumeError ? { resumeError: info.resumeError } : {}),
    ...(info.profile?.name ? { profile: info.profile.name } : {}),
  };
  return {
    ok: false,
    executed: 0,
    steps: [],
    error,
    durationMs: 0,
    timing: { events: 0, deviationMs: describeStats([]) },
  };
}

export class Session {
  /**
   * @param {{headless?: boolean, width?: number, height?: number, chromePath?: string, recover?: boolean}} [options]
   */
  static async open(options = {}) {
    const resolved = options.chromePath ? null : await resolveBrowser({ browserMode: options.browserMode });
    if (!options.chromePath && resolved?.engine === 'firefox') {
      const { FirefoxSession } = await import('./firefox/session.js');
      return FirefoxSession.open({ ...options, resolved });
    }
    const chromePath = options.chromePath ?? resolved?.path;
    const chromeVersion = options.chromeVersion ?? resolved?.version ?? undefined;
    const preparedExtensions = options.extensions?.length
      ? await prepareExtensions(options.extensions, {
          allowUntrusted: options.allowUntrustedExtensions,
          chromeVersion,
        })
      : [];
    const chrome = await launchChrome({
      ...options,
      chromePath,
      extensions: preparedExtensions.map((item) => item.dir),
      extensionRuntime: options.extensionRuntime,
    });
    const session = new Session({
      chrome,
      ...options,
      extensions: preparedExtensions,
      chromeVersion,
      launchOptions: {
        // 恢复时按"这次真正跑起来的样子"重启：显式 mode 钉住，避免环境变量变化后换环境。
        mode: chrome.mode,
        width: options.width ?? 1280,
        height: options.height ?? 800,
        chromePath: chrome.binary,
        extensions: preparedExtensions.map((item) => item.dir),
        extensionRuntime: options.extensionRuntime,
        incognito: options.incognito === true,
        profile: options.profile,
        engine: 'chromium',
        browserMode: resolved?.requestedMode ?? options.browserMode ?? null,
      },
    });
    try {
      await session.#init();
      return session;
    } catch (error) {
      await session.close().catch(() => {});
      throw error;
    }
  }

  constructor({
    chrome,
    mode,
    headless,
    width = 1280,
    height = 800,
    extensions = [],
    extensionRuntime = false,
    allowUntrustedExtensions = false,
    chromeVersion,
    incognito = false,
    recover = true,
    launchOptions,
  }) {
    this.chrome = chrome;
    this.engine = 'chromium';
    this.mode = mode ?? chrome?.mode ?? (headless === false ? 'visible' : 'headless');
    this.headless = this.mode === 'headless';
    /**
     * 无痕会话（登录窗口用）：页面跑在 CDP 的 OTR browser context 里，
     * cookie / 缓存 / 历史只在内存，关闭即灭（见 D30）。
     */
    this.incognito = incognito === true;
    /** 无痕上下文的 id；非无痕为 null。读 cookie 时要按它取，否则读到的是默认上下文。 */
    this.browserContextId = null;
    this.width = width;
    this.height = height;
    this.extensions = extensions;
    this.extensionRuntime = extensionRuntime;
    this.allowUntrustedExtensions = allowUntrustedExtensions;
    this.chromeVersion = chromeVersion;
    this.launchOptions = launchOptions ?? {};
    /** 崩溃恢复开关；默认开，`recover:false` 时只报错不重建。 */
    this.recoverEnabled = recover !== false;
    /** 命名 profile 信息（一次性会话为 {name:null,persistent:false}）。 */
    this.profile = chrome?.profile ?? null;
    /** 中断前最后停留的 URL，恢复时回到这里。 */
    this.lastUrl = 'about:blank';
    this.lost = false;
    this.lostAt = null;
    this.lostReason = null;
    this.recoveries = 0;
    this.lastRecovery = null;
    this.lastRecoveryError = null;
    this.recoveryDisabled = false;
    this.recovering = null;
    this.recoveringTarget = null;
    this.recoverAttempts = 2;
    /** 用户显式设过的视口，恢复后要重放（null 表示没设过）。 */
    this.viewportOverride = null;
    /** 显式设过的 UA；reset 时要清掉，否则移动端 UA 会漏到下一个场景。 */
    this.uaOverride = null;
    this.initScripts = [];
    this.windowId = null;
    this.pendingFileChooser = null;
    this.cdp = null;
    this.pageSession = null;
    this.targetId = null;
    this.pageTargets = new Map();
    this.navigations = 0;
    this.loading = false;
    this.lastLoadAt = 0;
    this.dialogs = [];
    this.pendingDialog = null;
    this.downloads = [];
    this.downloadDir = null;
    this.consoleLogs = [];
    /**
     * 浏览器级日志（CDP Log 域）：CSP 违规、被拦的请求、弃用警告只走这里，
     * 页面里 console.* 拿不到。devtools 工具读它，断言用它数 CSP 违规。
     */
    this.logEntries = [];
    /** 诊断计数：只增不减（clear 时归零）。断言判断"这一轮有没有新问题"靠它。 */
    this.counters = { consoleErrors: 0, pageErrors: 0, cspViolations: 0, networkFailures: 0 };
    /** 进行中的请求 requestId → {url, method, type}，失败时用它补 URL。 */
    this.pendingRequests = new Map();
    this.failedRequests = [];
    this.network = { inflight: 0, lastActivityAt: 0, enabled: false };
    this.refs = new Map();
    this.snapshots = new Map();
    this.observationIndex = null;
    this.ocrCache = new Map();
    this.ocrRefs = new Map();
    this.snapshotSeq = 0;
    this.viewport = { w: width, h: height, dpr: 1 };
    /** 事件环：订阅面用，容量固定，不无限增长。 */
    this.eventLog = [];
    this.eventSeq = 0;
    this.eventDropped = 0;
    this.eventTopics = new Set(['navigation', 'dialog', 'download', 'console', 'error', 'session']);
    this.input = new CDPInput(this);
    this.frameId = null;
    /** 录屏：离屏窗口里的 WebCodecs 编码器（v0.19）。 */
    this.recorder = null;
    /** 录屏窗口的 targetId：它不是用户标签页，state/listTabs 里要滤掉。 */
    this.recorderTargetId = null;
    this.contexts = new Map();
    this.isolatedContexts = new Map();
    this.pendingDrag = null;
    this.startedAt = nowUs();
    this.closed = false;
  }

  async #init() {
    this.cdp = new CDP(this.chrome.browserWsUrl);
    await this.cdp.connect();

    // 浏览器崩了/端口断了也走这里：只记状态，不动进程；恢复由 ensureAlive() 做。
    // 用捕获的 cdp 判断身份，避免恢复过程中旧连接的 close 事件把新会话误标成 lost。
    const cdp = this.cdp;
    this.cdp.onClose((reason) => {
      if (this.closed || this.cdp !== cdp) return;
      this.lost = true;
      this.lostAt = Date.now();
      this.lostReason = reason ?? 'cdp-closed';
      this.#logEvent('session', { phase: 'lost', scope: 'browser', reason: this.lostReason });
    });

    const version = await this.cdp.send('Browser.getVersion');
    this.browser = { product: version.product, revision: version.revision, protocolVersion: version.protocolVersion };

    // 无痕会话：页面放进 CDP 的 OTR browser context。--incognito 标志管不到我们新建的
    // target（它总是落在默认上下文），所以这里显式建上下文（D30）。
    let targetParams = { url: 'about:blank' };
    if (this.incognito) {
      const { browserContextId } = await this.cdp.send('Target.createBrowserContext');
      this.browserContextId = browserContextId;
      targetParams = { ...targetParams, browserContextId };
    }
    const created = await this.cdp.send('Target.createTarget', targetParams);
    this.targetId = created.targetId;
    const attached = await this.cdp.send('Target.attachToTarget', { targetId: this.targetId, flatten: true });
    this.pageSession = attached.sessionId;
    this.pageTargets.set(this.targetId, this.pageSession);

    await this.send('Page.enable');
    await this.send('DOM.enable');

    // 隔离世界里的 DOM 变更计数：observe 索引用它判断是否需要重建，页面主世界看不到。
    await this.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        if (typeof window.__ipsenavMutationVersion === 'number') return;
        window.__ipsenavMutationVersion = 0;
        try {
          new MutationObserver(() => { window.__ipsenavMutationVersion += 1; })
            .observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
        } catch {}
      })();`,
      worldName: WORLD_NAME,
      runImmediately: true,
    }).catch(() => {});

    // frame 的主世界上下文：Runtime.enable 之前挂监听，避免漏掉已有的 context。
    this.cdp.on('Runtime.executionContextCreated', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      const context = params.context ?? {};
      const frameId = context.auxData?.frameId;
      if (!frameId || context.auxData?.isDefault !== true) return;
      this.contexts.set(frameId, context.id);
    });
    this.cdp.on('Runtime.executionContextDestroyed', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      for (const [frameId, contextId] of this.contexts) {
        if (contextId === params.executionContextId) {
          this.contexts.delete(frameId);
          this.isolatedContexts.delete(frameId);
        }
      }
    });
    this.cdp.on('Runtime.executionContextsCleared', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.contexts.clear();
      this.isolatedContexts.clear();
    });
    this.cdp.on('Input.dragIntercepted', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.pendingDrag = params.data;
      this.#logEvent('drag', { items: (params.data?.items ?? []).length });
    });

    await this.send('Runtime.enable');

    // 浏览器级日志：CSP 违规、被拦的请求、弃用警告只出现在 Log 域，页面里 eval 拿不到。
    await this.send('Log.enable').catch(() => {});
    this.cdp.on('Log.entryAdded', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      const entry = params.entry ?? {};
      const item = {
        source: entry.source ?? 'other',
        level: entry.level ?? 'info',
        text: String(entry.text ?? '').slice(0, 1000),
        url: entry.url ?? null,
        line: entry.lineNumber ?? null,
      };
      if (this.logEntries.length >= 300) this.logEntries.shift();
      this.logEntries.push(item);
      // CSP 违规在 Chrome 里是 source=security 的 Log 条目（"Refused to..."），不是页面异常。
      if (item.source === 'security' || /content security policy|\bcsp\b/i.test(item.text)) {
        this.counters.cspViolations += 1;
      }
    });

    // 网络常开：失败请求与进行中的请求都是"页面到底发生了什么"的一部分。
    await this.send('Network.enable').catch(() => {});
    this.network.enabled = true;

    // 启动时命令行带的 about:blank 也是一个标签，收掉它，保证"一个会话一个可见标签"。
    await this.#closeStartupTabs();

    this.cdp.on('Browser.downloadWillBegin', (params) => {
      this.downloads.push({
        guid: params.guid,
        filename: params.suggestedFilename,
        url: params.url,
        state: 'started',
        receivedBytes: 0,
        totalBytes: 0,
      });
      this.#logEvent('download', { state: 'started', filename: params.suggestedFilename });
    });
    this.cdp.on('Browser.downloadProgress', (params) => {
      const entry = this.downloads.find((item) => item.guid === params.guid);
      if (!entry) return;
      entry.state = params.state;
      entry.receivedBytes = params.receivedBytes ?? 0;
      entry.totalBytes = params.totalBytes ?? 0;
      if (params.state === 'completed' || params.state === 'canceled') {
        this.#logEvent('download', { state: params.state, filename: entry.filename, bytes: entry.totalBytes });
      }
    });

    this.cdp.on('Page.loadEventFired', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.lastLoadAt = nowUs();
      this.loading = false;
      this.#logEvent('navigation', { phase: 'load', url: null });
    });
    this.cdp.on('Page.frameNavigated', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      if (!params.frame?.parentId) {
        this.navigations += 1;
        this.loading = true;
        this.refs.clear();
        const url = params.frame.url ?? params.frame.urlFragment ?? null;
        if (url) this.lastUrl = url;
        this.#logEvent('navigation', { phase: 'committed', url });
      }
    });
    this.cdp.on('Page.javascriptDialogOpening', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.pendingDialog = { type: params.type, message: params.message, defaultPrompt: params.defaultPrompt ?? '' };
      this.dialogs.push({ type: params.type, message: params.message, at: Date.now() });
      this.#logEvent('dialog', { type: params.type, message: params.message });
    });
    this.cdp.on('Page.javascriptDialogClosed', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.pendingDialog = null;
    });
    // 有头模式下原生文件选择器会真的开在窗口里（隔离桌面下不可见，但会阻塞页面交互）。
    // 拦截后由 CDP 走 DOM.setFileInputFiles，不弹系统对话框。
    this.cdp.on('Page.fileChooserOpened', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.pendingFileChooser = { backendNodeId: params.backendNodeId ?? null, mode: params.mode ?? null };
    });
    this.cdp.on('Runtime.consoleAPICalled', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      const text = (params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
      if (this.consoleLogs.length >= 200) this.consoleLogs.shift();
      this.consoleLogs.push({ type: params.type, text });
      if (params.type === 'error') this.counters.consoleErrors += 1;
      this.#logEvent('console', { level: params.type, text: text.slice(0, 500) });
    });
    // 页面异常同样是"发生了什么"的一部分：宿主拿不到它会以为一切正常。
    this.cdp.on('Runtime.exceptionThrown', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      const details = params.exceptionDetails ?? {};
      const text = details.exception?.description ?? details.text ?? '页面异常';
      this.pageErrors = this.pageErrors ?? [];
      if (this.pageErrors.length >= 50) this.pageErrors.shift();
      this.pageErrors.push({ text: String(text).split('\n')[0], url: details.url ?? null, line: details.lineNumber ?? null });
      this.counters.pageErrors += 1;
      this.#logEvent('error', { message: String(text).split('\n')[0], url: details.url ?? null });
    });
    this.cdp.on('Network.requestWillBeSent', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.network.inflight += 1;
      this.network.lastActivityAt = nowUs();
      this.pendingRequests.set(params.requestId, {
        url: params.request?.url ?? null,
        method: params.request?.method ?? null,
        type: params.type ?? null,
      });
      if (this.pendingRequests.size > 200) {
        this.pendingRequests.delete(this.pendingRequests.keys().next().value);
      }
      this.#logEvent('network', { phase: 'request', url: params.request?.url ?? null, method: params.request?.method ?? null, type: params.type ?? null });
    });
    this.cdp.on('Network.loadingFinished', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.network.inflight = Math.max(0, this.network.inflight - 1);
      this.network.lastActivityAt = nowUs();
      this.pendingRequests.delete(params.requestId);
    });
    this.cdp.on('Network.loadingFailed', (params, sessionId) => {
      if (sessionId && sessionId !== this.pageSession) return;
      this.network.inflight = Math.max(0, this.network.inflight - 1);
      this.network.lastActivityAt = nowUs();
      const pending = this.pendingRequests.get(params.requestId) ?? null;
      this.pendingRequests.delete(params.requestId);
      const item = {
        url: pending?.url ?? null,
        type: params.type ?? pending?.type ?? null,
        error: params.errorText ?? null,
      };
      if (item.url) {
        if (this.failedRequests.length >= 100) this.failedRequests.shift();
        this.failedRequests.push(item);
        // 导航被打断（ERR_ABORTED）是正常操作，不算失败；其余才计入。
        if (params.errorText !== 'net::ERR_ABORTED') this.counters.networkFailures += 1;
      }
      this.#logEvent('network', { phase: 'failed', error: params.errorText ?? null, type: params.type ?? null });
    });

    if (this.mode === 'headless') {
      await this.#refreshViewport();
      // --window-size 含窗口装饰（有头时更明显），CDP 只能保证 Emulation 层的视口精确。
      // 这里钉住请求的视口尺寸，让截图 / 坐标 / 缩略图都是可预期的数字。
      await this.setViewport({ width: this.width, height: this.height, dpr: 1 }).catch(() => {});
    } else {
      await this.send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
      // 有头模式用真实窗口：先按外框余量启动，再按实测内框自适应一次，
      // 这样视口精确、dpr 是真值（force-dsf=1），截图仍是 1280×800。
      await this.#fitWindow().catch(() => {});
    }

    // 有头窗口在隔离桌面上不一定拿到系统焦点；页面侧用焦点模拟补齐，
    // 否则 hasFocus()/focus 事件与真实浏览器的默认状态不一致。
    if (!this.headless) {
      const focused = await this.eval('document.hasFocus()').catch(() => true);
      if (!focused) await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    }
  }

  /**
   * 有头模式：把窗口外框调整到让内容区正好等于请求的视口。
   * 窗口被系统夹住（视口大于屏幕工作区等）时退回设备模拟，保证契约不破。
   */
  async #fitWindow() {
    const found = await this.cdp.send('Browser.getWindowForTarget', { targetId: this.targetId });
    const windowId = found.windowId;
    this.windowId = windowId;

    for (let i = 0; i < 4; i += 1) {
      const viewport = await this.#refreshViewport();
      const dx = this.width - viewport.w;
      const dy = this.height - viewport.h;
      if (dx === 0 && dy === 0) return { ...viewport, fitted: true };
      const { bounds } = await this.cdp.send('Browser.getWindowBounds', { windowId });
      await this.cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: {
          width: Math.round(bounds.width + dx),
          height: Math.round(bounds.height + dy),
        },
      });
      await sleep(120);
    }

    const viewport = await this.#refreshViewport();
    if (viewport.w === this.width && viewport.h === this.height) return { ...viewport, fitted: true };

    await this.setViewport({ width: this.width, height: this.height, dpr: 1 }).catch(() => {});
    return { ...this.viewport, fitted: false, simulated: true };
  }

  /** 页面级 CDP 调用。 */
  send(method, params = {}, sessionId = this.pageSession) {
    if (!this.cdp) throw new IpsenavError(Codes.SESSION_LOST, '会话已关闭（CDP 未连接）', { recoverable: false });
    if (this.cdp.closed) {
      this.lost = true;
      throw new IpsenavError(Codes.SESSION_LOST, '浏览器已断开（CDP 连接已关闭）', {
        scope: 'browser',
        recoverable: this.recoverEnabled,
      });
    }
    return this.cdp.send(method, params, sessionId).catch(async (error) => {
      // 断开瞬间在途的命令会以普通 Error 被拒绝；统一翻译成契约里的 SESSION_LOST。
      if (this.cdp?.closed && !(error instanceof IpsenavError)) {
        this.lost = true;
        throw new IpsenavError(Codes.SESSION_LOST, '浏览器已断开（CDP 连接已关闭）', {
          scope: 'browser',
          recoverable: this.recoverEnabled,
        });
      }
      // 活动标签被关掉：切到另一个标签，并把错误说清楚（不重放失败的命令）。
      if (sessionId && sessionId === this.pageSession && TARGET_CLOSED.test(error?.message ?? '')) {
        const recovered = this.recoveringTarget ? null : await this.#recoverPageTarget().catch(() => null);
        throw new IpsenavError(
          Codes.TARGET_GONE,
          `当前标签页已关闭（例如扩展工具栏弹窗失焦）${recovered ? `，已切到 ${recovered.url || '另一个标签'}` : ''}；请重试这一步（关闭前那一步可能没有执行）`,
          { scope: 'page', recovered: Boolean(recovered), switchedTo: recovered?.targetId ?? null },
        );
      }
      throw error;
    });
  }

  /**
   * 会话健康：只读内存标志，不发网络请求——健康路径零成本，可安全地放在每个入口前。
   */
  health() {
    const cdpOpen = Boolean(this.cdp) && !this.cdp.closed;
    return {
      alive: !this.closed && cdpOpen && !this.lost,
      closed: this.closed,
      lost: this.lost,
      lostAt: this.lostAt,
      lostReason: this.lostReason,
      cdp: cdpOpen ? 'open' : 'closed',
      recoverable: this.recoverEnabled && !this.closed,
      recoveryDisabled: this.recoveryDisabled,
      recoveries: this.recoveries,
      lastRecovery: this.lastRecovery,
    };
  }

  /**
   * 每个会碰浏览器的入口先过这里：活着就返回 null（零成本）；
   * 死了就按需重启，返回恢复信息。`act` 拿到信息后不会执行步骤。
   */
  async ensureAlive() {
    if (this.closed) {
      throw new IpsenavError(Codes.SESSION_LOST, '会话已关闭', { recoverable: false, recovered: false });
    }
    const alive = Boolean(this.cdp) && !this.cdp.closed && !this.lost;
    if (alive) return null;

    if (!this.recoverEnabled) {
      throw new IpsenavError(Codes.SESSION_LOST, '浏览器已断开（该会话关闭了恢复）', {
        scope: 'browser',
        recoverable: false,
        recovered: false,
      });
    }
    if (this.recoveryDisabled) {
      throw new IpsenavError(
        Codes.SESSION_LOST,
        `浏览器已断开；上次恢复失败（${this.lastRecoveryError?.message ?? '未知原因'}），可调用 recover() 显式重试`,
        { scope: 'browser', recoverable: true, recovered: false, recoveryError: this.lastRecoveryError },
      );
    }
    return this.recover();
  }

  /**
   * 显式恢复：重建浏览器、回到中断前的 URL。**不重放任何动作**。
   * 并发调用共用同一次恢复（单飞）；失败后置 recoveryDisabled，直到再次显式调用。
   */
  async recover({ url } = {}) {
    if (this.closed) {
      throw new IpsenavError(Codes.SESSION_LOST, '会话已关闭，无法恢复', { recoverable: false, recovered: false });
    }
    if (this.recovering) return this.recovering;
    // 已经活着就不动它：显式 recover 是"救已经断掉的会话"，不是"强制重启"。
    if (this.health().alive) {
      return {
        ok: true,
        recovered: false,
        alreadyAlive: true,
        scope: 'browser',
        resumeUrl: this.lastUrl,
        attempts: 0,
        durationMs: 0,
        profile: this.profile,
      };
    }
    this.recovering = this.#recoverOnce({ resumeUrl: url ?? this.lastUrl }).finally(() => {
      this.recovering = null;
    });
    return this.recovering;
  }

  async #recoverOnce({ resumeUrl }) {
    const startedAt = Date.now();
    const tabs = await this.listTabs().catch(() => []);
    let lastError = null;

    for (let attempt = 1; attempt <= this.recoverAttempts; attempt += 1) {
      try {
        await this.#relaunch();
        const result = {
          ok: true,
          recovered: true,
          scope: 'browser',
          resumeUrl: resumeUrl ?? 'about:blank',
          attempts: attempt,
          durationMs: Date.now() - startedAt,
          stateLost: !resumeUrl || resumeUrl === 'about:blank',
          tabs,
          initScripts: this.initScripts.length,
          extensions: this.extensions.length,
          profile: this.profile,
        };
        if (result.resumeUrl !== 'about:blank') {
          try {
            await this.navigate(result.resumeUrl);
          } catch (error) {
            // 恢复成功但回不到原页（站点挂了/网络断了）：如实报告，不否定"浏览器已回来"。
            result.resumeError = { code: error.code ?? Codes.NAVIGATION_INTERRUPTED, message: error.message };
          }
        }

        this.lost = false;
        this.lostAt = null;
        this.recoveries += 1;
        this.lastRecovery = {
          count: this.recoveries,
          lastAt: new Date().toISOString(),
          reason: this.lostReason ?? 'cdp-closed',
          resumeUrl: result.resumeUrl,
          attempts: attempt,
          durationMs: result.durationMs,
          ...(result.resumeError ? { resumeError: result.resumeError } : {}),
        };
        this.lastRecoveryError = null;
        this.recoveryDisabled = false;
        this.#logEvent('session', {
          phase: 'recovered',
          scope: 'browser',
          attempts: attempt,
          durationMs: result.durationMs,
          resumeUrl: result.resumeUrl,
        });
        return result;
      } catch (error) {
        lastError = error;
        if (attempt < this.recoverAttempts) await sleep(attempt === 1 ? 200 : 800);
      }
    }

    this.recoveryDisabled = true;
    this.lastRecoveryError = {
      code: lastError?.code ?? Codes.CONTAINER_ERROR,
      message: lastError?.message ?? String(lastError),
    };
    this.#logEvent('session', {
      phase: 'recovery-failed',
      scope: 'browser',
      reason: this.lastRecoveryError.code,
      message: this.lastRecoveryError.message.slice(0, 300),
    });
    throw new IpsenavError(Codes.SESSION_LOST, `浏览器已断开，恢复失败：${this.lastRecoveryError.message}`, {
      scope: 'browser',
      recoverable: true,
      recovered: false,
      recoveryError: this.lastRecoveryError,
    });
  }

  async #relaunch() {
    const previous = this.chrome;
    const reuseProfileDir = previous?.profileDir;
    // #init 自己会按请求尺寸设一次视口；先留住用户显式设过的值，之后再盖回去。
    const override = this.viewportOverride;
    if (previous?.abandon) await previous.abandon().catch(() => {});

    this.cdp = null;
    this.pageSession = null;
    this.targetId = null;
    this.browserContextId = null;

    const fresh = await launchChrome({ ...this.launchOptions, reuseProfileDir });
    this.chrome = fresh;
    this.mode = fresh.mode;
    this.headless = fresh.mode === 'headless';

    this.#resetForRelaunch();
    await this.#init();
    this.viewportOverride = override;
    if (override) await this.setViewport(override).catch(() => {});
    await this.#reapplyInitScripts();
    await this.#reinstallRuntimeExtensions();
    if (this.downloadDir) await this.enableDownloads(this.downloadDir).catch(() => {});
    // 旧页面已不在；导航成功前不要再把旧 URL 当"当前页面"。
    this.lastUrl = 'about:blank';
  }

  #resetForRelaunch() {
    this.contexts.clear();
    this.isolatedContexts.clear();
    this.pageTargets.clear();
    this.refs.clear();
    this.snapshots.clear();
    this.observationIndex = null;
    this.ocrCache.clear();
    this.ocrRefs.clear();
    this.pendingDialog = null;
    this.pendingFileChooser = null;
    this.pendingDrag = null;
    this.pageErrors = [];
    this.downloads = [];
    this.network = { inflight: 0, lastActivityAt: 0, enabled: false };
    this.loading = false;
    this.frameId = null;
    this.windowId = null;
    this.browser = null;
    this.viewport = { w: this.width, h: this.height, dpr: 1 };
    this.input.pointer = { x: Math.round(this.width / 2), y: Math.round(this.height / 2) };
  }

  /** 把会话内注册过的预注入脚本重放到新浏览器（不落盘、不跨会话）。 */
  async #reapplyInitScripts() {
    const scripts = this.initScripts.map((script) => ({ ...script }));
    this.initScripts = [];
    for (const script of scripts) {
      if (!script.source) continue;
      const options = {};
      if (script.worldName && script.worldName !== 'main') options.worldName = script.worldName;
      if (script.runImmediately) options.runImmediately = true;
      await this.addInitScript(script.source, options).catch(() => {});
    }
  }

  /** 恢复后重装运行时安装的扩展（启动参数加载的那批由 launchOptions 负责）。 */
  async #reinstallRuntimeExtensions() {
    if (!this.extensionRuntime) return;
    for (const item of this.extensions) {
      if (!item.runtime) continue;
      try {
        const { id } = await this.cdp.send('Extensions.loadUnpacked', { path: item.dir });
        item.id = id ?? item.id;
      } catch {
        // 扩展目录可能已被删除；清单里保留记录，state 仍然如实列出
      }
    }
  }

  /** observe / state 的恢复附注。 */
  #recoverySummary(info) {
    return {
      recovered: true,
      count: this.recoveries,
      resumeUrl: info.resumeUrl,
      attempts: info.attempts,
      durationMs: info.durationMs,
      ...(info.resumeError ? { resumeError: info.resumeError } : {}),
      ...(this.lastRecovery?.lastAt ? { lastAt: this.lastRecovery.lastAt } : {}),
    };
  }

  /**
   * 在页面里求值。
   * @param {string} expression
   * @param {{awaitPromise?: boolean, frameId?: string|null, world?: 'main'|'isolated', timeoutMs?: number}} [options]
   */
  async eval(expression, { awaitPromise = false, frameId, world = 'main', timeoutMs } = {}) {
    // 显式传 null 表示"顶层"，不能用 ?? 把 null 吞掉。
    const targetFrame = frameId !== undefined ? frameId : this.frameId;
    let contextId;
    if (world === 'isolated') {
      contextId = await this.#isolatedContext(targetFrame);
    } else if (targetFrame) {
      contextId = this.contexts.get(targetFrame);
      if (!contextId) {
        throw new IpsenavError(
          Codes.EVAL_ERROR,
          `frame ${targetFrame} 的 JS 上下文尚未就绪（跨进程 iframe 暂不支持）`,
        );
      }
    }

    const params = {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
      ...(contextId ? { contextId } : {}),
    };
    const pending = this.send('Runtime.evaluate', params);
    let timer = null;
    const timed = timeoutMs
      ? new Promise((_, reject) => {
          timer = setTimeout(() => reject(new IpsenavError(Codes.TIMEOUT, `页面求值超时（${timeoutMs}ms）`)), timeoutMs);
        })
      : null;
    let result;
    try {
      result = timed ? await Promise.race([pending, timed]) : await pending;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (result.exceptionDetails) {
      const text = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? '页面脚本异常';
      throw new IpsenavError(Codes.EVAL_ERROR, text.split('\n')[0]);
    }
    return result.result?.value;
  }

  /** 取（或创建）某个 frame 的隔离世界上下文。 */
  async #isolatedContext(frameId) {
    const key = frameId ?? 'top';
    const cached = this.isolatedContexts.get(key);
    if (cached) return cached;
    const params = { worldName: WORLD_NAME, grantUniveralAccess: true };
    if (frameId) params.frameId = frameId;
    else params.frameId = await this.#topFrameId();
    const { executionContextId } = await this.send('Page.createIsolatedWorld', params);
    this.isolatedContexts.set(key, executionContextId);
    return executionContextId;
  }

  async #topFrameId() {
    const tree = await this.send('Page.getFrameTree');
    return tree.frameTree.frame.id;
  }

  /** 列出所有 frame（含嵌套），供 frame.select 与坐标换算使用。 */
  async listFrames() {
    const tree = await this.send('Page.getFrameTree');
    const frames = [];
    const walk = (node, depth, parentId) => {
      const frame = node.frame;
      frames.push({
        frameId: frame.id,
        parentId,
        depth,
        url: frame.url,
        name: frame.name ?? '',
        main: depth === 0,
      });
      for (const child of node.childFrames ?? []) walk(child, depth + 1, frame.id);
    };
    walk(tree.frameTree, 0, null);
    return frames;
  }

  /** 选择默认操作 frame；传 'top' 或 null 回到主 frame。 */
  async selectFrame(frameId) {
    if (!frameId || frameId === 'top' || frameId === 'main') {
      this.frameId = null;
      return { frameId: null, url: await this.eval('location.href').catch(() => null) };
    }
    const frames = await this.listFrames();
    const found = frames.find((frame) => frame.frameId === frameId);
    if (!found) throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知 frameId: ${frameId}`);
    this.frameId = found.frameId;
    return { frameId: found.frameId, url: found.url, depth: found.depth };
  }

  /**
   * 注册"每个新文档先执行"的脚本（含后续导航与新建 frame）。
   * 返回值里的 identifier 可用于移除。
   */
  async addInitScript(source, { worldName, runImmediately = false } = {}) {
    if (typeof source !== 'string' || !source.trim()) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'script.add 需要非空 source');
    }
    if (Buffer.byteLength(source) > 256 * 1024) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, '脚本过大（上限 256KB）');
    }
    const params = { source };
    if (worldName) params.worldName = worldName;
    if (runImmediately) params.runImmediately = true;
    const { identifier } = await this.send('Page.addScriptToEvaluateOnNewDocument', params);
    this.initScripts.push({
      identifier,
      worldName: worldName ?? 'main',
      bytes: Buffer.byteLength(source),
      addedAt: Date.now(),
      preview: source.slice(0, 120),
      // source 只留在内存里，恢复时重放；不进 list 输出、不落盘、不跨会话。
      source,
      runImmediately: Boolean(runImmediately),
    });
    return { identifier, worldName: worldName ?? 'main' };
  }

  async removeInitScript(identifier) {
    if (!identifier) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'script.remove 需要 identifier');
    await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    this.initScripts = this.initScripts.filter((script) => script.identifier !== identifier);
    return { removed: identifier };
  }

  listInitScripts() {
    return this.initScripts.map(({ identifier, worldName, bytes, addedAt, preview }) => ({
      identifier,
      worldName,
      bytes,
      addedAt,
      preview,
    }));
  }

  /** 打开一个临时 chrome://extensions 标签，读 developerPrivate 的扩展清单。 */
  async #extensionPageInfo() {
    const created = await this.cdp.send('Target.createTarget', { url: 'chrome://extensions' });
    const targetId = created.targetId;
    const attached = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const sessionId = attached.sessionId;
    try {
      await this.cdp.send('Page.enable', {}, sessionId);
      await this.cdp.send('Runtime.enable', {}, sessionId);
      let ready = false;
      for (let i = 0; i < 20 && !ready; i += 1) {
        await sleep(150);
        const probe = await this.cdp.send(
          'Runtime.evaluate',
          { expression: 'typeof chrome !== "undefined" && Boolean(chrome.developerPrivate)', returnByValue: true },
          sessionId,
        ).catch(() => ({}));
        ready = probe.result?.value === true;
      }
      if (!ready) throw new IpsenavError(Codes.CONTAINER_ERROR, 'chrome://extensions 未就绪');
      const result = await this.cdp.send(
        'Runtime.evaluate',
        {
          expression: `new Promise((resolve) => {
            try {
              chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true }, (items) => {
                resolve(items.map((item) => ({
                  id: item.id, name: item.name, version: item.version, path: item.path,
                  state: item.state, location: item.location,
                })));
              });
            } catch (error) { resolve({ error: error.message }); }
          })`,
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId,
      );
      const value = result.result?.value;
      if (Array.isArray(value)) return value;
      throw new IpsenavError(Codes.CONTAINER_ERROR, `无法读取扩展清单: ${JSON.stringify(value)}`);
    } finally {
      await this.cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  }

  #normalizePath(value) {
    const resolved = path.resolve(String(value ?? ''));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  /** 读扩展 manifest 里声明的 UI 页；读不到就返回空对象（不影响扩展本身）。 */
  async #pagesOf(dir) {
    try {
      const { manifest } = await readManifest(dir);
      return extensionPages(manifest);
    } catch {
      return {};
    }
  }

  /** 列出本会话的扩展（启动时加载的 + 运行时安装的 + 实际状态）。 */
  async listExtensions() {
    if (this.extensions.length === 0 && !this.extensionRuntime) return [];
    let info = [];
    try {
      info = await this.#extensionPageInfo();
    } catch {
      // 页面读不到时至少返回准备好的元数据
    }
    const byPath = new Map(info.map((item) => [this.#normalizePath(item.path), item]));
    const result = [];
    for (const prepared of this.extensions) {
      const hit = byPath.get(this.#normalizePath(prepared.dir));
      result.push({
        id: hit?.id ?? prepared.id ?? null,
        name: hit?.name ?? prepared.name,
        version: hit?.version ?? prepared.version,
        state: hit?.state ?? 'UNKNOWN',
        location: hit?.location ?? null,
        path: prepared.dir,
        source: prepared.source,
        spec: prepared.spec ?? null,
      });
    }
    for (const item of info) {
      if (result.some((entry) => entry.id && entry.id === item.id)) continue;
      result.push({
        id: item.id,
        name: item.name,
        version: item.version,
        state: item.state,
        location: item.location,
        path: item.path,
        source: 'runtime',
        spec: null,
      });
    }
    for (const entry of result) {
      if (entry.path) entry.pages = await this.#pagesOf(entry.path);
    }
    return result;
  }

  /**
   * 运行时安装：需要 `extensionRuntime: true`（启动参数会带 --enable-unsafe-extension-debugging）。
   * 已打开的页面需要 reload 才能看到新的 content script。
   */
  async installExtension(spec) {
    if (!this.extensionRuntime) {
      throw new IpsenavError(
        Codes.UNSUPPORTED,
        '运行时安装需要 extensionRuntime: true（启动参数 --enable-unsafe-extension-debugging）',
      );
    }
    const prepared = await prepareExtension(spec, {
      allowUntrusted: this.allowUntrustedExtensions,
      chromeVersion: this.chromeVersion,
    });
    if (this.extensions.some((item) => this.#normalizePath(item.dir) === this.#normalizePath(prepared.dir))) {
      const existing = await this.listExtensions();
      const hit = existing.find((item) => this.#normalizePath(item.path) === this.#normalizePath(prepared.dir));
      return { ...hit, alreadyLoaded: true, reloadRequired: false };
    }
    const { id } = await this.cdp.send('Extensions.loadUnpacked', { path: prepared.dir });
    prepared.id = id ?? null;
    // 标记来源：恢复后只有运行时装的这些需要重新 loadUnpacked（启动参数那批由 launchOptions 负责）。
    prepared.runtime = true;
    this.extensions.push(prepared);
    return {
      id: prepared.id,
      name: prepared.name,
      version: prepared.version,
      path: prepared.dir,
      source: prepared.source,
      pages: await this.#pagesOf(prepared.dir),
      reloadRequired: true,
      alreadyLoaded: false,
    };
  }

  /** 运行时卸载（只支持本会话里加载的扩展）。 */
  async uninstallExtension(id) {
    if (!this.extensionRuntime) {
      throw new IpsenavError(Codes.UNSUPPORTED, '运行时卸载需要 extensionRuntime: true');
    }
    await this.cdp.send('Extensions.uninstall', { id });
    this.extensions = this.extensions.filter((item) => item.id !== id);
    return { uninstalled: id };
  }

  async navigate(url, { waitUntil = 'load', timeout = 20000 } = {}) {
    if (typeof url !== 'string' || !url.trim()) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'navigate 需要 url');
    }
    // `chrome-extension:` 是扩展自己的页面（popup / options / side panel），
    // 装进会话的扩展要用它才能把扩展 UI 打开成标签页来操作。
    if (!/^(https?|file|data|about|chrome-extension):/i.test(url)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的 URL: ${url}`);
    }
    this.refs.clear();
    this.frameId = null;
    this.loading = true;
    this.invalidateObservation();

    const loadPromise = waitUntil === 'none' ? null : this.#nextLoad(timeout);
    const result = await this.send('Page.navigate', { url });
    if (result.errorText) {
      loadPromise?.cancel?.();
      this.loading = false;
      throw new IpsenavError(Codes.NAVIGATION_INTERRUPTED, describeNavigationError(result.errorText, url));
    }
    await this.#settleLoad(loadPromise);
    await this.#refreshViewport();
    await sleep(50);
    this.lastUrl = url;
    return { url, frameId: result.frameId };
  }

  /** 重新加载当前页面（F5 的等价位，走 Page.reload）。 */
  async reload({ waitUntil = 'load', timeout = 20000, ignoreCache = false } = {}) {
    this.refs.clear();
    this.frameId = null;
    this.loading = true;
    this.invalidateObservation();
    const loadPromise = waitUntil === 'none' ? null : this.#nextLoad(timeout);
    await this.send('Page.reload', { ignoreCache });
    await this.#settleLoad(loadPromise);
    await this.#refreshViewport();
    const url = await this.eval('location.href').catch(() => null);
    if (url) this.lastUrl = url;
    return { url };
  }

  async goBack(options = {}) {
    return this.#goHistory(-1, options);
  }

  async goForward(options = {}) {
    return this.#goHistory(1, options);
  }

  /** 历史导航：以 CDP 的历史索引为准，不靠 URL 猜。 */
  async #goHistory(delta, { waitUntil = 'load', timeout = 20000 } = {}) {
    const history = await this.send('Page.getNavigationHistory');
    const target = history.entries?.[history.currentIndex + delta];
    if (!target) {
      throw new IpsenavError(
        Codes.INVALID_ARGUMENT,
        delta < 0 ? '没有可回退的历史记录' : '没有可前进的历史记录',
      );
    }
    this.refs.clear();
    this.frameId = null;
    this.loading = true;
    this.invalidateObservation();
    const loadPromise = waitUntil === 'none' ? null : this.#nextLoad(timeout);
    await this.send('Page.navigateToHistoryEntry', { entryId: target.id });
    await this.#settleLoad(loadPromise);
    await this.#refreshViewport();
    this.lastUrl = target.url;
    return { url: target.url, index: history.currentIndex + delta };
  }

  /** 等一次加载；load 事件迟迟不来时退化为"有 body 就放行"，并标记 loadTimedOut。 */
  async #settleLoad(loadPromise) {
    if (!loadPromise) return;
    try {
      await loadPromise;
    } catch (error) {
      // 大页面或慢资源会让 load 迟迟不触发。停止加载，只要文档有 body 就放行，
      // 并把 loadTimedOut 标出来，交给调用方决定是否继续等。
      await this.send('Page.stopLoading').catch(() => {});
      await sleep(200);
      const hasBody = await this.eval('Boolean(document.body)').catch(() => false);
      if (hasBody) {
        this.loading = false;
        this.loadTimedOut = true;
      } else {
        throw error;
      }
    }
  }

  async #refreshViewport() {
    const vp = await this.eval('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })').catch(() => null);
    if (vp?.w) this.viewport = { w: vp.w, h: vp.h, dpr: vp.dpr ?? 1 };
    return this.viewport;
  }

  /**
   * 改视口尺寸 / DPR / 移动端形态（走 Emulation.setDeviceMetricsOverride）。
   *
   * `device` 是预设名（见 DEVICE_PRESETS），会给全 width/height/dpr/mobile/touch；
   * 显式字段覆盖预设。移动端会一并开 touch 模拟，否则 pointer:coarse、touch 事件、
   * 滑动这些场景在页面侧看不到。
   * 注意：这是设备模拟，会触发 resize；不影响真实窗口大小。
   */
  async setViewport({ width, height, dpr, mobile, touch, maxTouchPoints, userAgent, device, reset = false } = {}) {
    if (reset) {
      await this.send('Emulation.clearDeviceMetricsOverride');
      await this.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
      await this.send('Emulation.setEmitTouchEventsForMouse', { enabled: false }).catch(() => {});
      if (this.uaOverride) {
        await this.send('Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => {});
        this.uaOverride = null;
      }
      this.viewportOverride = null;
      // 无头没有真实窗口可退：清掉覆盖后回到启动时的基础视口，别留下窗口的原始尺寸。
      if (this.mode === 'headless') {
        await this.send('Emulation.setDeviceMetricsOverride', {
          width: this.width,
          height: this.height,
          deviceScaleFactor: 1,
          mobile: false,
        }).catch(() => {});
      }
      return { ...(await this.#refreshViewport()), reset: true };
    }

    const preset = device ? DEVICE_PRESETS[String(device).toLowerCase()] : null;
    if (device && !preset) {
      throw new IpsenavError(
        Codes.INVALID_ARGUMENT,
        `未知设备预设「${device}」；可用：${Object.keys(DEVICE_PRESETS).join(' / ')}`,
      );
    }

    const w = Math.round(Number(preset?.width ?? width));
    const h = Math.round(Number(preset?.height ?? height));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 50 || h < 50) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'viewport.set 需要 width/height（最小 50），或给 device 预设');
    }
    const scale = Number(preset?.dpr ?? dpr ?? 1);
    const dprValue = Number.isFinite(scale) && scale > 0 ? Number(scale.toFixed(2)) : 1;
    const isMobile = Boolean(preset?.mobile ?? mobile);
    const useTouch = Boolean(preset?.touch ?? touch ?? isMobile);
    const points = Math.max(1, Math.round(Number(preset?.maxTouchPoints ?? maxTouchPoints ?? 5)));

    await this.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: dprValue,
      mobile: isMobile,
      screenWidth: w,
      screenHeight: h,
    });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: useTouch, maxTouchPoints: points }).catch(() => {});
    // 只在 touch 场景把鼠标事件翻成触摸：桌面场景翻会让 click 变成 touchstart，
    // 页面若只监听 mouseenter 之类会表现异常。
    await this.send('Emulation.setEmitTouchEventsForMouse', {
      enabled: useTouch,
      configuration: 'mobile',
    }).catch(() => {});

    if (typeof userAgent === 'string' && userAgent) {
      await this.send('Emulation.setUserAgentOverride', { userAgent }).catch(() => {});
      this.uaOverride = userAgent;
    }

    this.viewportOverride = {
      width: w,
      height: h,
      dpr: dprValue,
      mobile: isMobile,
      touch: useTouch,
      userAgent: this.uaOverride ?? null,
    };
    return {
      ...(await this.#refreshViewport()),
      reset: false,
      mobile: isMobile,
      touch: useTouch,
      device: preset ? String(device).toLowerCase() : null,
    };
  }

  #nextLoad(timeout) {
    let cancel = () => {};
    const promise = new Promise((resolve, reject) => {
      let settled = false;
      const off = this.cdp.on('Page.loadEventFired', () => {
        if (settled) return;
        settled = true;
        off();
        clearTimeout(timer);
        resolve();
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        off();
        reject(new IpsenavError(Codes.TIMEOUT, `等待页面加载超时（${timeout}ms）`));
      }, timeout);
      cancel = () => {
        if (settled) return;
        settled = true;
        off();
        clearTimeout(timer);
        reject(new IpsenavError(Codes.NAVIGATION_INTERRUPTED, '导航提前失败，不再等待页面加载'));
      };
    });
    // 早退路径（Page.navigate 立刻返回 errorText）不会再 await 这个 promise，
    // 空 catch 避免未处理的拒绝；cancel 负责清掉定时器，否则进程要多挂 20s。
    promise.catch(() => {});
    promise.cancel = cancel;
    return promise;
  }

  /** 解析 ref 或显式坐标，返回视口内中心点。 */
  async resolvePoint(step) {
    if (step.ref) {
      const entry = this.refs.get(step.ref);
      if (!entry) {
        throw new IpsenavError(Codes.TARGET_GONE, `未知或已失效的 ref: ${step.ref}，请重新 observe`);
      }
      let model;
      try {
        model = await this.send('DOM.getBoxModel', { backendNodeId: entry.backendNodeId });
      } catch {
        throw new IpsenavError(Codes.TARGET_GONE, `ref ${step.ref} 已失效，页面可能已重渲染`);
      }
      const quad = model.model.content;
      const xs = [quad[0], quad[2], quad[4], quad[6]];
      const ys = [quad[1], quad[3], quad[5], quad[7]];
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
      const x = box[0] + box[2] / 2;
      const y = box[1] + box[3] / 2;

      // 命中测试：中心点上最上层的是不是它自己（被覆盖时仍点击，但如实上报）。
      let covered = false;
      try {
        await this.send('DOM.getDocument', { depth: 0 }).catch(() => {});
        const pushed = await this.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [entry.backendNodeId] });
        const ownId = pushed.nodeIds?.[0];
        const hit = await this.send('DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y) });
        covered = Boolean(ownId && hit.nodeId && hit.nodeId !== ownId);
      } catch {
        // 命中测试失败不影响点击
      }

      return { x, y, box, ref: step.ref, backendNodeId: entry.backendNodeId, covered };
    }

    if (Array.isArray(step.point) && step.point.length === 2) {
      const [x, y] = step.point;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new IpsenavError(Codes.INVALID_ARGUMENT, '坐标必须是数字');
      }
      return { x, y, box: null };
    }

    if (Number.isFinite(step.x) && Number.isFinite(step.y)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, '坐标点击请写成 point:[x,y]（不是 x/y）');
    }
    throw new IpsenavError(Codes.INVALID_ARGUMENT, '需要 ref 或 point');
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
          if (await this.eval(`document.body ? document.body.innerText.includes(${JSON.stringify(text)}) : false`)) {
            return nowUs() - startedAt;
          }
        } else if (url) {
          if (await this.eval(`location.href.includes(${JSON.stringify(url)})`)) return nowUs() - startedAt;
        } else if (expression) {
          if (await this.eval(`Boolean(${expression})`)) return nowUs() - startedAt;
        } else {
          throw new IpsenavError(Codes.INVALID_ARGUMENT, 'waitFor 需要 selector/text/url/expression');
        }
      } catch (error) {
        if (error instanceof IpsenavError && error.code === Codes.INVALID_ARGUMENT) throw error;
        // 页面可能正在导航，继续等
      }
      await sleep(interval);
    }

    throw new IpsenavError(Codes.TIMEOUT, `waitFor 超时（${timeout}ms）`);
  }

  async act(steps, options) {
    // 崩溃守卫：恢复成功也不执行步骤——重放可能重复提交，必须由调用方显式重发。
    const recovery = await this.ensureAlive();
    if (recovery) return lostActResult(recovery);
    try {
      return await runSteps(this, steps, options);
    } finally {
      this.invalidateObservation();
    }
  }

  /** 页面可能已变化：丢掉索引与 OCR 缓存，下一次 observe 重建。 */
  invalidateObservation() {
    this.observationIndex = null;
    this.ocrCache.clear();
    this.ocrRefs.clear();
  }

  /** 隔离世界里的 DOM 变更计数；页面自更新时让索引缓存失效。 */
  async mutationVersion() {
    return this.eval(
      'typeof window.__ipsenavMutationVersion === "number" ? window.__ipsenavMutationVersion : -1',
      { world: 'isolated', frameId: null, timeoutMs: 1000 },
    ).catch(() => -1);
  }

  /** 等待此前 sendFast 发出的命令全部被浏览器处理（WS 有序，一条往返即可）。 */
  async flush() {
    await this.send('Runtime.evaluate', { expression: 'void 0', returnByValue: true });
  }

  async observe(options = {}) {
    const recovery = await this.ensureAlive();
    const result = await observe(this, options);
    if (recovery) result.recovered = this.#recoverySummary(recovery);
    return result;
  }

  async state() {
    const recovery = await this.ensureAlive();
    const result = await getState(this);
    if (recovery) result.recovered = this.#recoverySummary(recovery);
    return result;
  }

  /** 结构化抽取：选择器 / label / 表格 / 链接 / 正文，不发动作、不走模型。 */
  async extract(spec = {}) {
    const recovery = await this.ensureAlive();
    const result = await extract(this, spec);
    if (recovery) result.recovered = this.#recoverySummary(recovery);
    return result;
  }

  /**
   * 开发者工具面：控制台、浏览器级日志、网络失败。
   * `clear` 把计数与缓冲一起归零，让"接下来这几步有没有新错误"可判定。
   */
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
    if (action === 'console') {
      return { console: this.consoleLogs.slice(-cap), errors: (this.pageErrors ?? []).slice(-cap), counts };
    }
    if (action === 'logs') {
      let logs = this.logEntries;
      if (source) logs = logs.filter((entry) => entry.source === source);
      if (level) logs = logs.filter((entry) => entry.level === level);
      return { logs: logs.slice(-cap), counts };
    }
    if (action === 'network') {
      return {
        failed: this.failedRequests.slice(-cap),
        pending: [...this.pendingRequests.values()].slice(0, cap),
        counts,
      };
    }
    const brief = Math.min(cap, 5);
    return {
      counts,
      console: this.consoleLogs.slice(-brief),
      logs: this.logEntries.slice(-brief),
      failed: this.failedRequests.slice(-brief),
      pending: this.pendingRequests.size,
    };
  }

  /**
   * 订阅事件主题（navigation / network / console / dialog / download）。
   * Network 在网络常开的会话里已经启用（见 #init），这里的 enable 只是兜底；
   * 事件环仍然只写订阅过的主题，避免不订阅也被网络回声填满。
   */
  async subscribe(topics = ['network']) {
    await this.ensureAlive();
    for (const topic of Array.isArray(topics) ? topics : [topics]) this.eventTopics.add(topic);
    if (this.eventTopics.has('network') && !this.network.enabled) {
      await this.send('Network.enable').catch(() => {});
      this.network.enabled = true;
    }
    return [...this.eventTopics];
  }

  /** 读事件环：since 是上次返回的 seq，用于只取增量。 */
  events({ topics, since = 0, limit = 100 } = {}) {
    const wanted = topics ? new Set(Array.isArray(topics) ? topics : [topics]) : null;
    const filtered = this.eventLog.filter((event) => event.seq > since && (!wanted || wanted.has(event.topic)));
    return {
      events: filtered.slice(-Math.max(1, limit)),
      seq: this.eventSeq,
      dropped: this.eventDropped,
    };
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

  /** 关掉启动参数带出来的 about:blank，保证一个会话只有一个可控标签。 */
  async #closeStartupTabs() {
    try {
      const response = await fetch(`http://127.0.0.1:${this.chrome.port}/json/list`);
      const targets = await response.json();
      for (const target of targets) {
        if (target.type === 'page' && target.id !== this.targetId) {
          await this.cdp.send('Target.closeTarget', { targetId: target.id }).catch(() => {});
        }
      }
    } catch {
      // 列表拿不到不影响会话
    }
  }

  /**
   * 打开下载并指定落盘目录（默认 .ipsenav/downloads）。
   * 必须在触发下载之前调用。
   */
  async enableDownloads(dir) {
    const { mkdir } = await import('node:fs/promises');
    const { STATE_DIR } = await import('./paths.js');
    this.downloadDir = dir ?? path.join(STATE_DIR, 'downloads');
    await mkdir(this.downloadDir, { recursive: true });
    await this.cdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: this.downloadDir,
      eventsEnabled: true,
    });
    return this.downloadDir;
  }

  /** 等最近一次下载完成；取消或超时都会抛错。 */
  async waitForDownload({ timeout = 20000 } = {}) {
    if (!this.downloadDir) await this.enableDownloads();
    const startedAt = nowUs();
    while (nowUs() - startedAt < timeout * 1000) {
      const latest = this.downloads.at(-1);
      if (latest?.state === 'completed') {
        const file = path.join(this.downloadDir, latest.filename);
        return {
          filename: latest.filename,
          path: file,
          bytes: latest.receivedBytes,
          url: latest.url,
        };
      }
      if (latest?.state === 'canceled') {
        throw new IpsenavError(Codes.CONTAINER_ERROR, `下载被取消: ${latest.filename}`);
      }
      await sleep(100);
    }
    throw new IpsenavError(Codes.TIMEOUT, `等待下载超时（${timeout}ms）`);
  }

  /** 等标签真的从目标列表消失，避免紧接着的 tab.list 看到残留。 */
  async #waitTargetGone(targetId, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${this.chrome.port}/json/list`);
        const targets = await response.json();
        if (!targets.some((target) => target.id === targetId)) return true;
      } catch {
        return true;
      }
      await sleep(50);
    }
    return false;
  }

  /**
   * 活动标签没了（弹窗失焦关闭、从浏览器 UI 关标签）：切到另一个还活着的标签，
   * 没有就新建一个 about:blank。只换目标，不重放失败的命令。
   */
  async #recoverPageTarget() {
    if (this.recoveringTarget) return null;
    this.recoveringTarget = (async () => {
      const tabs = await this.listTabs().catch(() => []);
      for (const tab of tabs) {
        if (tab.targetId === this.targetId) continue;
        try {
          await this.switchTab(tab.targetId);
          // 弹窗窗口正在关闭时焦点可能还在它身上，Page.bringToFront 会被无视；
          // 等一拍再提到前台，否则 AX 树可能拿到空快照（observe 看到 0 个节点）。
          await sleep(80);
          await this.send('Page.bringToFront').catch(() => {});
          return { targetId: tab.targetId, url: tab.url };
        } catch {
          // 这个也刚没了，试下一个
        }
      }
      const created = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
      await this.#attachTarget(created.targetId);
      await this.switchTab(created.targetId);
      return { targetId: created.targetId, url: 'about:blank' };
    })().finally(() => {
      this.recoveringTarget = null;
    });
    return this.recoveringTarget;
  }

  async #attachTarget(targetId) {    const existing = this.pageTargets.get(targetId);
    if (existing) return existing;
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    this.pageTargets.set(targetId, sessionId);
    await this.cdp.send('Page.enable', {}, sessionId);
    await this.cdp.send('Runtime.enable', {}, sessionId);
    await this.cdp.send('DOM.enable', {}, sessionId);
    return sessionId;
  }

  async listTabs() {
    try {
      const response = await fetch(`http://127.0.0.1:${this.chrome.port}/json/list`);
      const targets = await response.json();
      return targets
        .filter((target) => target.type === 'page' && target.id !== this.recorderTargetId)
        .map((target) => ({
          targetId: target.id,
          title: target.title,
          url: target.url,
          active: target.id === this.targetId,
        }));
    } catch {
      return [];
    }
  }

  /** 打开新标签并切过去；url 为空时停在 about:blank。 */
  async openTab(url = 'about:blank') {
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
    await this.#attachTarget(targetId);
    await this.switchTab(targetId);
    if (url && url !== 'about:blank') await this.navigate(url);
    return { targetId, url };
  }

  async switchTab(targetId) {
    await this.#attachTarget(targetId);
    this.targetId = targetId;
    this.pageSession = this.pageTargets.get(targetId);
    this.refs.clear();
    this.pendingDialog = null;
    this.loading = false;
    this.frameId = null;
    this.invalidateObservation();
    // 让新标签成为真正的前台页：可见模式下窗口会被激活，隔离桌面下也不改变页面可见性。
    await this.send('Page.bringToFront').catch(() => {});
    const vp = await this.eval('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })').catch(() => null);
    if (vp?.w) this.viewport = { w: vp.w, h: vp.h, dpr: vp.dpr ?? 1 };
    const url = await this.eval('location.href').catch(() => null);
    if (url) this.lastUrl = url;
    return { targetId, url };
  }

  async closeTab(targetId = this.targetId) {
    await this.cdp.send('Target.closeTarget', { targetId });
    await this.#waitTargetGone(targetId);
    this.pageTargets.delete(targetId);
    if (targetId !== this.targetId) return { closed: targetId };

    const next = [...this.pageTargets.keys()][0];
    if (next) {
      await this.switchTab(next);
      return { closed: targetId, active: next };
    }

    const created = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
    await this.#attachTarget(created.targetId);
    await this.switchTab(created.targetId);
    return { closed: targetId, active: created.targetId };
  }

  /**
   * 截图，只回 buffer（observe / CLI 的老接口）。
   * @param {{format?: 'png'|'jpeg', quality?: number, fullPage?: boolean, clip?: {x: number, y: number, width: number, height: number, scale?: number}|[number, number, number, number], selector?: string, scale?: number}} [options]
   * @returns {Promise<Buffer>}
   */
  async screenshot(options = {}) {
    const result = await this.capture(options);
    return result.buffer;
  }

  /**
   * 截图并回裁切信息。
   * - 不传 selector / clip / fullPage：当前视口
   * - selector：元素外框（先滚到可见）
   * - fullPage：整个文档（过长会截断，clamped 为 true）
   * - clip：文档坐标，CSS 像素
   */
  async capture({ format = 'png', quality = undefined, fullPage = false, clip = undefined, selector = undefined, scale = undefined } = {}) {
    if (format !== 'png' && format !== 'jpeg') {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的截图格式: ${format}（png / jpeg）`);
    }
    if (quality !== undefined && (!Number.isFinite(Number(quality)) || Number(quality) < 0 || Number(quality) > 100)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `quality 超出范围：${quality}（0–100）`);
    }

    let rect = null;
    let clamped = false;
    let contentSize = null;

    if (selector) {
      if (typeof selector !== 'string' || selector.trim() === '') {
        throw new IpsenavError(Codes.INVALID_ARGUMENT, 'selector 必须是非空字符串');
      }
      rect = await this.#elementRect(selector);
    } else if (clip) {
      rect = normalizeClip(clip);
    } else if (fullPage) {
      const page = await this.#fullPageClip();
      rect = page.clip;
      clamped = page.clamped;
      contentSize = page.contentSize;
    }

    const params = { format };
    if (quality !== undefined) params.quality = Math.round(Number(quality));
    if (rect) {
      params.captureBeyondViewport = true;
      params.clip = { ...rect, scale: rect.scale ?? (Number(scale) > 0 ? Number(scale) : 1) };
    }

    const result = await this.send('Page.captureScreenshot', params);
    return {
      buffer: Buffer.from(result.data, 'base64'),
      clip: rect ? { ...rect, scale: params.clip.scale } : null,
      clamped,
      contentSize,
    };
  }

  /** 元素外框（文档坐标）：先滚到可见再量，避免拿到视口外的旧坐标。 */
  async #elementRect(selector) {
    const measure = `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height };
    })()`;
    const first = await this.eval(measure);
    if (!first) throw new IpsenavError(Codes.TARGET_NOT_FOUND, `选择器未匹配到元素: ${selector}`);
    await this.eval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center', inline: 'center' })`);
    await sleep(120);
    const rect = await this.eval(measure);
    if (!rect) throw new IpsenavError(Codes.TARGET_GONE, `元素在截图前消失了: ${selector}`);
    if (!(rect.width > 0) || !(rect.height > 0)) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `元素没有可见尺寸（${rect.width}×${rect.height}）: ${selector}`);
    }
    return normalizeClip(rect);
  }

  /** 整页裁切：按布局尺寸取，超过单边/总面积上限就截断并标出来。 */
  async #fullPageClip() {
    const metrics = await this.send('Page.getLayoutMetrics');
    const size = metrics.cssContentSize ?? metrics.contentSize ?? {};
    const contentWidth = Math.max(1, Math.ceil(Number(size.width) || this.viewport.w));
    const contentHeight = Math.max(1, Math.ceil(Number(size.height) || this.viewport.h));
    const width = Math.min(contentWidth, MAX_CAPTURE_SIDE);
    const height = Math.min(contentHeight, MAX_CAPTURE_SIDE, Math.floor(MAX_CAPTURE_PIXELS / width));
    const clamped = width < contentWidth || height < contentHeight;
    return {
      clip: { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) },
      clamped,
      contentSize: { width: contentWidth, height: contentHeight },
    };
  }

  /* ------------------------------ 录屏（v0.19） ------------------------------ */

  async recordStart(options = {}) {
    this.recorder ??= new Recorder(this);
    return this.recorder.start(options);
  }

  async recordStop() {
    if (!this.recorder) throw new IpsenavError(Codes.INVALID_ARGUMENT, '没有在录屏（先 record.start）');
    return this.recorder.stop();
  }

  recordStatus() {
    return this.recorder ? this.recorder.status() : { recording: false, state: 'idle' };
  }

  /** 轻量检查点：只读，不发动作。对话框阻塞时跳过求值，避免挂住。 */
  async checkpoint() {
    if (this.pendingDialog) {
      return { url: null, blocked: true, dialog: this.pendingDialog.type, dialogs: this.dialogs.length };
    }

    const page = await this.#evalWithTimeout('({ url: location.href, ready: document.readyState })', 600, { frameId: null });
    return {
      url: page?.url,
      ready: page?.ready,
      loading: this.loading,
      navigations: this.navigations,
      dialogs: this.dialogs.length,
      focused: await this.#evalWithTimeout('document.hasFocus()', 600, { frameId: null }),
      ...(page ? {} : { blocked: true }),
    };
  }

  /** 带短超时的求值：页面被原生对话框挡住时不要让检查点挂住。 */
  async #evalWithTimeout(expression, timeoutMs, options = {}) {
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    try {
      return await Promise.race([this.eval(expression, options), timeout]);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 处理原生对话框（alert / confirm / prompt / beforeunload）。 */
  async handleDialog({ accept = true, promptText } = {}) {
    const params = { accept };
    if (promptText !== undefined) params.promptText = promptText;
    await this.send('Page.handleJavaScriptDialog', params);
    this.pendingDialog = null;
    return { accepted: accept, promptText };
  }

  /**
   * 给 <input type=file> 设置文件（走 DOM.setFileInputFiles，不点系统对话框）。
   * @param {{ref?: string, selector?: string}} target
   * @param {string[]} files 绝对路径
   */
  async uploadFiles(target, files) {
    const { existsSync } = await import('node:fs');
    if (!Array.isArray(files) || files.length === 0) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'upload 需要 files: [绝对路径]');
    }
    for (const file of files) {
      if (!existsSync(file)) throw new IpsenavError(Codes.INVALID_ARGUMENT, `文件不存在: ${file}`);
    }

    if (target.ref) {
      const entry = this.refs.get(target.ref);
      if (!entry) throw new IpsenavError(Codes.TARGET_GONE, `未知或已失效的 ref: ${target.ref}`);
      await this.send('DOM.setFileInputFiles', { files, backendNodeId: entry.backendNodeId });
      return { files: files.length, ref: target.ref };
    }

    if (target.selector) {
      const document = await this.send('DOM.getDocument', { depth: 1 });
      const found = await this.send('DOM.querySelector', { nodeId: document.root.nodeId, selector: target.selector });
      if (!found.nodeId) throw new IpsenavError(Codes.TARGET_GONE, `选择器未匹配到元素: ${target.selector}`);
      await this.send('DOM.setFileInputFiles', { files, nodeId: found.nodeId });
      return { files: files.length, selector: target.selector };
    }

    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'upload 需要 ref 或 selector');
  }

  async checkpointSafe() {
    try {
      return await this.checkpoint();
    } catch (error) {
      return { error: error.message };
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    // 录屏窗口先收掉（它自己的 target，不走下面的关闭流程）。
    await this.recorder?.dispose().catch(() => {});
    try {
      if (this.targetId) await this.send('Target.closeTarget', { targetId: this.targetId }, undefined);
    } catch {
      // ignore
    }
    // 无痕上下文：显式销毁，cookie/缓存/历史立刻消失，不必等浏览器进程退出。
    if (this.browserContextId) {
      await this.cdp?.send('Target.disposeBrowserContext', { browserContextId: this.browserContextId }).catch(() => {});
      this.browserContextId = null;
    }
    await this.cdp?.close().catch(() => {});
    await this.chrome.close().catch(() => {});
  }
}
