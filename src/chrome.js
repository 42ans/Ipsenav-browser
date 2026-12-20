/**
 * Chromium 生命周期。
 *
 * 安全约定（这是真实的用户机器）：
 * - profile 永远在项目内 .ipsenav/profiles 下，绝不碰用户自己的 Chrome 配置；
 * - 只操作自己 spawn 的进程树；优先走 CDP Browser.close；
 * - 默认走「隔离显示」：Windows 用隐藏桌面，Linux 用私有 Xvfb；内核按有头渲染，
 *   窗口不在操作者当前的桌面上；
 *   显式 `--headed` 才在用户桌面开窗，`--headless` 保留为兜底。
 *
 * Windows 注意：chrome.exe 启动后会立刻返回，真正的浏览器进程是它的子进程，
 * 所以"父进程退出"不等于失败，判据是 DevToolsActivePort 与 CDP 是否可用。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { PROFILES_DIR, TEMP_PROFILES_DIR } from './paths.js';
import { acquireProfileLock, clearStaleChromeArtifacts, normalizeProfileName, resolveProfileDir } from './profile.js';
import { CDP } from './cdp.js';
import { sleep } from './util.js';
import { displayHostSupport, launchOnDisplay } from './display.js';
import { findProfilePids, killProfileProcesses } from './linux/process.js';
import { env, envLabel } from './identity.js';

/**
 * 关掉 Blink 的 AutomationControlled 开关，让页面看到 `navigator.webdriver === false`。
 *
 * 为什么需要：只要以 `--remote-debugging-port` 启动，Chromium 就会把
 * `navigator.webdriver` 置为 true——与浏览器版本、有头/无头都无关（实测对照见 README 的已知边界）。
 * 这是浏览器自身的特性开关，不是注入脚本，页面侧无法用
 * `Function.prototype.toString` 之类的办法反查。
 *
 * 它只关掉"自动化标志位"这一项：CDP 连接的存在、时序特征等残余信号仍在，
 * 所以不承诺"无痕"。做对照实验或怀疑它影响了别的行为时，设
 * `IPSENAV_NO_AUTOMATION_FLAG=1` 可关闭（`0` 视为不关闭）。
 */
export const AUTOMATION_FLAG = '--disable-blink-features=AutomationControlled';

/** 本次启动是否会带 AutomationControlled 开关（每次启动时读环境变量，便于测试与对照）。 */
export function automationFlagActive() {
  const disabled = env('NO_AUTOMATION_FLAG');
  return !(disabled && disabled !== '0');
}

/**
 * 默认关掉的 Chromium 特性。
 *
 * `OmniboxEverywhere`（界面名"使用 Chromium 搜索"）会在 Windows 通知区放一个放大镜
 * 托盘图标，并在开始菜单里装一个指向 `chrome_proxy.exe --omnibox-everywhere` 的快捷
 * 方式。我们每个会话都用全新 profile 启动，于是每开一次就多一个图标——headless 也
 * 一样有，v0.6 之前一直没注意。这是操作者的真实机器，"不干扰用户"是底线，所以从
 * 启动参数里直接关掉；实测关掉后托盘项与开始菜单快捷方式都不再出现。
 *
 * `CalculateNativeWinOcclusion` 是 Windows 的遮挡计算：隔离桌面的窗口对系统而言
 * 从不显示，若遮挡判定把它当成"被遮住"，渲染与计时器会被节流。关掉它保证页面
 * 始终按可见窗口调度（隔离桌面上实测 rAF/计时器无节流）
 */
export const DISABLED_FEATURES = ['Translate', 'MediaRouter', 'OmniboxEverywhere', 'CalculateNativeWinOcclusion'];

/** 拼成一条启动参数，单独导出便于测试。 */
export function disableFeaturesArg() {
  return `--disable-features=${DISABLED_FEATURES.join(',')}`;
}

/** 三种启动模式：隔离桌面（默认）/ 纯无头（兜底）/ 用户桌面有头（演示）。 */
export const LAUNCH_MODES = ['isolated', 'headless', 'visible'];

/**
 * 隔离模式下窗口外框比视口大的余量（浏览器 UI：标签栏、地址栏、边框）。
 * 只是首次近似，`Session` 会按实测内框做一次自适应修正。
 */
export const FRAME_PAD_X = 16;
export const FRAME_PAD_Y = 150;

