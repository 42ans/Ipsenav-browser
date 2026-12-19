/**
 * Linux 私有 Xvfb 显示宿主。
 *
 * Xvfb 和 Chromium 由一个独立的监督进程持有：核心进程被强杀后，stdin 管道
 * 关闭，监督进程会收掉两个进程组。这样不需要把进程生命周期交给调用方，
 * 也不会用按 profile 路径广泛匹配的 pkill。
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { canUseUnixDisplayDirectory, findExecutable, xvfbDisplayLabel, xvfbTcpFallbackEnabled } from './x11.js';

const SUPERVISOR = fileURLToPath(new URL('./session-host.js', import.meta.url));
let supportCache = null;

/** Xvfb 是否在 PATH 中；可执行不代表系统库齐全，真正启动仍会报错。 */
export function xvfbHostSupport({ force = false, finder } = {}) {
  if (supportCache && !force && !finder) return supportCache;
  if (process.platform !== 'linux') {
    supportCache = {
      available: false,
      reason: 'Xvfb 只用于 Linux',
      backend: 'xvfb',
      xvfb: null,
    };
    return supportCache;
  }
  const xvfb = finder ? finder() : findExecutable('Xvfb');
  if (!xvfb) {
    supportCache = {
        available: false,
        reason: `没有找到 Xvfb。安装后可用隔离模式（Ubuntu / Debian：sudo apt install xvfb；其它发行版安装同名包）`,
        backend: 'xvfb',
        xvfb: null,
    };
    return supportCache;
  }
  if (!canUseUnixDisplayDirectory() && !xvfbTcpFallbackEnabled()) {
    supportCache = {
      available: false,
      reason:
        'Xvfb 存在，但 /tmp/.X11-unix 不可写，无法建立本地显示套接字。' +
        '修复该目录权限；若要接受带随机 cookie 的 TCP 回退（监听所有本地接口），设置 IPSENAV_XVFB_TCP=1',
      backend: 'xvfb',
      xvfb,
    };
    return supportCache;
  }
  supportCache = { available: true, reason: null, backend: 'xvfb', xvfb };
  return supportCache;
}

/** 启动一个会话监督进程；ready 里返回显示、浏览器 PID 和退出方法。 */
export async function launchOnXvfb({ binary, args, profileDir, width = 1280, height = 800, timeoutMs = 20000 }) {
  if (process.platform !== 'linux') throw new Error('Xvfb 只在 Linux 上可用');
  const support = xvfbHostSupport();
  if (!support.available) throw new Error(support.reason);

  const screenWidth = Math.min(7680, Math.max(1280, width + 128));
  const screenHeight = Math.min(4320, Math.max(800, height + 128));
  const child = spawn(process.execPath, [SUPERVISOR], {
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
    windowsHide: true,
    env: process.env,
  });
  let stderr = '';
  let ready = null;
  let readyResolve;
  let readyReject;
  const readyPromise = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let protocolClosed = false;

  child.stderr.setEncoding('utf8');
  child.stdin.on('error', () => {});
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-8000);
  });
  child.on('error', (error) => {
    stderr += `\nsupervisor spawn error: ${error.message}`;
    if (!ready) readyReject(error);
  });
  child.on('exit', (code, signal) => {
    protocolClosed = true;
    if (!ready) {
      readyReject(new Error(`Xvfb 监督进程提前退出（code=${code ?? '-'}, signal=${signal ?? '-'}）${stderr ? `：${stderr}` : ''}`));
    }
  });

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      stderr = (stderr + `\ninvalid host message: ${line.slice(0, 200)}`).slice(-8000);
      return;
    }
    if (!ready) {
      if (message.ok) {
        ready = message;
        readyResolve(message);
      } else {
        readyReject(new Error(`Xvfb 宿主启动失败：${message.error ?? '未知原因'}`));
      }
      return;
    }
    if (message.event === 'chrome-stderr') {
      stderr = (stderr + message.text).slice(-8000);
    } else if (message.event === 'xvfb-stderr') {
      stderr = (stderr + message.text).slice(-8000);
    }
  });

  try {
    child.stdin.write(`${JSON.stringify({ binary, args, profileDir, screenWidth, screenHeight })}\n`);
    await withTimeout(readyPromise, timeoutMs, '等待 Xvfb 宿主就绪超时');
  } catch (error) {
    try {
      child.stdin.write('{"command":"quit"}\n');
    } catch {
      // 监督进程可能已退出
    }
    child.kill('SIGTERM');
    throw error;
  }

  const stop = onceAsync(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.stdin.write('{"command":"quit"}\n');
      child.stdin.end();
    } catch {
      // 已经退出
    }
    if (await waitForExit(child, 6000)) return;
    child.kill('SIGTERM');
    if (await waitForExit(child, 2000)) return;
    child.kill('SIGKILL');
    await waitForExit(child, 1000);
  });

  return {
    pid: Number(ready.chromePid),
    desktop: ready.desktop ?? xvfbDisplayLabel(ready.displayNumber),
    hostPid: child.pid,
    xvfbPid: ready.xvfbPid,
    job: true,
    backend: 'xvfb',
    transport: ready.transport,
    stderr: () => stderr,
    stop,
  };
}

function onceAsync(fn) {
  let promise = null;
  return () => {
    if (!promise) promise = fn();
    return promise;
  };
}

function withTimeout(promise, timeoutMs, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${message}（${Math.round(timeoutMs / 1000)}s）`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(value);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

export const XVFB_SUPERVISOR = SUPERVISOR;
