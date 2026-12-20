/**
 * 固定版本 Firefox 运行时：Firefox 归档与 geckodriver 的解析、下载、校验与解包。
 *
 * 当前只允许在 Linux x64 使用 Firefox；Windows 与其他平台不解析、不下载也不启动。
 * 解包布局与 Chromium 保持同构，按版本和平台分目录：
 *   <cache>/firefox/<version>/<platform>/...
 *   <cache>/geckodriver/<version>/<platform>/geckodriver
 *
 * 显式路径覆盖 IPSENAV_FIREFOX / IPSENAV_GECKODRIVER 只用于指定固定运行时
 * 的本地归档或已解包位置，方便离线安装与测试；系统查找仍由 resolveBrowser 决定。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { CACHE_DIR, ROOT } from './paths.js';
import { env } from './identity.js';
import { extractZip } from './zip.js';
import { downloadArchive, readManifest, sha256File } from './runtime.js';

const PACKAGE_CACHE_DIR = path.join(ROOT, '.ipsenav', 'cache');

/** Firefox 后端当前开放的平台与架构；返回 null 表示可用，否则返回统一错误说明。 */
export function firefoxUnavailableReason(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return null;
  return `Firefox 后端目前仅支持 Linux x64，Windows 与其他平台暂时禁用；当前平台 ${platform} ${arch} 不支持，请改用 Chromium 后端`;
}

export function firefoxPlatformKey(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux64';
  return null;
}

export async function readFirefoxManifest(manifestPath) {
  const manifest = await readManifest(manifestPath);
  return manifest.firefox ?? null;
}

export function firefoxInstallDir(spec, platform, cacheDir = CACHE_DIR) {
  return path.join(cacheDir, 'firefox', spec.version, platform);
}

export function geckodriverInstallDir(spec, platform, cacheDir = CACHE_DIR) {
  return path.join(cacheDir, 'geckodriver', spec.geckodriver.version, platform);
}

export function firefoxExecutable(spec, platform, cacheDir = CACHE_DIR) {
  const entry = spec.platforms?.[platform];
  if (!entry) return null;
  return path.join(firefoxInstallDir(spec, platform, cacheDir), entry.root ?? '.', entry.executable);
}

export function geckodriverExecutable(spec, platform, cacheDir = CACHE_DIR) {
  const entry = spec.geckodriver.platforms?.[platform];
  if (!entry) return null;
  return path.join(geckodriverInstallDir(spec, platform, cacheDir), entry.executable ?? 'geckodriver');
}

function existingPath(file) {
  return typeof file === 'string' && file && existsSync(file) ? path.resolve(file) : null;
}