/** 有头模式（隔离/可见）才需要的参数。 */
const HEADED_FLAGS = [
  '--force-device-scale-factor=1',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--deny-permission-prompts',
  '--disable-prompt-on-repost',
  // 内置登录窗口里用户可能输入密码；不要让 Chrome 弹"保存密码"提示。
  // 临时 profile 关闭即删，存了也没用，而且会让人误以为 Ipsenav 在保存密码。
  '--disable-save-password-bubble',
  // Chrome for Testing 启动时会在窗口顶部挂一条"仅适用于自动测试"的横幅（标准版 Chrome 没有）。
  // 登录窗口是给人用的，这条横幅只会让人以为工具在做什么奇怪的事；2023-11 起 Chromium 重新
  // 支持这个开关专门用来关掉它（对标准版 Chrome 无效，无副作用）。
  '--disable-infobars',
];

const WINDOWS_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const POSIX_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

/** 找一个可用的 Chromium 系浏览器。 */
export function findChrome() {
  const explicit = env('CHROME');
  if (explicit && existsSync(explicit)) return explicit;

  const candidates = process.platform === 'win32' ? WINDOWS_CANDIDATES : POSIX_CANDIDATES;
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * 决定本次用什么模式。
 *
 * 优先级：显式 `mode` > `headless` 兼容参数 > `IPSENAV_LAUNCH_MODE` > 平台默认
 * （Windows 且宿主可用 → isolated；其它 → headless）。
 *
 * @param {{mode?: string, headless?: boolean}} [options]
 */
export function resolveLaunchMode({ mode, headless } = {}) {
  if (mode) {
    if (!LAUNCH_MODES.includes(mode)) throw new Error(`未知启动模式: ${mode}（可用 ${LAUNCH_MODES.join(' / ')}）`);
    return mode;
  }
  if (headless === true) return 'headless';
  if (headless === false) return 'visible';

  const fromEnv = env('LAUNCH_MODE');
  if (fromEnv) {
    if (!LAUNCH_MODES.includes(fromEnv)) throw new Error(`${envLabel('LAUNCH_MODE')} 无效: ${fromEnv}`);
    return fromEnv;
  }

  if (displayHostSupport().available) return 'isolated';
  return 'headless';
}

/**
 * 拼启动参数（单独导出便于测试，不启动浏览器）。
 * @param {{mode?: string, width?: number, height?: number, profileDir?: string, extensions?: string[], extensionRuntime?: boolean, debugPort?: number}} [options]
 */
export function buildArgs({
  mode = 'headless',
  width = 1280,
  height = 800,
  profileDir,
  extensions = [],
  extensionRuntime = false,
  debugPort = 0,
} = {}) {
  const args = [
    `--remote-debugging-port=${debugPort}`,
    ...(profileDir ? [`--user-data-dir=${profileDir}`] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-default-apps',
    '--disable-sync',
    ...(extensionRuntime ? ['--enable-unsafe-extension-debugging'] : []),
    ...(extensions.length > 0
      ? [`--load-extension=${extensions.join(',')}`]
      : extensionRuntime
        ? []
        : ['--disable-extensions']),
    '--disable-component-update',
    '--mute-audio',
    '--no-service-autorun',
    '--remote-allow-origins=*',
    disableFeaturesArg(),
  ];

  if (mode === 'headless') {
    args.push(`--window-size=${width},${height}`);
  } else {
    args.push(...HEADED_FLAGS);
    args.push(`--window-size=${width + FRAME_PAD_X},${height + FRAME_PAD_Y}`);
  }
  args.push('--window-position=0,0');

  if (automationFlagActive()) args.push(AUTOMATION_FLAG);
  if (mode === 'headless') args.push('--headless=new');
  if (process.platform === 'linux') args.push('--password-store=basic');
  args.push('about:blank');
  return args;
}

/**
 * 从 Chromium 的 stderr 里取浏览器级 DevTools WebSocket 地址。
 *
 * Chromium 157 在部分环境（实测 Linux 与 GitHub 托管的 Windows 运行器）会打印
 * `DevTools listening on ws://...`，却不落 `DevToolsActivePort`。那一行由浏览器
 * 自己在监听就绪时写出，直接使用它仍然只连接本次启动的浏览器，并省去猜端口。
 * 只接受回环地址上的 ws:// 与 `/devtools/` 路径；噪声或异常行一律忽略。
 *
 * @param {string} text
 * @returns {{port: number, browserWsUrl: string}|null}
 */
export function parseDevToolsListeningUrl(text) {
  if (typeof text !== 'string' || !text) return null;
  let found = null;
  for (const match of text.matchAll(/DevTools listening on (ws:\/\/[^\s]+)/g)) {
    try {
      const url = new URL(match[1]);
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const port = Number(url.port);
      if (url.protocol !== 'ws:') continue;
      if (!['127.0.0.1', 'localhost', '::1'].includes(host)) continue;
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      if (!url.pathname.startsWith('/devtools/')) continue;
      found = { port, browserWsUrl: match[1] };
    } catch {
      // 截断或非 URL 的噪声行
    }
  }
  return found;
}

/**
 * 挑一个给 CDP 用的端口。
 *
 * 为什么不再用 `--remote-debugging-port=0`：让 Chrome 自己挑端口，偶尔会落在 Chromium 的
 * 受限端口上（实测撞过 1719 与 6679），而 Node 的 WebSocket（undici）拒绝连接这些端口，
 * 表现成"CDP 连接失败: ws://127.0.0.1:1719/..."。系统的临时端口段默认在 32768 以上，
 * 所以这里让内核发一个端口并要求 ≥ 20000（Chromium 的受限端口全部在 20000 以下），
 * 命中不了就退回 0，由 Chrome 自己挑。
 *
 * @returns {Promise<number>} 端口，或 0 表示交给 Chrome
 */
async function pickDebugPort() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(0));
      server.listen(0, '127.0.0.1', () => {
        const chosen = server.address().port;
        server.close(() => resolve(chosen));
      });
    });
    if (port >= 20000 && port <= 65535) return port;
  }
  return 0;
}

