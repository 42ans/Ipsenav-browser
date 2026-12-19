/**
 * Linux 启动前的可诊断条件。只读本机状态，不安装软件、不改沙箱配置。
 */

import { spawnSync } from 'node:child_process';

/** `ldd` 的缺库列表；没有 ldd 或不是动态链接时返回 unknown。 */
export function checkSharedLibraries(binary, { run = spawnSync } = {}) {
  if (!binary) return { checked: false, missing: [] };
  const result = run('ldd', [binary], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  if (result.error || result.status !== 0) {
    return { checked: false, missing: [], detail: String(result.error?.message ?? result.stderr ?? '').trim() };
  }
  const missing = [];
  for (const line of String(result.stdout ?? '').split('\n')) {
    const match = /^\s*(\S+)\s+=>\s+not found/.exec(line);
    if (match) missing.push(match[1]);
  }
  return { checked: true, missing };
}

/** 当前身份是否会让 Chromium 拒绝默认沙箱。 */
export function linuxIdentityReport({ getuid = process.getuid } = {}) {
  let uid = null;
  try {
    uid = typeof getuid === 'function' ? getuid() : null;
  } catch {
    uid = null;
  }
  return { uid, root: uid === 0 };
}
