/**
 * 固定版本 Chromium 运行时：manifest → 下载 → 校验 → 解压 → 原子安装。
 *
 * 设计约束：
 * - 版本与 sha256 由仓库里的 runtime.json 固定，不在运行时"跟随最新"；
 * - 官方源失败时回退镜像（同一路径结构）；
 * - 安装是原子的：解压到临时目录，成功后 rename，失败不留半成品；
 * - 没有 pin 的 sha256 时按 TOFU 处理并明确警告（目前只 pin 了本机平台）。
 */

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile, stat, readdir } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { CACHE_DIR, CONFIG_FILE, ROOT } from './paths.js';
import { extractZip } from './zip.js';
import { STATE_DIR_NAME, env } from './identity.js';

export const MANIFEST_PATH = path.join(ROOT, 'runtime.json');
/** 随核心目录保存的 pinned 构建；工作区主目录没有时仍可复用它。 */
const PACKAGE_CACHE_DIR = path.join(ROOT, STATE_DIR_NAME, 'cache');

/** 当前平台在清单里的键名。 */
export function platformKey() {
  if (process.platform === 'win32') return process.arch === 'x64' ? 'win64' : 'win32';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  return process.arch === 'arm64' ? 'linux-arm64' : 'linux64';
}

export async function readManifest(manifestPath = MANIFEST_PATH) {
  return JSON.parse(await readFile(manifestPath, 'utf8'));
}

export function installDir(manifest, platform = platformKey(), cacheDir = CACHE_DIR) {
  return path.join(cacheDir, 'chromium', manifest.version, platform);
}

export function executablePath(manifest, platform = platformKey(), cacheDir = CACHE_DIR) {
  const entry = manifest.platforms?.[platform];
  if (!entry) return null;
  return path.join(installDir(manifest, platform, cacheDir), entry.root, entry.executable);
}

/** 已安装且可执行的 pinned 构建；没有就返回 null。 */
export async function resolvePinnedChrome({ manifestPath = MANIFEST_PATH, cacheDir = CACHE_DIR } = {}) {
  let manifest;
  try {
    manifest = await readManifest(manifestPath);
  } catch {
    return null;
  }
  const platform = platformKey();
  const exe = executablePath(manifest, platform, cacheDir);
  if (!exe || !existsSync(exe)) return null;
  return { path: exe, version: manifest.version, source: 'pinned', platform, dir: installDir(manifest, platform, cacheDir) };
}

/**
 * 已安装的固定 Chromium：先看当前主目录缓存，再看核心包根缓存。
 * engine 的显式模式与默认自动路径共用这个回退，避免切换工作区后重复下载。
 */
export async function resolveInstalledChromium({ manifestPath = MANIFEST_PATH, cacheDir = CACHE_DIR } = {}) {
  const cacheDirs = [cacheDir];
  if (path.resolve(cacheDir) === path.resolve(CACHE_DIR) && path.resolve(PACKAGE_CACHE_DIR) !== path.resolve(CACHE_DIR)) {
    cacheDirs.push(PACKAGE_CACHE_DIR);
  }
  for (const dir of cacheDirs) {
    const pinned = await resolvePinnedChrome({ manifestPath, cacheDir: dir });
    if (pinned) return pinned;
  }
  return null;
}

/**
 * 会话默认用哪个浏览器：
 * 1. 用户执行过 `up --system` → 系统 Chrome；
 * 2. 已安装 pinned 构建 → pinned；当前主目录没有时再看核心目录下的安装；
 * 3. 否则系统 Chrome（由 chrome.js 兜底查找）。
 */