/**
 * 启动一个独立实例，返回 CDP 连接信息。
 *
 * `profile: "<name>"` 时使用 `profiles/<name>/` 并跨会话保留（登录态、扩展存储）；
 * 不传时用 `profiles/temp/run-*`，关闭即删——默认行为与 v0.11 一致。
 *
 * `reuseProfileDir` 只给崩溃恢复用：沿用已经存在的目录（一次性会话也保住
 * localStorage / 持久 cookie），并先清掉上次被杀留下的 Chrome 单例文件。
 *
 * @param {{mode?: string, headless?: boolean, width?: number, height?: number, chromePath?: string, profile?: string, reuseProfileDir?: string}} options
 */
export async function launchChrome({
  mode,
  headless,
  width = 1280,
  height = 800,
  chromePath,
  extensions = [],
  extensionRuntime = false,
  profile,
  reuseProfileDir,
} = {}) {
  const binary = chromePath ?? findChrome();
  if (!binary) {
    throw new Error(`找不到 Chrome/Chromium。设置 ${envLabel('CHROME')} 指向可执行文件。`);
  }

  const requestedMode = resolveLaunchMode({ mode, headless });
  let finalMode = requestedMode;
  let fallbackReason = null;
  const support = displayHostSupport();

  // 隔离显示不可用时：默认路径降级到无头并明确告警；显式要求则硬失败，
  // 绝不"悄悄"退化成另一个环境（那会让页面的 UA/屏幕在无提示的情况下变掉）。
  if (requestedMode === 'isolated') {
    if (!support.available) {
      const explicitlyRequested =
        mode === 'isolated' || env('LAUNCH_MODE') === 'isolated';
      if (explicitlyRequested) {
        throw new Error(`要求隔离显示但不可用：${support.reason}`);
      }
      fallbackReason = support.reason;
      process.emitWarning(`隔离显示不可用，回退到 headless：${support.reason}`, 'IpsenavLaunchWarning');
      finalMode = 'headless';
    }
  } else if (
    requestedMode === 'headless'
    && !mode
    && headless === undefined
    && !env('LAUNCH_MODE')
    && !support.available
  ) {
    fallbackReason = support.reason;
    process.emitWarning(`隔离显示不可用，回退到 headless：${support.reason}`, 'IpsenavLaunchWarning');
  }

  if (process.platform === 'linux' && finalMode === 'visible' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('visible 需要当前 Linux 图形会话的 DISPLAY 或 WAYLAND_DISPLAY；无显示环境请用默认 isolated 或无头模式，登录改用 cookie 导入');
  }
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    throw new Error('Chromium 不能以 root 使用沙箱运行；请换成普通用户，不要用 --no-sandbox 绕过');
  }

  // 命名 profile：固定目录 + 锁，跨会话保留；否则一次性临时目录（默认）。
  // reuseProfileDir 只由崩溃恢复传入：沿用原目录，别把还活着的磁盘态丢掉。
  let profileDir;
  let profileLock = null;
  let persistent = false;
  let profileName = null;
  const recovering = Boolean(reuseProfileDir);
  if (profile) {
    profileName = normalizeProfileName(profile);
    profileDir = resolveProfileDir(profileName);
    await mkdir(profileDir, { recursive: true });
    profileLock = await acquireProfileLock(profileDir, { name: profileName });
    persistent = true;
    // 持久目录里可能留着上次的端口号；不清掉会让本次启动读到旧端口、连错实例。
    // 恢复时还要清 Singleton 文件——上次是被强杀的，Chrome 会以为目录仍被占用。
    await rm(path.join(profileDir, 'DevToolsActivePort'), { force: true }).catch(() => {});
    if (recovering) await clearStaleChromeArtifacts(profileDir);
  } else if (recovering) {
    profileDir = reuseProfileDir;
    await mkdir(profileDir, { recursive: true });
    await clearStaleChromeArtifacts(profileDir);
  } else {
    await mkdir(TEMP_PROFILES_DIR, { recursive: true });
    await sweepStaleProfiles();
    profileDir = await mkdtemp(path.join(TEMP_PROFILES_DIR, 'run-'));
  }
  const debugPort = await pickDebugPort();
  const args = buildArgs({ mode: finalMode, width, height, profileDir, extensions, extensionRuntime, debugPort });

  let proc = null;
  let host = null;
  let stderr = '';

  if (finalMode === 'isolated') {
    try {
      host = await launchOnDisplay({ binary, args, profileDir, width, height });
    } catch (error) {
      // 宿主没起来时 profile 目录已经建了，别把它留成"看似活跃"的残留。
      await disposeProfile({ profileDir, persistent, lock: profileLock });
      throw error;
    }
  } else {
    proc = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString().slice(0, 4000);
    });
    proc.on('error', (error) => {
      stderr += `\nspawn error: ${error.message}`;
    });
  }

  const portFile = path.join(profileDir, 'DevToolsActivePort');
  const deadline = Date.now() + 25000;
  let port = null;
  let wsPath = '/devtools/browser';
  let browserWsUrl = null;

  while (Date.now() < deadline) {
    // Chromium 157 在部分环境不落 DevToolsActivePort，但 stderr 已经给出本次实例的
    // WebSocket 地址；先认它，完全不依赖文件出现的时间。
    const announced = parseDevToolsListeningUrl(`${stderr}\n${host?.stderr?.() ?? ''}`);
    if (announced) {
      port = announced.port;
      browserWsUrl = announced.browserWsUrl;
      break;
    }
    // 留在 stderr 里的地址被日志上限截掉时，调试端点本身仍可能已就绪。
    // 端口本来就是本进程挑的，直接向它要 WebSocket 地址，不依赖那个文件。
    if (debugPort > 0) {
      const endpoint = await readBrowserEndpoint(debugPort);
      if (endpoint) {
        port = debugPort;
        browserWsUrl = endpoint;
        break;
      }
    }
    if (existsSync(portFile)) {
      const content = await readFile(portFile, 'utf8').catch(() => '');
      const lines = content.split('\n').map((line) => line.trim());
      const first = lines[0];
      if (first && /^\d+$/.test(first)) {
        port = Number(first);
        if (lines[1]?.startsWith('/devtools/')) wsPath = lines[1];
        break;
      }
    }
    await sleep(50);
  }

  if (!port) {
    const launchTail = (stderr || host?.stderr?.() || '').trim().slice(-2500);
    const hint = linuxLaunchHint({ binary, launchTail });
    await host?.stop().catch(() => {});
    await killChromeProcesses(profileDir);
    await disposeProfile({ profileDir, persistent, lock: profileLock });
    throw new Error(`等待 DevToolsActivePort 超时。stderr: ${launchTail}${hint ? `。${hint}` : ''}`);
  }

  browserWsUrl ??= `ws://127.0.0.1:${port}${wsPath}`;

  const close = async () => {
    try {
      const cdp = new CDP(browserWsUrl);
      await cdp.connect(3000);
      await cdp.send('Browser.close');
      await cdp.close();
    } catch {
      // 浏览器可能已经退出
    }

    const stopped = await waitPortGone(port, 6000);
    if (!stopped) {
      await killChromeProcesses(profileDir);
      await waitPortGone(port, 3000);
    }

    // 桌面宿主：正常路径下 Browser.close 已经带走浏览器，这里只收尾句柄与桌面对象。
    await host?.stop().catch(() => {});

    // Chrome 的 launcher 进程需要 BREAKAWAY_OK 才能拉起渲染进程，因此真正的浏览器进程
    // 可能已经脱离我们的 Job；按 profile 命令行兜底收一次，确保 rm 不会撞上仍在关机的进程。
    if (host) await killChromeProcesses(profileDir);

    // 端口先消失、进程后退出：Chrome 还要把 cookie、localStorage 等写回磁盘。
    // 不能在这里立刻杀进程或释放 profile 锁，否则紧接着重开同一 profile 会读到旧数据。
    const exited = await waitChromeProcessesExit(profileDir, 5000);
    if (!exited) await killChromeProcesses(profileDir);

    try {
      proc?.kill();
    } catch {
      // 父进程通常早已退出
    }

    await disposeProfile({ profileDir, persistent, lock: profileLock });
  };

  /**
   * 崩溃恢复专用：放弃当前浏览器，但**保留 profile 目录**（临时目录也不删），
   * 并释放锁，好让同一进程立刻用同一个目录重新启动。
   * 与 close() 的区别只在这个"保留 vs 删除"，进程收尾步骤一致。
   */
  const abandon = async () => {
    try {
      await host?.stop();
    } catch {
      // 宿主可能已经退出
    }
    try {
      proc?.kill();
    } catch {
      // 父进程通常早已退出
    }
    await killChromeProcesses(profileDir);
    await waitPortGone(port, 3000);
    await clearStaleChromeArtifacts(profileDir);
    try {
      await profileLock?.release?.();
    } catch {
      // 锁可能已经不在了
    }
    return { profileDir };
  };

  return {
    proc,
    host,
    port,
    browserWsUrl,
    profileDir,
    profile: persistent
      ? { name: profileName, persistent: true, dir: profileDir }
      : { name: null, persistent: false, dir: profileDir },
    close,
    abandon,
    binary,
    mode: finalMode,
    requestedMode,
    fallbackReason,
    desktop: host?.desktop ?? null,
    backend: host?.backend ?? null,
    displayTransport: host?.transport ?? null,
    extensions: [...extensions],
  };
}

