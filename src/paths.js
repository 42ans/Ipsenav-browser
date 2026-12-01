/**
 * 项目内所有落盘位置都收敛在这里，避免写到用户目录。
 *
 * 解析顺序（0.17 起只认 `.ipsenav`，旧名目录不再识别）：
 * 1. `IPSENAV_HOME`：显式指定，优先级最高（测试、共享缓存、只读安装时用）；
 * 2. 包根下的 `.ipsenav`（存在且可写）：默认，便携，跟着仓库/解压目录走；
 * 3. 包根下新建 `.ipsenav`：全新解压/只读安装的默认落点；
 * 4. 用户主目录下的 `.ipsenav`：包根不可写时的回落（全局安装、npx 缓存只读）。
 *
 * 判定"可写"用真实的探测写入，而不是猜权限位——Windows 的 ACL 与 WSL 的挂载
 * 都不能靠 mode 位判断。
 */
import { accessSync, constants, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { STATE_DIR_NAME, env } from './identity.js';

export const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

/** 目录存在且真的能写（不创建）。 */
function canWrite(dir) {
  if (!existsSync(dir)) return false;
  try {
    accessSync(dir, constants.W_OK);
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    writeFileSync(probe, 'ok');
    rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 建目录再探可写。 */
function ensureWritable(dir) {
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return false;
  }
  return canWrite(dir);
}

function resolveStateDir() {
  const explicit = env('HOME');
  if (explicit) {
    const dir = path.resolve(explicit);
    mkdirSync(dir, { recursive: true });
    return { dir, source: 'env' };
  }

  const existing = path.join(ROOT, STATE_DIR_NAME);
  if (canWrite(existing)) return { dir: existing, source: 'package' };

  if (ensureWritable(existing)) return { dir: existing, source: 'package' };

  const homeNew = path.join(os.homedir(), STATE_DIR_NAME);
  mkdirSync(homeNew, { recursive: true });
  return { dir: homeNew, source: 'home' };
}

const state = resolveStateDir();

/** 状态根目录（profile、缓存、下载都在这下面）。 */
export const STATE_DIR = state.dir;
/** 状态目录是怎么选出来的：env / package / home。 */
export const STATE_DIR_SOURCE = state.source;

/** 浏览器 profile 根：`<PROFILES_DIR>/<name>` 是命名 profile，`<PROFILES_DIR>/temp` 放一次性会话。 */
export const PROFILES_DIR = path.join(STATE_DIR, 'profiles');
/** 一次性会话的 profile 根（`run-*`，关闭即删）。与命名 profile 分开放，清理不会误伤登录态。 */
export const TEMP_PROFILES_DIR = path.join(PROFILES_DIR, 'temp');
export const CACHE_DIR = path.join(STATE_DIR, 'cache');
export const DOWNLOADS_DIR = path.join(STATE_DIR, 'downloads');
/** 临时文件（OCR 截图/结果）；会话结束或异常时由调用方清理。 */
export const TMP_DIR = path.join(STATE_DIR, 'tmp');

/** 产物目录：包根可写时放在仓库里（便于查看），否则跟状态目录走。 */
export const OUT_DIR = state.source === 'package' ? path.join(ROOT, 'out') : path.join(STATE_DIR, 'out');
export const FIXTURES_DIR = path.join(ROOT, 'fixtures');
