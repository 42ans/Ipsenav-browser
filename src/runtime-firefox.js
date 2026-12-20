/**
 * 固定版本 Firefox 运行时：Firefox 与 geckodriver 的解析、下载、校验与安装。
 *
 * 安装布局与 Chromium 保持同构，按版本和平台分目录，不覆盖系统 Firefox：
 *   <cache>/firefox/<version>/<platform>/...
 *   <cache>/geckodriver/<version>/<platform>/geckodriver[.exe]
 *
 * 显式路径覆盖 IPSENAV_FIREFOX / IPSENAV_GECKODRIVER 只用于指定固定运行时
 * 的本地归档或已解包位置，方便离线安装与测试；系统查找仍由 resolveBrowser 决定。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { CACHE_DIR, ROOT } from './paths.js';
import { env } from './identity.js';
import { extractZip } from './zip.js';
import { downloadArchive, readManifest, sha256File } from './runtime.js';

const PACKAGE_CACHE_DIR = path.join(ROOT, '.ipsenav', 'cache');

export function firefoxPlatformKey(platform = process.platform, arch = process.arch) {
  if (platform === 'win32' && arch === 'x64') return 'win64';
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
  return path.join(geckodriverInstallDir(spec, platform, cacheDir), entry.executable ?? (process.platform === 'win32' ? 'geckodriver.exe' : 'geckodriver'));
}

function existingPath(file) {
  return typeof file === 'string' && file && existsSync(file) ? path.resolve(file) : null;
}

/** 已安装且可执行的固定 Firefox + geckodriver；缺任何一个都返回 null。 */
export async function resolvePinnedFirefox({ manifestPath, cacheDir = CACHE_DIR, allowEnvOverride = true } = {}) {
  let spec;
  try {
    spec = await readFirefoxManifest(manifestPath);
  } catch {
    return null;
  }
  if (!spec?.platforms || !spec?.geckodriver?.platforms) return null;
  const platform = firefoxPlatformKey();
  if (!platform) return null;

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
      const candidate = firefoxExecutable(spec, platform, dir);
      if (candidate && existsSync(candidate)) {
        firefoxPath = candidate;
        break;
      }
    }
  }
  if (!driverPath) {
    for (const dir of dirs) {
      const candidate = geckodriverExecutable(spec, platform, dir);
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
    platform,
  };
}

