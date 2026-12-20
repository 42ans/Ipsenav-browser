/**
 * 项目落盘位置统一在这里解析。
 *
 * 主目录（home）的优先级：
 * 1. IPSENAV_HOME；命令行或直接启动进程未设置时继承当前工作目录；
 *    DSH 插件在每次工具调用前把 IPSENAV_HOME 设成会话工作区；
 * 2. 当前主目录不可读写时，退化到包根；
 * 3. 包根仍不可读写时，退化到系统临时目录。
 *
 * 状态目录始终是 <主目录>/.ipsenav，config.json 在这里；profile 默认在同级
 * profiles/，可用 config.json 的 profileHome 或 IPSENAV_PROFILE_HOME 改到别处，
 * 环境变量优先。所有读写判定都用真实探测，不靠权限位猜测。
 */

import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureConfig } from './config.js';
import { Codes, IpsenavError } from './errors.js';
import { STATE_DIR_NAME, env } from './identity.js';

export const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

/** 在目录里真实写入、读回并删除探针；不创建目录。 */
export function probeReadWrite(dir) {
  let probe = null;
  try {
    if (!statSync(dir).isDirectory()) return false;
    readdirSync(dir);
    probe = path.join(dir, `.write-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    writeFileSync(probe, 'ok', { encoding: 'utf8', flag: 'wx' });
    if (readFileSync(probe, 'utf8') !== 'ok') return false;
    return true;
  } catch {
    return false;
  } finally {
    if (probe) {
      try {
        rmSync(probe, { force: true });
      } catch {
        // 清理失败不影响已经得出的结论
      }
    }
  }
}

/** 建目录（含父级）并确认可读写。 */
export function ensureReadWrite(dir) {
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return false;
  }
  return probeReadWrite(dir);
}

/**
 * 选择实际使用的主目录与状态目录。纯函数，测试可以注入探测逻辑。
 * @returns {{home: string, stateDir: string, source: 'env'|'cwd'|'package'|'temp'}}
 */
export function resolveStorage({
  explicitHome,
  cwd = process.cwd(),
  packageRoot = ROOT,
  tempRoot = os.tmpdir(),
  probe = ensureReadWrite,
} = {}) {
  const requested = path.resolve(cwd, explicitHome || '.');
  const candidates = [
    { home: requested, source: explicitHome ? 'env' : 'cwd' },
    { home: path.resolve(packageRoot), source: 'package' },
    { home: path.resolve(tempRoot), source: 'temp' },
  ];
  const tried = new Set();
  for (const candidate of candidates) {
    const stateDir = path.join(candidate.home, STATE_DIR_NAME);
    const key = process.platform === 'win32' ? stateDir.toLowerCase() : stateDir;
    if (tried.has(key)) continue;
    tried.add(key);
    if (probe(stateDir)) return { ...candidate, stateDir };
  }
  throw new IpsenavError(
    Codes.CONTAINER_ERROR,
    `找不到可读写的状态目录：主目录、包根与临时目录下的 ${STATE_DIR_NAME} 都不可用`,
  );
}

const explicitHome = env('HOME');
const storage = resolveStorage({ explicitHome, cwd: process.cwd() });

/** 实际生效的主目录：显式 / 继承的工作目录，或退化后的包根 / 临时目录。 */
export const HOME_DIR = storage.home;
/** 状态根目录（配置、缓存、下载都在这里；profile 由单独配置决定）。 */
export const STATE_DIR = storage.stateDir;
/** 主目录来源：env / cwd / package / temp。 */
export const STATE_DIR_SOURCE = storage.source;

const loaded = ensureConfig({ stateDir: STATE_DIR, homeDir: HOME_DIR });
/** 本次使用的配置文件。 */
export const CONFIG_FILE = loaded.file;
/** 启动时读到的配置值。运行中的写入通过 config.js 合并，不原地修改这个对象。 */
export const CONFIG = loaded.value;

const envProfileHome = env('PROFILE_HOME');
const configuredProfileHome = envProfileHome ?? CONFIG.profileHome;
/** profileHome 的来源：IPSENAV_PROFILE_HOME（env）或 config.json（config）。 */
export const PROFILE_HOME_SOURCE = envProfileHome ? 'env' : 'config';
/** 实际 profile 根；相对路径以生效的主目录为基准。 */
export const PROFILE_HOME = path.resolve(HOME_DIR, configuredProfileHome);
/** 一次性的与持久 profile 都在这个根下。 */
export const PROFILES_DIR = PROFILE_HOME;
/** 一次性会话的 profile 根（`run-*`，关闭即删）。 */
export const TEMP_PROFILES_DIR = path.join(PROFILES_DIR, 'temp');
export const CACHE_DIR = path.join(STATE_DIR, 'cache');
export const DOWNLOADS_DIR = path.join(STATE_DIR, 'downloads');
/** 临时文件（OCR 截图/结果）；会话结束或异常时由调用方清理。 */
export const TMP_DIR = path.join(STATE_DIR, 'tmp');

/** 产物目录：包根作为主目录时放在仓库里（便于查看），否则跟状态目录走。 */
export const OUT_DIR = STATE_DIR_SOURCE === 'package' ? path.join(ROOT, 'out') : path.join(STATE_DIR, 'out');
export const FIXTURES_DIR = path.join(ROOT, 'fixtures');