async function readBrowserEndpoint(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(750),
    });
    if (!response.ok) return null;
    const info = await response.json();
    return typeof info.webSocketDebuggerUrl === 'string' ? info.webSocketDebuggerUrl : null;
  } catch {
    return null;
  }
}

/**
 * 收尾 profile 目录：临时目录删掉，命名 profile 留着（登录态就在里面），只删端口文件并放锁。
 * 启动失败与正常关闭共用，避免两条路径行为不一致。
 */
async function disposeProfile({ profileDir, persistent, lock }) {
  if (persistent) {
    await rm(path.join(profileDir, 'DevToolsActivePort'), { force: true }).catch(() => {});
    await lock?.release?.().catch(() => {});
    return;
  }
  await rmWithRetry(profileDir);
}

/** 端口不再响应即视为已退出。 */
async function waitPortGone(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 500);
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
      clearTimeout(timer);
      if (!response.ok) return true;
    } catch {
      return true;
    }
    await sleep(150);
  }
  return false;
}

/**
 * 兜底：只杀命令行里带我们这个 profileDir 的进程——
 * 等价于"只关我们自己的那一个实例"，不会碰用户正在用的 Chrome。
 *
 * 崩溃恢复、cleanup 与测试都复用它。Linux 只认 /proc 中的完整 profile 参数；
 * 其它 POSIX 平台仍是 pkill -f 的兜底，找不到 pkill 时静默返回。
 */
