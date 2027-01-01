/**
 * 持久 profile：一个名字一个文件夹。
 *
 * 布局：
 *   <PROFILES_DIR>/temp/run-*   一次性会话，关闭即删
 *   <PROFILES_DIR>/<name>/      命名 profile，跨会话保留登录态与扩展存储
 *
 * 这里只管"目录、名字、锁"三件事，不碰 Chrome。锁是给同一台机器上的
 * 同名会话用的：第二个进程明确失败，而不是静默复用已经开着的浏览器
 * （那样两个会话会抢标签页和焦点，出错很难查）。
 */

import { mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PROFILES_DIR } from './paths.js';
import { IpsenavError, Codes } from './errors.js';
import { LOCK_FILE, NAME } from './identity.js';

/** 锁文件名；Chrome 不读它，放在 profile 根下即可。 */
export { LOCK_FILE };

/** 名字规则：小写字母数字开头，允许 `._-`，最长 32。Windows 大小写不敏感，统一小写。 */
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;

/** 保留名：`temp` 是临时会话的根，`run-` 前缀是临时目录。 */
const RESERVED_NAMES = new Set(['temp']);

/** 校验并归一化 profile 名；不合法直接报错，不猜、不自动改名。 */
export function normalizeProfileName(name) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'profile 名字不能为空（例：--profile work）');
  }
  const value = name.trim().toLowerCase();
  if (!NAME_PATTERN.test(value)) {
    throw new IpsenavError(
      Codes.INVALID_ARGUMENT,
      `profile 名字不合法: ${name}（1–32 位，小写字母或数字开头，只含 a-z 0-9 . _ -）`,
    );
  }
  if (RESERVED_NAMES.has(value) || value.startsWith('run-')) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `profile 名字是保留名: ${value}（temp / run- 开头留给一次性会话）`);
  }
  return value;
}

/** 命名 profile 的绝对路径。 */
export function resolveProfileDir(name) {
  return path.join(PROFILES_DIR, normalizeProfileName(name));
}

/** 判断锁是不是本机的（锁文件来自别的机器时不敢当作自己的）。 */
function sameHost(host) {
  return !host || host === os.hostname();
}

/** pid 是否还活着；EPERM 表示进程存在但没权限发信号，也算活着。 */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** 读锁文件；不存在/损坏都返回 null（损坏按陈旧处理）。 */
export async function readProfileLock(dir) {
  try {
    const text = await readFile(path.join(dir, LOCK_FILE), 'utf8');
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    // 这个名字没有锁，或锁文件损坏（损坏按陈旧处理）
    return null;
  }
}

/**
 * 清掉上次崩溃留下的 Chrome 单例文件。
 *
 * `SingletonLock` 会让 Chrome 认为 profile 仍被占用而拒绝启动；
 * `DevToolsActivePort` 是上一次的端口号，留着会让快速启动读到旧端口、连错实例。
 * 只在确认旧锁的主进程已死后调用。
 */
export async function clearStaleChromeArtifacts(dir) {
  for (const file of ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort']) {
    await rm(path.join(dir, file), { force: true }).catch(() => {});
  }
}

/**
 * 获取 profile 锁。
 *
 * - 成功返回 `{path, pid, startedAt, release}`；
 * - 被活着的进程占用时抛 `PROFILE_BUSY`（消息里带 pid 与开始时间）；
 * - 陈旧锁（pid 已死或文件损坏）自动接管，并清掉 Chrome 的遗留单例文件。
 */
export async function acquireProfileLock(dir, { name } = {}) {
  await mkdir(dir, { recursive: true });
  const lockPath = path.join(dir, LOCK_FILE);
  const takeoverPath = `${lockPath}.takeover`;
  const startedAt = new Date().toISOString();
  const payload = `${JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    startedAt,
    name: name ?? path.basename(dir),
    dir,
  })}\n`;

  const label = name ?? path.basename(dir);
  const busy = (holder) =>
    new IpsenavError(
      Codes.PROFILE_BUSY,
      `profile "${label}" 正被占用：pid ${holder.pid} 从 ${holder.startedAt ?? '未知时间'} 起在使用。` +
        `换一个 --profile，或等那个会话结束（确认进程已死后可运行 ${NAME} cleanup 清锁）。`,
      { pid: holder.pid, startedAt: holder.startedAt ?? null, profile: label },
    );

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(payload);
      await handle.close();
      return {
        path: lockPath,
        pid: process.pid,
        startedAt,
        release: () => releaseProfileLock(dir),
      };
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw new IpsenavError(Codes.CONTAINER_ERROR, `无法创建 profile 锁 ${lockPath}: ${error.message}`);
      }
    }

    // 锁在，但持有者可能已经死了。别人的活锁优先报告；没有别人的才看自己的——
    // 同进程重复打开同一个 profile 也要拒绝。
    const holder = await readProfileLock(dir);
    if (holder && sameHost(holder.host) && isPidAlive(holder.pid)) throw busy(holder);

    // 陈旧锁：主进程已经不在（或锁文件损坏）。接管前先拿一个短暂的
    // takeover 锁，避免两个争用者同时把对方刚建好的新锁当成旧锁删掉。
    let takeover = null;
    try {
      takeover = await open(takeoverPath, 'wx');
    } catch (error) {
      if (error.code === 'EEXIST') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        continue; // 另一个争用者正在接管，稍后重读锁
      }
      throw new IpsenavError(Codes.CONTAINER_ERROR, `无法创建 profile 接管锁 ${takeoverPath}: ${error.message}`);
    } finally {
      // 真正的清理在下面；这里只处理打开失败
    }
    try {
      const current = await readProfileLock(dir);
      if (current && sameHost(current.host) && isPidAlive(current.pid)) continue; // 别人抢先拿到，下次循环会报告 BUSY
      await rm(lockPath, { force: true }).catch(() => {});
      await clearStaleChromeArtifacts(dir);
      try {
        const handle = await open(lockPath, 'wx');
        await handle.writeFile(payload);
        await handle.close();
        return {
          path: lockPath,
          pid: process.pid,
          startedAt,
          release: () => releaseProfileLock(dir),
        };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        // 没抢到：回到循环开头重新判断
      }
    } finally {
      await takeover.close().catch(() => {});
      await rm(takeoverPath, { force: true }).catch(() => {});
    }
  }

  throw new IpsenavError(Codes.PROFILE_BUSY, `profile "${name ?? path.basename(dir)}" 的锁反复争用，请稍后重试`);
}

