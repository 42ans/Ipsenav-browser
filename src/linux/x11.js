/**
 * Linux 私有 X11 显示的纯编码与进程环境。
 *
 * 这里不启动任何程序：显号、Xauthority 与子进程环境可以单独测试。
 * 虚拟显示只供本会话的 Chromium 使用，不使用操作者的 DISPLAY，也不监听 TCP。
 */

import { randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const AUTH_NAME = 'MIT-MAGIC-COOKIE-1';
const FAMILY_WILD = 0xffff;

/** 写 Xauthority v1 的一条 FamilyWild 记录；display 是不带冒号的数字。 */
export function buildXauthority(displayNumber, cookie = randomBytes(16)) {
  const number = Buffer.from(String(displayNumber), 'ascii');
  const name = Buffer.from(AUTH_NAME, 'ascii');
  const data = Buffer.isBuffer(cookie) ? cookie : Buffer.from(cookie);
  const header = Buffer.alloc(2);
  header.writeUInt16BE(FAMILY_WILD, 0);
  const lengths = Buffer.alloc(2);
  const numberLength = Buffer.alloc(2);
  numberLength.writeUInt16BE(number.length, 0);
  const nameLength = Buffer.alloc(2);
  nameLength.writeUInt16BE(name.length, 0);
  const dataLength = Buffer.alloc(2);
  dataLength.writeUInt16BE(data.length, 0);
  return Buffer.concat([header, lengths, numberLength, number, nameLength, name, dataLength, data]);
}

/** Xvfb 的启动参数；显示号已由调用方占用，不交给 Xvfb 代选。 */
export function buildXvfbArgs({ displayNumber, authPath, width, height, transport = 'local' }) {
  const args = [
    `:${displayNumber}`,
    '-screen',
    '0',
    `${width}x${height}x24`,
  ];
  if (transport === 'tcp') {
    // 某些容器（含 WSLg）把 /tmp/.X11-unix 挂成只读，Xvfb 无法在那儿建套接字。
    // 退到仅回环的 TCP 显示，仍要求本次随机的 MIT-MAGIC-Cookie。
    // Xvfb 的 -listen 接协议名而不是地址；这里只开 TCP。是否给它套上
    // 只回环的访问路径由宿主环境决定（普通主机默认始终走 local，不进入此分支）。
    args.push('-nolisten', 'local', '-listen', 'tcp');
  } else {
    args.push('-nolisten', 'tcp');
  }
  args.push('-auth', authPath);
  return args;
}

/** 在 /tmp 的 X11 锁与套接字里找空显示号；真的启动失败仍由调用方重试。 */
export function pickFreeDisplay({ start = 100, attempts = 512, exists = existsSync } = {}) {
  for (let offset = 0; offset < attempts; offset += 1) {
    const number = ((start - 100 + offset) % 64000) + 100;
    if (exists(`/tmp/.X11-unix/X${number}`) || exists(`/tmp/.X${number}-lock`)) continue;
    return number;
  }
  return null;
}

/**
 * /tmp/.X11-unix 是否允许本用户创建套接字。WSLg/某些容器的该目录是只读挂载，
 * 此时 Xvfb 无法走本地传输，只能显式启用带 cookie 的 TCP 回退。
 */
export function canUseUnixDisplayDirectory() {
  if (!existsSync('/tmp/.X11-unix')) {
    try {
      mkdirSync('/tmp/.X11-unix', { mode: 0o1777 });
      chmodSync('/tmp/.X11-unix', 0o1777);
    } catch {
      return false;
    }
  }
  const probe = `/tmp/.X11-unix/.ipsenav-probe-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(probe, '', { flag: 'wx' });
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export function xvfbTcpFallbackEnabled(env = process.env) {
  return env.IPSENAV_XVFB_TCP === '1';
}

/** 从 PATH 找一个可执行文件；只检查当前用户能执行，不跟随 shell alias。 */
export function findExecutable(name, { env = process.env, isExecutable = defaultExecutable } = {}) {
  if (!name) return null;
  if (name.includes('/')) return isExecutable(name) ? name : null;
  for (const directory of String(env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function defaultExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 隔离 Chromium 的子进程环境。
 *
 * DISPLAY/XAUTHORITY 指向本会话的显示；宿主桌面、Wayland、D-Bus 与
 * XDG_RUNTIME_DIR 都不能带进去，否则浏览器仍可能连到用户会话里的服务。
 */
export function isolatedChromeEnvironment(base, { display, authority, runtimeDir }) {
  const child = { ...base };
  for (const key of [
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'WAYLAND_SOCKET',
    'XAUTHORITY',
    'DBUS_SESSION_BUS_ADDRESS',
    'AT_SPI_BUS_ADDRESS',
    'SESSION_MANAGER',
    'DESKTOP_STARTUP_ID',
  ]) {
    delete child[key];
  }
  child.DISPLAY = display.includes(':') ? display : `:${display}`;
  child.XAUTHORITY = authority;
  child.XDG_RUNTIME_DIR = runtimeDir;
  child.XDG_SESSION_TYPE = 'x11';
  return child;
}

/** 供自检与诊断识别本项目的显示名。 */
export function xvfbDisplayLabel(displayNumber) {
  return `xvfb:${displayNumber}`;
}