export async function resolveChrome({ manifestPath = MANIFEST_PATH, cacheDir = CACHE_DIR } = {}) {
  let config = null;
  try {
    config = JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
  } catch {
    config = null;
  }

  if (config?.mode === 'system' && config.chromePath && existsSync(config.chromePath)) {
    return { path: config.chromePath, source: 'system', version: null, platform: platformKey() };
  }

  const cacheDirs = [cacheDir];
  if (path.resolve(cacheDir) === path.resolve(CACHE_DIR) && path.resolve(PACKAGE_CACHE_DIR) !== path.resolve(CACHE_DIR)) {
    cacheDirs.push(PACKAGE_CACHE_DIR);
  }
  for (const dir of cacheDirs) {
    const pinned = await resolvePinnedChrome({ manifestPath, cacheDir: dir });
    if (pinned) return pinned;
  }

  if (config?.chromePath && existsSync(config.chromePath)) {
    return { path: config.chromePath, source: 'system', version: null, platform: platformKey() };
  }

  return null;
}

/**
 * 确保 pinned 构建可用；缺了就下载安装。
 * @param {{manifestPath?: string, cacheDir?: string, from?: string, onProgress?: (p: {received: number, total: number|null}) => void}} [options]
 */
export async function ensureChromium({ manifestPath = MANIFEST_PATH, cacheDir = CACHE_DIR, from, onProgress } = {}) {
  const manifest = await readManifest(manifestPath);
  const platform = platformKey();
  const entry = manifest.platforms?.[platform];
  if (!entry) throw new Error(`runtime.json 没有 ${platform} 的条目`);

  const dir = installDir(manifest, platform, cacheDir);
  const exe = path.join(dir, entry.root, entry.executable);
  if (existsSync(exe)) {
    let installed = {};
    try {
      installed = JSON.parse(await readFile(path.join(dir, 'install.json'), 'utf8'));
    } catch {
      installed = {};
    }
    return { path: exe, version: manifest.version, platform, source: 'pinned', cached: true, ...installed };
  }

  const tmpDir = path.join(cacheDir, 'tmp');
  await mkdir(tmpDir, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tempZip = path.join(tmpDir, `${platform}-${stamp}.zip`);
  const tempExtract = path.join(tmpDir, `extract-${platform}-${stamp}`);

  try {
    let zipPath = from;
    let sha256 = null;

    if (!zipPath) {
      const downloaded = await downloadArchive({ manifest, entry, platform, target: tempZip, onProgress });
      zipPath = downloaded.path;
      sha256 = downloaded.sha256;
    } else {
      sha256 = await sha256File(zipPath);
    }

    if (entry.sha256) {
      if (sha256 !== entry.sha256) {
        throw new Error(`sha256 不匹配（期望 ${entry.sha256}，实际 ${sha256}）`);
      }
    } else {
      process.emitWarning(
        `runtime.json 未 pin ${platform} 的 sha256，本次按 TOFU 记录：${sha256}`,
        'IpsenavRuntimeWarning',
      );
    }

    const buffer = await readFile(zipPath);
    await mkdir(tempExtract, { recursive: true });
    const result = extractZip(buffer, tempExtract);

    const stagedExe = path.join(tempExtract, entry.root, entry.executable);
    if (!existsSync(stagedExe)) {
      throw new Error(`归档结构不符：找不到 ${entry.root}/${entry.executable}`);
    }
    // 有些打包器不给 ZIP 写 Unix mode。主程序必须可执行；其它辅助程序由归档
    // 权限位恢复，绝不在这里补 setuid。
    if (process.platform !== 'win32') {
      const mode = (await stat(stagedExe)).mode & 0o777;
      await chmod(stagedExe, mode | 0o111);
    }

    await rm(dir, { recursive: true, force: true });
    await mkdir(path.dirname(dir), { recursive: true });
    await rename(tempExtract, dir);

    const info = {
      version: manifest.version,
      platform,
      sha256,
      size: (await stat(zipPath)).size,
      files: result.extracted,
      installedAt: new Date().toISOString(),
      source: from ? 'file' : 'download',
    };
    await writeFile(path.join(dir, 'install.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8');

    return { path: exe, version: manifest.version, platform, source: 'pinned', cached: false, ...info };
  } finally {
    await rm(tempZip, { force: true }).catch(() => {});
    await rm(tempExtract, { recursive: true, force: true }).catch(() => {});
  }
}

export async function downloadArchive({ manifest, entry, platform, target, onProgress }) {
  const urls = [];
  if (entry.url && /^https?:\/\//i.test(entry.url)) {
    urls.push(entry.url);
  } else {
    if (entry.url && manifest.source) urls.push(joinUrl(manifest.source, entry.url));
    if (entry.url && manifest.mirror) urls.push(joinUrl(manifest.mirror, entry.url));
  }
  if (entry.mirrorUrl && manifest.mirror) urls.push(joinUrl(manifest.mirror, entry.mirrorUrl));
  if (urls.length === 0) throw new Error(`没有可用的下载地址（${platform}）`);

  const useCurl = await hasCurl();
  const ordered = env('MIRROR_FIRST') === '1' ? [...urls].reverse() : urls;
  let lastError;
  for (const url of [...new Set(ordered)]) {
    try {
      if (useCurl) {
        await curlDownload(url, target);
        return { path: target, sha256: await sha256File(target), bytes: (await stat(target)).size };
      }
      return await fetchToFile(url, target, onProgress);
    } catch (error) {
      lastError = error;
      process.emitWarning(`下载失败，尝试下一个源: ${url} (${error.message})`, 'IpsenavRuntimeWarning');
    }
  }
  throw new Error(`所有下载源都失败: ${lastError?.message}`);
}

let curlAvailable = null;

/** 系统自带 curl（Windows 10+ / macOS / Linux）通常比 Node fetch 快得多。 */
async function hasCurl() {
  if (curlAvailable !== null) return curlAvailable;
  curlAvailable = await new Promise((resolve) => {
    const child = spawn('curl', ['--version'], { stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
  return curlAvailable;
}

function curlDownload(url, target) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'curl',
      ['-fSL', '--retry', '3', '--retry-delay', '2', '--connect-timeout', '20', '-o', target, url],
      { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true },
    );
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`curl 退出码 ${code}`));
    });
  });
}

