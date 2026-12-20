/**
 * 启动参数与启动模式回归。
 *
 * 背景一：`OmniboxEverywhere`（界面名"使用 Chromium 搜索"）每启动一个全新 profile 就会
 * 在 Windows 通知区放一个放大镜托盘图标，并在开始菜单装一个
 * `chrome_proxy.exe --omnibox-everywhere` 快捷方式。我们每个会话都是全新 profile，
 * 所以每开一次就多一个——headless 也一样。v0.6 之前没注意。
 *
 * 背景二：v0.7 起默认走"隔离桌面"（内核有头、窗口不在用户桌面上）。这里锁住两种模式
 * 的参数差异，防止有人把 `--headless=new` 又加回默认路径。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DISABLED_FEATURES,
  FRAME_PAD_X,
  FRAME_PAD_Y,
  LAUNCH_MODES,
  buildArgs,
  disableFeaturesArg,
  parseDevToolsListeningUrl,
  resolveLaunchMode,
} from '../src/chrome.js';

test('默认禁用的特性包含会在系统托盘/开始菜单留痕的 OmniboxEverywhere', () => {
  assert.ok(DISABLED_FEATURES.includes('OmniboxEverywhere'));
});

test('--disable-features 参数由 DISABLED_FEATURES 拼出，且保留原有项', () => {
  const arg = disableFeaturesArg();
  assert.ok(arg.startsWith('--disable-features='));
  assert.deepEqual(arg.slice('--disable-features='.length).split(','), DISABLED_FEATURES);
  assert.ok(DISABLED_FEATURES.includes('Translate'));
  assert.ok(DISABLED_FEATURES.includes('MediaRouter'));
});

test('隔离模式下不再带 --headless，并带上有头所需的开关', () => {
  const args = buildArgs({ mode: 'isolated', width: 1280, height: 800 });
  assert.ok(!args.includes('--headless=new'), '默认路径不能再出现 --headless');
  assert.ok(args.includes('--force-device-scale-factor=1'));
  assert.ok(args.includes('--disable-backgrounding-occluded-windows'));
  assert.ok(args.includes('--disable-renderer-backgrounding'));
  assert.ok(args.includes('--disable-background-timer-throttling'));
  assert.ok(args.includes('--deny-permission-prompts'));
  assert.ok(args.includes(`--window-size=${1280 + FRAME_PAD_X},${800 + FRAME_PAD_Y}`));
  assert.ok(args.includes('--window-position=0,0'));
});

test('无头模式保留 --headless=new 与精确窗口尺寸（对照/兜底路径不变）', () => {
  const args = buildArgs({ mode: 'headless', width: 1280, height: 800 });
  assert.ok(args.includes('--headless=new'));
  assert.ok(args.includes('--window-size=1280,800'));
  assert.ok(args.includes('--window-position=0,0'));
  assert.ok(!args.includes('--force-device-scale-factor=1'));
});

test('有头模式关掉 Chrome for Testing 的"仅适用于自动测试"横幅，无头不带', () => {
  // 登录窗口是给人用的；CfT 会在窗口顶部挂一条测试版横幅（D29）。
  // 157 上实测该开关有效；失效时先确认启动参数真的到了命令行，再考虑换系统 Chrome。
  for (const mode of ['isolated', 'visible']) {
    const args = buildArgs({ mode, width: 1000, height: 700 });
    assert.ok(args.includes('--disable-infobars'), `${mode} 模式应带 --disable-infobars`);
  }
  assert.ok(!buildArgs({ mode: 'headless' }).includes('--disable-infobars'));
});

test('可执行文件路径按 profile 目录拼接，不含用户目录', () => {
  const args = buildArgs({ mode: 'isolated', profileDir: 'C:\\tmp\\run-x' });
  assert.ok(args.includes('--user-data-dir=C:\\tmp\\run-x'));
});

test('调试端口可以由调用方指定（避开 Chrome 受限端口，见 pickDebugPort）', () => {
  assert.ok(buildArgs({ mode: 'headless' }).includes('--remote-debugging-port=0'));
  assert.ok(buildArgs({ mode: 'headless', debugPort: 23456 }).includes('--remote-debugging-port=23456'));
});

test('启动模式解析：显式 mode > headless 兼容参数 > 平台默认', () => {
  assert.deepEqual(LAUNCH_MODES, ['isolated', 'headless', 'visible']);
  assert.equal(resolveLaunchMode({ mode: 'visible', headless: true }), 'visible');
  assert.equal(resolveLaunchMode({ headless: true }), 'headless');
  assert.equal(resolveLaunchMode({ headless: false }), 'visible');
  assert.throws(() => resolveLaunchMode({ mode: 'nope' }), /未知启动模式/);
});

test('IPSENAV_LAUNCH_MODE 覆盖默认，并在非法值时明确报错', () => {
  const before = process.env.IPSENAV_LAUNCH_MODE;
  try {
    process.env.IPSENAV_LAUNCH_MODE = 'headless';
    assert.equal(resolveLaunchMode(), 'headless');
    process.env.IPSENAV_LAUNCH_MODE = 'bogus';
    assert.throws(() => resolveLaunchMode(), /IPSENAV_LAUNCH_MODE/);
  } finally {
    if (before === undefined) delete process.env.IPSENAV_LAUNCH_MODE;
    else process.env.IPSENAV_LAUNCH_MODE = before;
  }
});

test('从 Chromium stderr 认领本次实例的 DevTools 地址（不依赖 port 文件）', () => {
  const text = [
    '[1220/083653.123:INFO:chrome] noise',
    'DevTools listening on ws://127.0.0.1:63831/devtools/browser/d99b6a7e-bef2-48d6-9c17-d583e588c248',
    'DevTools listening on ws://127.0.0.1:63832/devtools/browser/next',
  ].join('\r\n');
  assert.deepEqual(parseDevToolsListeningUrl(text), {
    port: 63832,
    browserWsUrl: 'ws://127.0.0.1:63832/devtools/browser/next',
  });
  assert.deepEqual(parseDevToolsListeningUrl('DevTools listening on ws://[::1]:40123/devtools/browser/x\n'), {
    port: 40123,
    browserWsUrl: 'ws://[::1]:40123/devtools/browser/x',
  });
});

test('stderr 地址解析忽略噪声、非回环地址与非 DevTools 路径', () => {
  assert.equal(parseDevToolsListeningUrl(''), null);
  assert.equal(parseDevToolsListeningUrl('DevTools listening on ws://127.0.0.1:63831'), null);
  assert.equal(parseDevToolsListeningUrl('DevTools listening on wss://127.0.0.1:63831/devtools/browser/x'), null);
  assert.equal(parseDevToolsListeningUrl('DevTools listening on ws://192.0.2.10:63831/devtools/browser/x'), null);
  assert.equal(parseDevToolsListeningUrl('DevTools listening on ws://127.0.0.1:63831/other/x'), null);
});
