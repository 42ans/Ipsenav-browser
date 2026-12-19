/**
 * 按 Chromium 的完整命令行参数找到本工具启动的进程。
 *
 * 不用 pkill -f 的路径子串：那会命中恰好打开同一目录的编辑器或日志命令。
 * 这里只认 /proc/<pid>/cmdline 中独立出现的 `--user-data-dir=<profileDir>`。
 */

import { readdir, readFile } from 'node:fs/promises';

export function commandMatchesProfile(argv, profileDir) {
  const text = Array.isArray(argv) ? argv.join('\0') : String(argv ?? '');
  const needle = `--user-data-dir=${profileDir}`;
  // Chromium 在 Linux 会把进程标题写回 /proc/<pid>/cmdline，参数之间的 NUL
  // 可能变成空格。仍按完整参数和边界匹配，避免把同前缀的另一个目录当成自己。
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    const before = at === 0 ? '\0' : text[at - 1];
    const after = text[at + needle.length] ?? '\0';
    if ((before === '\0' || /\s/.test(before)) && (after === '\0' || /\s/.test(after))) return true;
  }
  return false;
}

export async function findProfilePids(profileDir, { procRoot = '/proc', selfPid = process.pid } = {}) {
  let entries = [];
  try {
    entries = await readdir(procRoot);
  } catch {
    return [];
  }
  const found = [];
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === selfPid) continue;
    let raw;
    try {
      raw = await readFile(`${procRoot}/${name}/cmdline`, 'utf8');
    } catch {
      continue;
    }
    if (commandMatchesProfile(raw, profileDir)) found.push(pid);
  }
  return found;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** 先 TERM，短暂等待后只对仍未退出的同一批 PID 补 KILL。 */
export async function killProfileProcesses(profileDir, { graceMs = 1500, procRoot = '/proc' } = {}) {
  const pids = await findProfilePids(profileDir, { procRoot });
  if (pids.length === 0) return [];
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // 已退出
    }
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && pids.some(alive)) await delay(50);
  for (const pid of pids) {
    if (!alive(pid)) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 已退出
    }
  }
  return pids;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