export async function killChromeProcesses(profileDir) {
  if (process.platform === 'win32') {
    const escaped = profileDir.replace(/'/g, "''");
    const script = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${escaped}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    await new Promise((resolve) => {
      try {
        const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
          stdio: 'ignore',
          windowsHide: true,
        });
        child.once('exit', resolve);
        child.once('error', resolve);
      } catch {
        resolve();
      }
    });
    return;
  }
  if (process.platform === 'linux') {
    await killProfileProcesses(profileDir).catch(() => {});
    return;
  }
  await new Promise((resolve) => {
    try {
      const child = spawn('pkill', ['-f', '--', profileDir], { stdio: 'ignore' });
      child.once('exit', resolve);
      child.once('error', resolve);
    } catch {
      resolve();
    }
  });
}

/** 找到命令行指向本 profile 的 Chrome 进程；只用于等待正常退出或超时后的定向收尾。 */
async function chromeProcessIds(profileDir) {
  if (process.platform === 'linux') return findProfilePids(profileDir).catch(() => []);
  if (process.platform !== 'win32') return [];
  const escaped = profileDir.replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${escaped}*' } | ForEach-Object { $_.ProcessId }`;
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(output.split(/\s+/).map(Number).filter((pid) => Number.isInteger(pid) && pid > 0));
    };
    try {
      const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      child.stdout?.on('data', (chunk) => {
        output += chunk.toString();
      });
      child.once('error', finish);
      child.once('exit', finish);
    } catch {
      finish();
    }
  });
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * 等本次 profile 的 Chrome 进程全部退出。Browser.close 关掉调试端口时，浏览器进程
 * 可能仍在把持久 cookie 写回磁盘；提前返回会让下一次启动读不到刚导入的登录态。
 */