async function fetchToFile(url, target, onProgress) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status}`);
  }
  const total = Number(response.headers.get('content-length')) || null;
  const hash = createHash('sha256');
  const file = createWriteStream(target);
  let received = 0;
  let lastReport = 0;

  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      received += chunk.length;
      if (!file.write(chunk)) await once(file, 'drain');
      if (onProgress && (received - lastReport > 20 * 1024 * 1024 || received === total)) {
        lastReport = received;
        onProgress({ received, total });
      }
    }
  } finally {
    await new Promise((resolve, reject) => {
      file.end((error) => (error ? reject(error) : resolve()));
    });
  }

  return { path: target, sha256: hash.digest('hex'), bytes: received };
}

export async function sha256File(file) {
  const hash = createHash('sha256');
  hash.update(await readFile(file));
  return hash.digest('hex');
}

function joinUrl(base, suffix) {
  if (!base) return suffix;
  return `${base.replace(/\/+$/, '')}/${String(suffix).replace(/^\/+/, '')}`;
}

/** 列出缓存里的所有安装，供 doctor / 排错用。 */
export async function listInstalled({ manifestPath = MANIFEST_PATH, cacheDir = CACHE_DIR } = {}) {
  let manifest;
  try {
    manifest = await readManifest(manifestPath);
  } catch {
    return [];
  }
  const root = path.join(cacheDir, 'chromium');
  let versions = [];
  try {
    versions = await readdir(root);
  } catch {
    return [];
  }

  const found = [];
  for (const version of versions) {
    const dir = path.join(root, version);
    let items = [];
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of items) {
      if (!item.isDirectory()) continue;
      const entry = manifest.platforms?.[item.name];
      const exe = entry ? path.join(dir, item.name, entry.root, entry.executable) : null;
      found.push({ version, platform: item.name, dir: path.join(dir, item.name), executable: exe, ok: Boolean(exe && existsSync(exe)) });
    }
  }
  return found;
}
