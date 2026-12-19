/**
 * 隔离显示的统一入口。
 *
 * Windows 使用非输入桌面；Linux 使用私有 Xvfb。两者都只负责把有头
 * Chromium 放进看不见的环境，输入仍走 CDP，调用方不感知平台细节。
 */

import { desktopHostSupport, launchOnDesktop } from './desktop.js';
import { xvfbHostSupport, launchOnXvfb } from './linux/xvfb.js';

export function displayHostSupport(options = {}) {
  if (process.platform === 'win32') {
    return { ...desktopHostSupport(options), backend: 'windows-desktop' };
  }
  if (process.platform === 'linux') return xvfbHostSupport(options);
  return {
    available: false,
    reason: '隔离显示只支持 Windows 与 Linux',
    backend: 'none',
  };
}

export async function launchOnDisplay(options) {
  if (process.platform === 'win32') {
    return { ...(await launchOnDesktop(options)), backend: 'windows-desktop' };
  }
  if (process.platform === 'linux') return launchOnXvfb(options);
  throw new Error('这个平台没有隔离显示后端');
}
