/**
 * 隔离桌面：让 Chrome 以"有头"启动，但窗口落在 Windows 的**非输入桌面**上。
 *
 * 非输入桌面不参与合成，也不需要 `SwitchDesktop` 就能创建，所以：
 * - 窗口真实存在（真实 GPU、真实焦点、真实 `screen`/`outerWidth`），页面看到的是有头环境；
 * - 操作者屏幕上不会出现窗口，任务栏 / Alt+Tab / 截图里也没有它；
 * - 真实键鼠只投给输入桌面，不会误触这个浏览器。
 *
 * 实现上不需要编译任何东西：用系统自带的 Windows PowerShell 5.1 + `Add-Type` 内联
 * P/Invoke（`CreateDesktop` + `CreateProcess` 的 `lpDesktop`）。宿主进程常驻只是为了
 * 持有桌面句柄与 Job 对象；stdin 收到 `quit` 或父进程消失（EOF）时收尾，保证不留进程。
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DESKTOP_PREFIX, LAUNCH_FILE, env } from './identity.js';

/** 宿主脚本路径（随包分发，纯 ASCII）。 */
export const DESKTOP_SCRIPT = fileURLToPath(new URL('./win/hidden-desktop.ps1', import.meta.url));

/** PowerShell 可执行文件；可用环境变量覆盖（例如指向 pwsh）。 */
export function powershellExe() {
  return env('POWERSHELL') || 'powershell';
}

let supportCache = null;

/**
 * 隔离桌面是否可用。
 * @param {{force?: boolean}} [options]
 * @returns {{available: boolean, reason: string|null, powershell: string, script: string}}
 */
export function desktopHostSupport({ force = false } = {}) {
  if (supportCache && !force) return supportCache;

  const base = { powershell: powershellExe(), script: DESKTOP_SCRIPT };
  if (process.platform !== 'win32') {
    supportCache = { ...base, available: false, reason: '隔离桌面仅支持 Windows' };
    return supportCache;
  }
  if (!existsSync(DESKTOP_SCRIPT)) {
    supportCache = { ...base, available: false, reason: `缺少宿主脚本: ${DESKTOP_SCRIPT}` };
    return supportCache;
  }

  const probe = spawnSync(
    powershellExe(),
    ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (probe.error || probe.status !== 0) {
    const detail = `${probe.error?.message ?? ''}${probe.stderr ?? ''}`.trim().slice(0, 300);
    supportCache = { ...base, available: false, reason: `PowerShell 不可用${detail ? `：${detail}` : ''}` };
    return supportCache;
  }
  const major = Number(String(probe.stdout ?? '').trim());
  if (!Number.isFinite(major) || major < 5) {
    supportCache = { ...base, available: false, reason: `PowerShell 版本过低: ${String(probe.stdout ?? '').trim()}` };
    return supportCache;
  }

  supportCache = { ...base, available: true, reason: null };
  return supportCache;
}

/** 每会话一个桌面名；随机后缀让它在枚举里不显眼，也不与上一次撞名。 */
export function desktopName(prefix = DESKTOP_PREFIX) {
  return `${prefix}-${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** 写给宿主脚本的启动配置（单独导出便于单测编码/路径处理）。 */
export function buildDesktopConfig({ binary, args, desktop, profileDir }) {
  // 配置只交给 Windows 宿主；即使测试跑在 POSIX 上，也要按 Windows 路径分隔符取目录。
  return { exe: binary, args, desktop, cwd: path.win32.dirname(binary), profileDir };
}

/**
 * 在新建的桌面上启动一个进程（只用于我们的 pinned Chrome）。
 *
 * @param {{binary: string, args: string[], profileDir: string, desktop?: string, timeoutMs?: number}} options
 * @returns {Promise<{pid: number, desktop: string, hostPid: number, job: boolean, stop: () => Promise<void>}>}
 */
export async function launchOnDesktop({ binary, args, profileDir, desktop, timeoutMs = 20000 }) {
  const support = desktopHostSupport();
  if (!support.available) throw new Error(support.reason ?? '隔离桌面不可用');

  const name = desktop ?? desktopName();
  const configPath = path.join(profileDir, LAUNCH_FILE);
  await writeFile(configPath, `${JSON.stringify(buildDesktopConfig({ binary, args, desktop: name, profileDir }))}\n`, 'utf8');

  const host = spawn(
    support.powershell,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', support.script, '-ConfigJson', configPath],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );

  let stderr = '';
  host.stderr?.on('data', (chunk) => {
    stderr += chunk.toString().slice(0, 4000);
  });
  host.on('error', (error) => {
    stderr += `\nspawn error: ${error.message}`;
  });

  let hostExited = false;
  host.once('exit', () => {
    hostExited = true;
  });

  try {
    const ready = await new Promise((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error(`隔离桌面宿主 ${Math.round(timeoutMs / 1000)}s 未就绪`)), timeoutMs);

      const onData = (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            clearTimeout(timer);
            host.stdout.off('data', onData);
            resolve(parsed);
            return;
          } catch {
            stderr += `\nhost stdout: ${line.slice(0, 200)}`;
          }
        }
      };

      host.stdout.on('data', onData);
      host.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`隔离桌面宿主提前退出（code ${code}）${stderr ? `：${stderr.slice(0, 800)}` : ''}`));
      });
    });

    if (!ready.ok) throw new Error(`隔离桌面启动失败：${ready.error ?? '未知原因'}`);

    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      if (!hostExited) {
        try {
          host.stdin.write('quit\n');
        } catch {
          // 宿主可能已退出
        }
        // 等宿主自己收尾；超时才 taskkill。定时器必须在宿主退出时清掉，
        // 否则 Node 的事件循环会被这个 6s 的 setTimeout 拖住（CLI 会凭空慢 5 秒）。
        const exited = host.exitCode !== null
          ? true
          : await new Promise((resolve) => {
              const timer = setTimeout(() => resolve(false), 6000);
              host.once('exit', () => {
                clearTimeout(timer);
                resolve(true);
              });
            });
        if (!exited) {
          spawnSync('taskkill', ['/PID', String(host.pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' });
          hostExited = true;
        }
      }
    };

    // 配置里含 profile 路径（可能带空格/中文），宿主读完即可删除。
    await unlink(configPath).catch(() => {});

    return {
      pid: Number(ready.pid),
      desktop: String(ready.desktop ?? name),
      hostPid: Number(ready.hostPid ?? host.pid),
      job: Boolean(ready.job),
      stop,
    };
  } catch (error) {
    await unlink(configPath).catch(() => {});
    try {
      spawnSync('taskkill', ['/PID', String(host.pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' });
    } catch {
      // ignore
    }
    throw error;
  }
}

/** 读宿主脚本首行，确认它确实是纯 ASCII（PowerShell 5.1 无 BOM 时的编码前提）。 */
export async function readDesktopScript() {
  return readFile(DESKTOP_SCRIPT, 'utf8');
}