/**
 * 释放锁；只删自己写的锁，别把别人的会话踢掉。
 */
export async function releaseProfileLock(dir) {
  const lockPath = path.join(dir, LOCK_FILE);
  let value = null;
  try {
    value = JSON.parse(await readFile(lockPath, 'utf8'));
  } catch {
    return false; // 没有这个锁，或已损坏
  }
  if (value && value.pid !== process.pid) return false; // 别人的锁
  await rm(lockPath, { force: true }).catch(() => {});
  return true;
}

/**
 * 列出命名 profile（`temp` 与 `run-*` 不算）。
 *
 * 不统计体积：Chrome profile 会到几百 MB、上万文件，扫一遍纯属拖慢工具；
 * 用目录 mtime 表示"最后使用"就够了。
 */
export async function listProfiles() {
  let entries = [];
  try {
    entries = await readdir(PROFILES_DIR, { withFileTypes: true });
  } catch {
    return [];
  }

  const result = [];
  const collect = async (baseDir, engine, only = entries) => {
    for (const entry of only) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'temp' || entry.name.startsWith('run-') || entry.name.startsWith('ff-run-')) continue;
      if (entry.name.startsWith('.')) continue;
      const dir = path.join(baseDir, entry.name);
      let info;
      try {
        info = await stat(dir);
      } catch {
        continue;
      }
      const lock = await readProfileLock(dir);
      const lockInfo = lock
        ? {
            pid: lock.pid ?? null,
            startedAt: lock.startedAt ?? null,
            host: lock.host ?? null,
            alive: sameHost(lock.host) && isPidAlive(lock.pid),
          }
        : null;
      result.push({
        name: entry.name,
        dir,
        lastUsedAt: new Date(info.mtimeMs).toISOString(),
        locked: Boolean(lockInfo?.alive),
        lock: lockInfo,
        ...(engine === 'firefox' ? { engine: 'firefox' } : {}),
      });
    }
  };
  await collect(PROFILES_DIR, 'chromium');
  try {
    const firefoxEntries = await readdir(path.join(PROFILES_DIR, '.firefox'), { withFileTypes: true });
    await collect(path.join(PROFILES_DIR, '.firefox'), 'firefox', firefoxEntries);
  } catch {
    // 没有 Firefox profile 命名空间
  }
  result.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

/**
 * 清掉"主进程已经不在"的锁（`cleanup` 用）。
 * 只删锁文件与 Chrome 遗留单例文件，**不动 profile 数据**；活着的锁一律跳过。
 */
export async function clearStaleLocks() {
  const profiles = await listProfiles();
  const cleared = [];
  for (const item of profiles) {
    if (!item.lock || item.lock.alive) continue;
    await rm(path.join(item.dir, LOCK_FILE), { force: true }).catch(() => {});
    await clearStaleChromeArtifacts(item.dir);
    cleared.push(item.name);
  }
  return cleared;
}

/** 删除一个命名 profile（连带 cookie/登录态）。被占用时拒绝。 */
export async function removeProfile(name) {
  const dir = resolveProfileDir(name);
  let info;
  try {
    info = await stat(dir);
  } catch {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `profile "${name}" 不存在（${dir}）`);
  }
  if (!info.isDirectory()) throw new IpsenavError(Codes.INVALID_ARGUMENT, `profile 路径不是目录: ${dir}`);

  const lock = await readProfileLock(dir);
  if (lock && sameHost(lock.host) && isPidAlive(lock.pid)) {
    throw new IpsenavError(
      Codes.PROFILE_BUSY,
      `profile "${name}" 正被 pid ${lock.pid} 使用，先结束那个会话再删`,
      { pid: lock.pid, profile: name },
    );
  }

  await rmWithRetry(dir);
  return { name, dir };
}

/**
 * Windows 上 Chrome 退出后文件句柄还会占用一两秒；删登录态必须给足重试窗口，
 * 否则用户会看到 EBUSY 这种没法行动的错误。
 */
async function rmWithRetry(dir, attempts = 25, delayMs = 250) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 2 });
      return;
    } catch (error) {
      if (i === attempts - 1) {
        throw new IpsenavError(
          Codes.PROFILE_BUSY,
          `删除 profile 目录失败（可能仍有 Chrome 进程占用）：${dir}；关闭相关会话后重试`,
          { dir },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