/** 已安装且可执行的固定 Firefox + geckodriver；平台不支持或缺任何一个都返回 null。 */
export async function resolvePinnedFirefox({
  manifestPath,
  cacheDir = CACHE_DIR,
  allowEnvOverride = true,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const platformKey = firefoxPlatformKey(platform, arch);
  if (!platformKey) return null;
  let spec;
  try {
    spec = await readFirefoxManifest(manifestPath);
  } catch {
    return null;
  }
  if (!spec?.platforms || !spec?.geckodriver?.platforms) return null;

  const overrideFirefox = allowEnvOverride ? existingPath(env('FIREFOX')) : null;
  const overrideDriver = allowEnvOverride ? existingPath(env('GECKODRIVER')) : null;

  let firefoxPath = overrideFirefox;
  let driverPath = overrideDriver;
  const dirs = [cacheDir];
  if (path.resolve(cacheDir) === path.resolve(CACHE_DIR) && path.resolve(PACKAGE_CACHE_DIR) !== path.resolve(CACHE_DIR)) {
    dirs.push(PACKAGE_CACHE_DIR);
  }
  if (!firefoxPath) {
    for (const dir of dirs) {
      const candidate = firefoxExecutable(spec, platformKey, dir);
      if (candidate && existsSync(candidate)) {
        firefoxPath = candidate;
        break;
      }
    }
  }
  if (!driverPath) {
    for (const dir of dirs) {
      const candidate = geckodriverExecutable(spec, platformKey, dir);
      if (candidate && existsSync(candidate)) {
        driverPath = candidate;
        break;
      }
    }
  }
  if (!firefoxPath || !driverPath) return null;
  return {
    engine: 'firefox',
    source: 'pinned',
    firefoxPath,
    driverPath,
    version: spec.version,
    driverVersion: spec.geckodriver.version,
    platform: platformKey,
  };
}

/** 查找 Linux x64 的系统 Firefox；其他平台暂时返回 null。 */
export function findFirefox({ platform = process.platform, arch = process.arch, envSource = process.env, exists = existsSync } = {}) {
  if (platform !== 'linux' || arch !== 'x64') return null;
  const pathApi = path.posix;
  const override = env('FIREFOX', envSource);
  if (override && exists(override)) return pathApi.resolve(override);
  const candidates = ['/usr/bin/firefox', '/usr/local/bin/firefox', '/snap/bin/firefox', '/usr/lib/firefox/firefox'];
  for (const dir of String(envSource.PATH ?? '').split(':')) {
    if (dir) candidates.push(pathApi.join(dir, 'firefox'));
  }
  for (const candidate of [...new Set(candidates)]) {
    if (candidate && exists(candidate)) return candidate;
  }
  return null;
}

/** 查找 Linux x64 的 geckodriver（含显式 IPSENAV_GECKODRIVER）；其他平台暂时返回 null。 */
export function findGeckodriver({ platform = process.platform, arch = process.arch, envSource = process.env, exists = existsSync } = {}) {
  if (platform !== 'linux' || arch !== 'x64') return null;
  const pathApi = path.posix;
  const override = env('GECKODRIVER', envSource);
  if (override && exists(override)) return pathApi.resolve(override);
  for (const dir of String(envSource.PATH ?? '').split(':')) {
    if (!dir) continue;
    const candidate = pathApi.join(dir, 'geckodriver');
    if (exists(candidate)) return candidate;
  }
  return null;
}

async function extractTar(archive, target, flag = '-xf') {
  await mkdir(target, { recursive: true });
  const result = spawnSync('tar', [flag, archive, '-C', target], { encoding: 'utf8', windowsHide: true, timeout: 180000 });
  if (result.error) throw new Error(`无法解压归档：${result.error.message}`);
  if (result.status !== 0) throw new Error(`tar 解压失败：${String(result.stderr ?? '').trim().slice(-500)}`);
}

async function installArchive({ spec, platform, archive, target, from, kind, label }) {
  await mkdir(path.dirname(target), { recursive: true });
  const tempRoot = await mkdtemp(path.join(path.dirname(target), '.tmp-'));
  let downloaded = archive;
  let source = from ? 'file' : 'download';
  let sha256 = null;
  try {
    if (!downloaded) {
      const tempArchive = path.join(tempRoot, kind === 'zip' ? 'archive.zip' : 'archive.tar');
      const result = await downloadArchive({
        manifest: {},
        entry: { url: archiveUrlFor(spec, platform, label) },
        platform,
        target: tempArchive,
      });
      downloaded = result.path;
      sha256 = result.sha256;
      source = 'download';
    } else {
      sha256 = await sha256File(downloaded);
    }
    if (archiveSpecSha(spec, platform, label)) {
      const expected = archiveSpecSha(spec, platform, label);
      if (String(sha256).toLowerCase() !== String(expected).toLowerCase()) {
        throw new Error(`${label} sha256 不匹配（期望 ${expected}，实际 ${sha256}）`);
      }
    }
    const staging = await mkdtemp(path.join(path.dirname(target), '.stage-'));
    try {
      if (kind === 'zip') {
        const buffer = await readFile(downloaded);
        extractZip(buffer, staging);
      } else {
        await extractTar(downloaded, staging, kind === 'tar.xz' ? '-xJf' : '-xzf');
      }
      const entry = label === 'firefox' ? spec.platforms[platform] : spec.geckodriver.platforms[platform];
      const exe = path.join(staging, entry.root ?? '.', entry.executable);
      if (!existsSync(exe)) throw new Error(`${label} 解包后找不到 ${exe}`);
      await chmod(exe, ((await stat(exe)).mode & 0o777) | 0o111);
      await rm(target, { recursive: true, force: true });
      await mkdir(path.dirname(target), { recursive: true });
      await rename(staging, target);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
    const info = {
      version: label === 'firefox' ? spec.version : spec.geckodriver.version,
      platform,
      sha256,
      source,
      installedAt: new Date().toISOString(),
    };
    await writeFile(path.join(target, 'install.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8');
    return info;
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

function archiveUrlFor(spec, platform, label) {
  return label === 'firefox' ? spec.platforms[platform].url : spec.geckodriver.platforms[platform].url;
}

function archiveSpecSha(spec, platform, label) {
  return label === 'firefox' ? spec.platforms[platform].sha256 : spec.geckodriver.platforms[platform].sha256;
}

/**
 * 确保固定版本 Firefox 与 geckodriver 可用，仅 Linux x64。fromFirefox / fromDriver
 * 可为归档或已解包目录；不传时下载并校验，直接解包。其他平台在读写前即拒绝。
 */
export async function ensureFirefox({
  manifestPath,
  cacheDir = CACHE_DIR,
  fromFirefox,
  fromDriver,
  onProgress,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const platformKey = firefoxPlatformKey(platform, arch);
  if (!platformKey) throw new Error(firefoxUnavailableReason(platform, arch));
  const spec = await readFirefoxManifest(manifestPath);
  if (!spec) throw new Error('runtime.json 缺少 firefox 固定运行时');
  const firefoxEntry = spec.platforms?.[platformKey];
  const driverEntry = spec.geckodriver?.platforms?.[platformKey];
  if (!firefoxEntry || !driverEntry) {
    throw new Error(`runtime.json 缺少 Firefox 固定运行时的 ${platformKey} 条目`);
  }
  await mkdir(path.join(cacheDir, 'firefox'), { recursive: true });
  await mkdir(path.join(cacheDir, 'geckodriver'), { recursive: true });

  const driverDir = geckodriverInstallDir(spec, platformKey, cacheDir);
  const driverExe = path.join(driverDir, driverEntry.executable ?? 'geckodriver');
  let driverInfo;
  const driverAlready = existsSync(driverExe);
  if (driverAlready) {
    driverInfo = await readJsonIfAny(path.join(driverDir, 'install.json'));
  } else {
    // 本地已解包目录：直接复制到固定安装目录。
    if (fromDriver && existsSync(path.join(fromDriver, driverEntry.executable ?? 'geckodriver'))) {
      await mkdir(path.dirname(driverDir), { recursive: true });
      await rm(driverDir, { recursive: true, force: true });
      await mkdir(driverDir, { recursive: true });
      await copyFile(fromDriver, driverDir);
      driverInfo = { version: spec.geckodriver.version, platform: platformKey, source: 'directory', installedAt: new Date().toISOString() };
      await chmod(driverExe, 0o755);
    } else {
      driverInfo = await installArchive({
        spec,
        platform: platformKey,
        archive: fromDriver,
        target: driverDir,
        from: fromDriver,
        kind: driverEntry.archive ?? 'tar.gz',
        label: 'geckodriver',
      });
    }
  }

  const firefoxDir = firefoxInstallDir(spec, platformKey, cacheDir);
  const firefoxExe = path.join(firefoxDir, firefoxEntry.root ?? '.', firefoxEntry.executable);
  let firefoxInfo;
  const firefoxAlready = existsSync(firefoxExe);
  if (firefoxAlready) {
    firefoxInfo = await readJsonIfAny(path.join(firefoxDir, 'install.json'));
  } else if (fromFirefox && existsSync(path.join(fromFirefox, firefoxEntry.root ?? '.', firefoxEntry.executable))) {
    // 已解包目录：整个复制到固定安装目录。
    await mkdir(path.dirname(firefoxDir), { recursive: true });
    await rm(firefoxDir, { recursive: true, force: true });
    await copyDirContents(fromFirefox, firefoxDir);
    await chmod(firefoxExe, ((await stat(firefoxExe)).mode & 0o777) | 0o111);
    firefoxInfo = { version: spec.version, platform: platformKey, source: 'directory', installedAt: new Date().toISOString() };
    await writeFile(path.join(firefoxDir, 'install.json'), `${JSON.stringify(firefoxInfo, null, 2)}\n`, 'utf8');
  } else {
    firefoxInfo = await installArchive({
      spec,
      platform: platformKey,
      archive: fromFirefox,
      target: firefoxDir,
      from: fromFirefox,
      kind: firefoxEntry.archive ?? 'tar.xz',
      label: 'firefox',
    });
  }
  return {
    engine: 'firefox',
    source: 'pinned',
    version: spec.version,
    driverVersion: spec.geckodriver.version,
    platform: platformKey,
    firefoxPath: firefoxExe,
    driverPath: driverExe,
    cached: driverAlready && firefoxAlready,
    firefox: firefoxInfo,
    driver: driverInfo,
  };
}

async function readJsonIfAny(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function copyFile(fromDir, toDir) {
  const { copyFile: cp, readdir } = await import('node:fs/promises');
  for (const entry of await readdir(fromDir, { withFileTypes: true })) {
    if (entry.isFile()) await cp(path.join(fromDir, entry.name), path.join(toDir, entry.name));
  }
}

async function copyDirContents(fromDir, toDir) {
  const { cp } = await import('node:fs/promises');
  await mkdir(toDir, { recursive: true });
  for (const entry of await (await import('node:fs/promises')).readdir(fromDir)) {
    await cp(path.join(fromDir, entry), path.join(toDir, entry), { recursive: true });
  }
}