async function waitChromeProcessesExit(profileDir, timeoutMs) {
  const pids = await chromeProcessIds(profileDir);
  if (pids.length === 0) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pids.every((pid) => !pidAlive(pid))) return true;
    await sleep(50);
  }
  return false;
}

/** 把常见启动失败翻译成能照做的提示；没有把握的文本保持原样。 */
function linuxLaunchHint({ binary, launchTail }) {
  if (process.platform !== 'linux' || !launchTail) return '';
  if (/Running as root without --no-sandbox|zygote.*--no-sandbox/i.test(launchTail)) {
    return 'Chromium 不能以 root 使用沙箱运行；请换成普通用户，不要用 --no-sandbox 绕过';
  }
  if (/No usable sandbox|namespace sandbox|Failed to create.*sandbox/i.test(launchTail)) {
    return 'Chromium 沙箱不可用；请在系统允许非特权用户命名空间后重试，或通过 up --system 使用系统 Chrome';
  }
  if (/error while loading shared libraries: ([^:]+)/i.test(launchTail)) {
    const library = launchTail.match(/error while loading shared libraries: ([^:]+)/i)[1];
    return `缺少 Chromium 运行库 ${library}；安装系统依赖后再试，可用 ipsenav doctor 查看`;
  }
  if (/Permission denied/i.test(launchTail) && binary) return `无法执行 ${binary}；检查文件执行权限`;
  return '';
}

/**
 * 会话异常退出（进程被强杀等）可能留下临时 profile 目录。
 *
 * 只清 `<PROFILES_DIR>/temp/run-*` 和 v0.11 及更早版本的遗留 `<PROFILES_DIR>/run-*`：
 * 命名 profile 里存的是登录态，**任何情况下都不能当残留删掉**。
 * 超过 10 分钟说明没有活跃浏览器占用，顺手清掉。
 */
export async function sweepStaleProfiles(maxAgeMs = 10 * 60 * 1000) {
  const cutoff = Date.now() - maxAgeMs;
  const sweepDir = async (root, onlyTempNames) => {
    let entries = [];
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (onlyTempNames && !entry.name.startsWith('run-')) continue;
      const dir = path.join(root, entry.name);
      try {
        const info = await stat(dir);
        if (info.mtimeMs > cutoff) continue;
      } catch {
        continue;
      }
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  await sweepDir(TEMP_PROFILES_DIR, true);
  // 老版本把临时目录直接放在 profiles/ 下；命名 profile 不会以 run- 开头（见 profile.js 校验）。
  await sweepDir(PROFILES_DIR, true);
}

async function rmWithRetry(dir) {  // Windows 上 Chrome 退出后句柄可能还会占用一两秒，给足重试窗口。
  for (let i = 0; i < 20; i += 1) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 2 });
      return true;
    } catch {
      await sleep(300);
    }
  }
  return false;
}