/** 查找系统 Firefox；只做存在性判断，版本在启动后由浏览器报告。 */
export function findFirefox({ platform = process.platform, envSource = process.env, exists = existsSync } = {}) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const override = env('FIREFOX', envSource);
  if (override && exists(override)) return pathApi.resolve(override);
  const candidates = [];
  if (platform === 'win32') {
    const roots = [envSource.ProgramFiles, envSource['ProgramFiles(x86)'], envSource.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) candidates.push(pathApi.join(root, 'Mozilla Firefox', 'firefox.exe'));
    for (const root of [envSource.ProgramFiles, envSource['ProgramFiles(x86)']].filter(Boolean)) {
      candidates.push(pathApi.join(root, 'Mozilla Firefox', 'firefox.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Firefox.app/Contents/MacOS/firefox');
  } else {
    candidates.push('/usr/bin/firefox', '/usr/local/bin/firefox', '/snap/bin/firefox', '/usr/lib/firefox/firefox');
    for (const dir of String(envSource.PATH ?? '').split(platform === 'win32' ? ';' : ':')) {
      if (dir) candidates.push(pathApi.join(dir, 'firefox'));
    }
  }
  for (const candidate of [...new Set(candidates)]) {
    if (candidate && exists(candidate)) return candidate;
  }
  return null;
}

/** 查找 PATH 里的 geckodriver（含显式 IPSENAV_GECKODRIVER）。 */
export function findGeckodriver({ platform = process.platform, envSource = process.env, exists = existsSync } = {}) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const override = env('GECKODRIVER', envSource);
  if (override && exists(override)) return pathApi.resolve(override);
  const exe = platform === 'win32' ? 'geckodriver.exe' : 'geckodriver';
  for (const dir of String(envSource.PATH ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    const candidate = pathApi.join(dir, exe);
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

function installFirefoxWindows(installer, target) {
  mkdirSyncSafe(target);
  const result = spawnSync(
    installer,
    [
      '/S',
      `/InstallDirectoryPath=${target}`,
      '/TaskbarShortcut=false',
      '/DesktopShortcut=false',
      '/StartMenuShortcut=false',
      '/MaintenanceService=false',
      '/PreventRebootRequired=true',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 240000 },
  );
  if (result.error) throw new Error(`Firefox 安装器启动失败：${result.error.message}`);
  if (result.status !== 0) throw new Error(`Firefox 安装器退出码 ${result.status}`);
}

function mkdirSyncSafe(dir) {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    throw new Error(`无法创建安装目录 ${dir}: ${error.message}`);
  }
}

async function installArchive({ spec, platform, archive, target, from, kind, label }) {
  await mkdir(path.dirname(target), { recursive: true });
  const tempRoot = await mkdtemp(path.join(path.dirname(target), '.tmp-'));
  let downloaded = archive;
  let source = from ? 'file' : 'download';
  let sha256 = null;
  try {
    if (!downloaded) {
      const tempArchive = path.join(tempRoot, kind === 'zip' ? 'archive.zip' : kind === 'installer' ? 'installer.exe' : 'archive.tar');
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
      } else if (kind === 'installer') {
        installFirefoxWindows(downloaded, staging);
      } else {
        await extractTar(downloaded, staging, kind === 'tar.xz' ? '-xJf' : '-xzf');
      }
      const entry = label === 'firefox' ? spec.platforms[platform] : spec.geckodriver.platforms[platform];
      const exe = path.join(staging, entry.root ?? '.', entry.executable);
      if (!existsSync(exe)) throw new Error(`${label} 安装后找不到 ${exe}`);
      if (process.platform !== 'win32') await chmod(exe, ((await stat(exe)).mode & 0o777) | 0o111);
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
 * 确保固定版本 Firefox 与 geckodriver 可用。fromFirefox / fromDriver 可为安装包、
 * 压缩包或已解包目录；不传时下载并校验。
 */
export async function ensureFirefox({
  manifestPath,
  cacheDir = CACHE_DIR,
  fromFirefox,
  fromDriver,
  onProgress,
} = {}) {
  await mkdir(path.join(cacheDir, 'firefox'), { recursive: true });
  await mkdir(path.join(cacheDir, 'geckodriver'), { recursive: true });
  const spec = await readFirefoxManifest(manifestPath);
  if (!spec) throw new Error('runtime.json 缺少 firefox 固定运行时');
  const platform = firefoxPlatformKey();
  if (!platform) throw new Error(`Firefox 固定运行时暂不支持 ${process.platform} ${process.arch}（支持 Windows x64 与 Linux x64）`);

  const driverDir = geckodriverInstallDir(spec, platform, cacheDir);
  const driverEntry = spec.geckodriver.platforms[platform];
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
      driverInfo = { version: spec.geckodriver.version, platform, source: 'directory', installedAt: new Date().toISOString() };
      if (process.platform !== 'win32') await chmod(driverExe, 0o755);
    } else {
      driverInfo = await installArchive({
        spec,
        platform,
        archive: fromDriver,
        target: driverDir,
        from: fromDriver,
        kind: driverEntry.archive ?? (platform === 'win32' ? 'zip' : 'tar.gz'),
        label: 'geckodriver',
      });
    }
  }

  const firefoxDir = firefoxInstallDir(spec, platform, cacheDir);
  const firefoxEntry = spec.platforms[platform];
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
    if (process.platform !== 'win32') await chmod(firefoxExe, ((await stat(firefoxExe)).mode & 0o777) | 0o111);
    firefoxInfo = { version: spec.version, platform, source: 'directory', installedAt: new Date().toISOString() };
    await writeFile(path.join(firefoxDir, 'install.json'), `${JSON.stringify(firefoxInfo, null, 2)}\n`, 'utf8');
  } else {
    firefoxInfo = await installArchive({
      spec,
      platform,
      archive: fromFirefox,
      target: firefoxDir,
      from: fromFirefox,
      kind: firefoxEntry.archive ?? (platform === 'win32' ? 'installer' : 'tar.xz'),
      label: 'firefox',
    });
  }
  return {
    engine: 'firefox',
    source: 'pinned',
    version: spec.version,
    driverVersion: spec.geckodriver.version,
    platform,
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
