import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { constants } from 'node:fs';

import {
  buildXauthority,
  buildXvfbArgs,
  canUseUnixDisplayDirectory,
  isolatedChromeEnvironment,
  pickFreeDisplay,
} from '../src/linux/x11.js';
import { commandMatchesProfile } from '../src/linux/process.js';
import { xvfbHostSupport } from '../src/linux/xvfb.js';
import { resolvePinnedChrome } from '../src/runtime.js';
import { findChrome, resolveLaunchMode } from '../src/chrome.js';
import { Session } from '../src/session.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const linux = process.platform === 'linux';

test('Xauthority 是 FamilyWild、指定显示号的一条随机 cookie 记录', () => {
  const cookie = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  const data = buildXauthority(42, cookie);
  assert.equal(data.readUInt16BE(0), 0xffff);
  assert.equal(data.readUInt16BE(2), 0);
  assert.equal(data.readUInt16BE(4), 2);
  assert.equal(data.subarray(6, 8).toString(), '42');
  assert.equal(data.readUInt16BE(8), 18);
  assert.equal(data.subarray(10, 28).toString(), 'MIT-MAGIC-COOKIE-1');
  assert.equal(data.readUInt16BE(28), 16);
  assert.deepEqual(data.subarray(30), cookie);
});

test('Xvfb 默认禁用 TCP；Unix 目录不可用时才使用带鉴权的 TCP 回退', () => {
  const local = buildXvfbArgs({ displayNumber: 99, authPath: '/tmp/auth', width: 1280, height: 800 });
  assert.ok(local.includes('-nolisten'));
  assert.ok(local.includes('tcp'));
  assert.ok(local.includes('-auth'));
  const tcp = buildXvfbArgs({ displayNumber: 99, authPath: '/tmp/auth', width: 1280, height: 800, transport: 'tcp' });
  assert.ok(tcp.includes('-listen'));
  assert.ok(tcp.includes('tcp'));
  assert.ok(tcp.includes('-nolisten'));
  assert.ok(tcp.includes('local'));
});

test('隔离子进程环境只保留本次显示，不带宿主桌面或会话总线', () => {
  const child = isolatedChromeEnvironment({
    PATH: '/usr/bin',
    HOME: '/home/person',
    DISPLAY: ':0',
    WAYLAND_DISPLAY: 'wayland-0',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/ledger/bus',
    XAUTHORITY: '/home/person/.Xauthority',
    XDG_RUNTIME_DIR: '/run/user/ledger',
  }, { display: ':77', authority: '/private/Xauthority', runtimeDir: '/private/run' });
  assert.equal(child.DISPLAY, ':77');
  assert.equal(child.XAUTHORITY, '/private/Xauthority');
  assert.equal(child.XDG_RUNTIME_DIR, '/private/run');
  assert.equal(child.DBUS_SESSION_BUS_ADDRESS, undefined);
  assert.equal(child.WAYLAND_DISPLAY, undefined);
  assert.equal(child.XDG_SESSION_TYPE, 'x11');
});

test('显示号选择避开已有套接字或锁', () => {
  const used = new Set(['/tmp/.X11-unix/X100', '/tmp/.X101-lock']);
  assert.equal(pickFreeDisplay({ start: 100, exists: (file) => used.has(file) }), 102);
});

test('Chromium 改写 /proc 标题后仍只匹配完整 profile 参数', () => {
  assert.equal(commandMatchesProfile(['chrome', '--user-data-dir=/tmp/run-a'], '/tmp/run-a'), true);
  assert.equal(commandMatchesProfile('chrome --user-data-dir=/tmp/run-a --type=renderer', '/tmp/run-a'), true);
  assert.equal(commandMatchesProfile('chrome --user-data-dir=/tmp/run-ab --type=renderer', '/tmp/run-a'), false);
  assert.equal(commandMatchesProfile('vim /tmp/run-a', '/tmp/run-a'), false);
});

// WSLg 的 X11 套接字目录是只读挂载：只在这类测试环境里显式打开带 cookie 的回退。
if (linux && !canUseUnixDisplayDirectory()) process.env.IPSENAV_XVFB_TCP = '1';
const available = linux && xvfbHostSupport({ force: true }).available;
const repoCache = path.join(ROOT, '.ipsenav', 'cache');
const pinned = linux ? await resolvePinnedChrome({ cacheDir: repoCache }).catch(() => null) : null;
const chromePath = linux ? pinned?.path ?? findChrome() : null;
const skipBrowser = !available || !chromePath;

test('Linux 默认模式随 Xvfb 可用性选择', { skip: !linux }, () => {
  assert.equal(resolveLaunchMode(), available ? 'isolated' : 'headless');
});

test('Linux 默认启动使用私有 Xvfb，页面看到有头 Chrome', { skip: skipBrowser, timeout: 60000 }, async () => {
  const session = await Session.open({ chromePath });
  try {
    assert.equal(session.mode, 'isolated');
    assert.equal(session.chrome.backend, 'xvfb');
    assert.match(session.chrome.desktop, /^xvfb:/);
    const result = await session.eval(`({
      ua: navigator.userAgent,
      webdriver: navigator.webdriver,
      screen: [window.screen.width, window.screen.height],
      outer: [window.outerWidth, window.outerHeight],
      hidden: document.visibilityState,
    })`);
    assert.doesNotMatch(result.ua, /HeadlessChrome/);
    assert.equal(result.webdriver, false);
    assert.ok(result.outer[0] > 0 && result.outer[1] > 0);
    assert.equal(result.hidden, 'visible');
  } finally {
    const dir = session.chrome.profileDir;
    await session.close();
    assert.deepEqual(await import('../src/linux/process.js').then((mod) => mod.findProfilePids(dir)), []);
  }
});

test('Linux 核心进程被强杀后监督进程收掉浏览器与 Xvfb', { skip: skipBrowser, timeout: 60000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-linux-crash-'));
  const target = fileURLToPath(new URL('../test-support/linux-spawn-target.js', import.meta.url));
  const child = spawn(process.execPath, [target], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, IPSENAV_HOME: home, IPSENAV_TEST_CHROME: chromePath },
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  try {
    const ready = await firstJsonLine(child);
    assert.ok(ready.profileDir && ready.hostPid && ready.xvfbPid);
    child.kill('SIGKILL');
    await waitUntil(() => !live(ready.hostPid) && !live(ready.xvfbPid), 10000);
    assert.equal(live(ready.hostPid), false, `监督进程仍在: ${stderr}`);
    assert.equal(live(ready.xvfbPid), false, `Xvfb 仍在: ${stderr}`);
    assert.deepEqual(await findPids(ready.profileDir), []);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

function firstJsonLine(child) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const line = buffer.split('\n')[0];
      if (!line.endsWith('\n') && !buffer.includes('\n')) return;
      try {
        resolve(JSON.parse(line));
      } catch (error) {
        reject(error);
      }
    });
    child.once('exit', (code) => reject(new Error(`测试核心提前退出 (${code})`)));
  });
}

function live(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== 'EPERM') return false;
    return true;
  }
}

async function waitUntil(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function findPids(profileDir) {
  const { findProfilePids } = await import('../src/linux/process.js');
  return findProfilePids(profileDir);
}
