#!/usr/bin/env node
/**
 * Linux 会话监督进程（内部程序，不是公开 CLI）。
 *
 * 一个进程持有本会话的 Xvfb 与 Chromium 两个进程组。它从 stdin 接收启动配置；
 * 核心正常关闭时发送 {"command":"quit"}，核心被强杀时管道 EOF 会触发同一收尾。
 */

import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { TMP_DIR } from '../paths.js';
import {
  buildXauthority,
  buildXvfbArgs,
  canUseUnixDisplayDirectory,
  isolatedChromeEnvironment,
  pickFreeDisplay,
  xvfbTcpFallbackEnabled,
  xvfbDisplayLabel,
} from './x11.js';

let config = null;
let xvfb = null;
let xvfbNumber = null;
let chrome = null;
let sessionDir = null;
let authPath = null;
let stopping = null;

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  if (!config) {
    try {
      config = JSON.parse(line);
    } catch {
      void fail('监督进程收到无效配置');
      return;
    }
    void start(config).catch((error) => fail(error.message));
    return;
  }
  try {
    const message = JSON.parse(line);
    if (message.command === 'quit') void shutdown(0);
  } catch {
    // 未知控制消息忽略，不让宿主因协议杂讯崩溃
  }
});
input.on('close', () => {
  if (!stopping) void shutdown(0);
});
process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));
process.on('SIGHUP', () => void shutdown(0));
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', () => {
    if (!stopping) void shutdown(0);
  });
}

async function start(settings) {
  if (!settings?.binary || !Array.isArray(settings.args) || !settings.profileDir) {
    throw new Error('监督进程缺少 binary / args / profileDir');
  }
  mkdirSync(TMP_DIR, { recursive: true });
  sessionDir = mkdtempSync(path.join(TMP_DIR, 'x11-'));
  chmodSync(sessionDir, 0o700);
  authPath = path.join(sessionDir, 'Xauthority');
  const transport = canUseUnixDisplayDirectory() ? 'local' : xvfbTcpFallbackEnabled() ? 'tcp' : null;
  if (!transport) throw new Error('Xvfb 的本地显示目录不可写，且未启用 IPSENAV_XVFB_TCP=1');

  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    xvfbNumber = pickFreeDisplay({ start: 100 + randomInt(0, 50000), attempts: 512 });
    if (xvfbNumber === null) throw new Error('找不到空闲的 X 显示号');
    writeFileSync(authPath, buildXauthority(xvfbNumber), { mode: 0o600 });
    try {
      xvfb = await startXvfb(settings, xvfbNumber, transport);
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      xvfb = null;
    }
  }
  if (lastError) throw lastError;
  if (stopping) return;

  xvfb.once('exit', () => {
    if (!stopping) void shutdown(0);
  });

  chrome = spawn(settings.binary, settings.args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
    env: isolatedChromeEnvironment(process.env, {
      display: transport === 'tcp' ? `127.0.0.1:${xvfbNumber}` : `:${xvfbNumber}`,
      authority: authPath,
      runtimeDir: sessionDir,
    }),
  });
  chrome.stderr?.setEncoding('utf8');
  chrome.stderr?.on('data', (chunk) => send({ event: 'chrome-stderr', text: chunk }));
  await new Promise((resolve, reject) => {
    chrome.once('spawn', resolve);
    chrome.once('error', reject);
  });
  if (stopping) return;

  send({
    ok: true,
    chromePid: chrome.pid,
    xvfbPid: xvfb.pid,
    displayNumber: xvfbNumber,
    desktop: xvfbDisplayLabel(xvfbNumber),
    transport,
  });
}

async function startXvfb(settings, displayNumber, transport) {
  const child = spawn('Xvfb', buildXvfbArgs({
    displayNumber,
    authPath,
    width: settings.screenWidth ?? 1280,
    height: settings.screenHeight ?? 800,
    transport,
  }), {
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
    env: process.env,
  });
  let stderr = '';
  let spawnError = null;
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.once('error', (error) => {
    spawnError = error;
  });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (spawnError) throw new Error(`Xvfb 启动失败：${spawnError.message}`);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Xvfb 提前退出（code=${child.exitCode ?? '-'}, signal=${child.signalCode ?? '-'}）${stderr ? `：${stderr.trim().slice(-400)}` : ''}`);
    }
    let ready = false;
    if (transport === 'tcp') {
      ready = existsSync(`/tmp/.X${displayNumber}-lock`) && await canConnect(6000 + displayNumber);
    } else {
      ready = existsSync(`/tmp/.X11-unix/X${displayNumber}`);
    }
    if (ready) {
      child.removeAllListeners('error');
      child.on('error', () => {});
      child.stderr?.on('data', (chunk) => send({ event: 'xvfb-stderr', text: chunk }));
      return child;
    }
    await delay(25);
  }
  await terminateGroup(child.pid, 500);
  throw new Error(`Xvfb 在本会话显示上未就绪${stderr ? `：${stderr.trim().slice(-400)}` : ''}`);
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), 300);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function send(message) {
  if (!process.stdout.writable) return;
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  } catch {
    // 父进程已经离开，输入管道关闭会负责收尾
  }
}

async function fail(message) {
  if (stopping) return;
  send({ ok: false, error: message });
  await cleanup();
  process.exit(1);
}

function shutdown(code = 0) {
  if (stopping) return stopping;
  stopping = (async () => {
    try {
      input.close();
    } catch {
      // ignore
    }
    await cleanup();
    process.exit(code);
  })();
  return stopping;
}

async function cleanup() {
  await terminateGroup(chrome?.pid, 3500);
  await terminateGroup(xvfb?.pid, 3500);
  chrome = null;
  xvfb = null;
  if (sessionDir) rmSync(sessionDir, { recursive: true, force: true });
  sessionDir = null;
}

function groupAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function terminateGroup(pid, graceMs) {
  if (!groupAlive(pid)) return;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!groupAlive(pid)) return;
    await delay(50);
  }
  if (groupAlive(pid)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // 已经退出
    }
  }
  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline && groupAlive(pid)) await delay(25);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
