/**
 * 扩展准备：把 Web Store ID / .crx / .zip / 目录统一变成"可加载的解包目录"。
 *
 * 约束：
 * - 不碰用户自己的 Chrome；缓存都落在 <state>/extensions；
 * - 只从 Chrome Web Store 的官方更新端点下载（任意 URL 需要显式 allowUntrusted）；
 * - 不做签名校验：来源可信由调用方（AI/用户）负责，文档会写清楚。
 */

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { STATE_DIR } from './paths.js';
import { stripCrxHeader } from './crx.js';
import { extractZip } from './zip.js';
import { IpsenavError, Codes } from './errors.js';

export const EXTENSIONS_DIR = path.join(STATE_DIR, 'extensions');

const WEBSTORE_ID = /^[a-p]{32}$/;
const UPDATE_ENDPOINT = 'https://clients2.google.com/service/update2/crx';

export function isExtensionId(spec) {
  return typeof spec === 'string' && WEBSTORE_ID.test(spec);
}

async function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `扩展目录缺少 manifest.json: ${dir}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `manifest.json 不是合法 JSON: ${error.message}`);
  }
  if (!manifest.name || !manifest.version) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `manifest.json 缺少 name/version: ${dir}`);
  }
  return { manifest, file };
}

/** 解包后有时会多一层目录；找到真正含 manifest.json 的根。 */
async function findManifestRoot(dir) {
  if (existsSync(path.join(dir, 'manifest.json'))) return dir;
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(dir, entry.name);
    if (existsSync(path.join(candidate, 'manifest.json'))) return candidate;
  }
  return null;
}

function hashOf(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

async function downloadTo(url, target) {
  // 系统 curl 优先：它尊重 HTTPS_PROXY/NO_PROXY，比 Node fetch 更容易穿过代理。
  const viaCurl = await new Promise((resolve) => {
    let child;
    try {
      child = spawn('curl', ['-fSL', '--retry', '2', '--retry-delay', '1', '--connect-timeout', '20', '-o', target, url], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      resolve('missing');
      return;
    }
    child.once('error', () => resolve('missing'));
    child.once('exit', (code) => resolve(code === 0 ? 'ok' : 'failed'));
  });

  if (viaCurl === 'ok') {
    const buffer = await readFile(target);
    if (buffer.length === 0) throw new IpsenavError(Codes.CONTAINER_ERROR, '扩展下载失败: 空响应');
    return buffer;
  }
  if (viaCurl === 'failed') {
    throw new IpsenavError(
      Codes.CONTAINER_ERROR,
      '扩展下载失败（curl 无法连接）。可用本地 .crx/.zip，或配置 HTTPS_PROXY 后重试',
    );
  }

  let response;
  try {
    response = await fetch(url, { redirect: 'follow' });
  } catch (error) {
    throw new IpsenavError(
      Codes.CONTAINER_ERROR,
      `扩展下载失败: ${error.message}（网络不可达；可用本地 .crx/.zip）`,
    );
  }
  if (!response.ok) {
    throw new IpsenavError(Codes.CONTAINER_ERROR, `扩展下载失败: HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) throw new IpsenavError(Codes.CONTAINER_ERROR, '扩展下载失败: 空响应');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, buffer);
  return buffer;
}

async function extractCrx(buffer, dest) {
  const { zip } = stripCrxHeader(buffer);
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  const result = extractZip(zip, dest);
  const root = await findManifestRoot(dest);
  if (!root) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'CRX 解包后找不到 manifest.json');
  return { dir: root, files: result.extracted };
}

function webStoreUrl(id, chromeVersion) {
  const prodversion = chromeVersion || '157.0.0.0';
  const x = encodeURIComponent(`id=${id}&uc`);
  return `${UPDATE_ENDPOINT}?response=redirect&prodversion=${encodeURIComponent(prodversion)}&acceptformat=crx2,crx3&x=${x}`;
}

/**
 * 扩展自己声明的 UI 页：popup / options / side panel。
 * 扩展装进来之后，这些页可以用 `chrome-extension://<id>/<page>` 打开成标签页来操作。
 */
export function extensionPages(manifest) {
  const pages = {};
  const popup = manifest?.action?.default_popup;
  if (typeof popup === 'string' && popup) pages.popup = popup;
  const options = manifest?.options_ui?.page ?? manifest?.options_page;
  if (typeof options === 'string' && options) pages.options = options;
  const sidePanel = manifest?.side_panel?.default_path;
  if (typeof sidePanel === 'string' && sidePanel) pages.sidePanel = sidePanel;
  return pages;
}

/**
 * 把一种来源准备成可加载目录。
 * @param {string} spec 32 位扩展 ID / .crx 路径 / .zip 路径 / 目录 / http(s) URL
 * @param {{allowUntrusted?: boolean, chromeVersion?: string, cacheDir?: string, force?: boolean}} [options]
 */
export async function prepareExtension(spec, options = {}) {
  const { allowUntrusted = false, chromeVersion, cacheDir = EXTENSIONS_DIR, force = false } = options;
  // 已经准备好的描述对象（内部调用/测试用）直接透传。
  if (spec && typeof spec === 'object' && typeof spec.dir === 'string') return spec;
  if (typeof spec !== 'string' || !spec.trim()) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, '扩展来源需要字符串');
  }
  spec = spec.trim();

  // 目录：直接加载，不复制。
  try {
    const info = await stat(spec);
    if (info.isDirectory()) {
      const { manifest } = await readManifest(spec);
      return { dir: path.resolve(spec), source: 'dir', spec, id: null, name: manifest.name, version: manifest.version };
    }
  } catch (error) {
    if (error instanceof IpsenavError) throw error;
    // 不是路径，继续按 ID/URL 处理
  }

  // Web Store ID
  if (isExtensionId(spec)) {
    const dir = path.join(cacheDir, spec);
    const existing = force ? null : await findManifestRoot(dir);
    if (existing) {
      const { manifest } = await readManifest(existing);
      return { dir: existing, source: 'webstore', spec, id: spec, name: manifest.name, version: manifest.version, cached: true };
    }
    const crxFile = path.join(cacheDir, 'downloads', `${spec}.crx`);
    await mkdir(path.dirname(crxFile), { recursive: true });
    const buffer = await downloadTo(webStoreUrl(spec, chromeVersion), crxFile);
    const unpacked = await extractCrx(buffer, dir);
    const { manifest } = await readManifest(unpacked.dir);
    return { dir: unpacked.dir, source: 'webstore', spec, id: spec, name: manifest.name, version: manifest.version, cached: false };
  }

  // 本地 .crx / .zip
  if (/\.(crx|zip)$/i.test(spec)) {
    if (!existsSync(spec)) throw new IpsenavError(Codes.INVALID_ARGUMENT, `扩展文件不存在: ${spec}`);
    const buffer = await readFile(spec);
    const dest = path.join(cacheDir, `${path.basename(spec).replace(/[^\w.-]+/g, '_')}-${hashOf(path.resolve(spec) + buffer.length)}`);
    if (/\.crx$/i.test(spec)) {
      const unpacked = await extractCrx(buffer, dest);
      const { manifest } = await readManifest(unpacked.dir);
      return { dir: unpacked.dir, source: 'crx', spec, id: null, name: manifest.name, version: manifest.version };
    }
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    extractZip(buffer, dest);
    const root = await findManifestRoot(dest);
    if (!root) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'ZIP 解包后找不到 manifest.json');
    const { manifest } = await readManifest(root);
    return { dir: root, source: 'zip', spec, id: null, name: manifest.name, version: manifest.version };
  }

  // 任意 URL：必须显式允许
  if (/^https?:\/\//i.test(spec)) {
    if (!allowUntrusted) {
      throw new IpsenavError(Codes.UNSUPPORTED, '从任意 URL 安装扩展需要 allowUntrustedExtensions: true（只支持 .crx/.zip）');
    }
    const buffer = await downloadTo(spec, path.join(cacheDir, 'downloads', `${hashOf(spec)}${path.extname(new URL(spec).pathname) || '.crx'}`));
    const dest = path.join(cacheDir, `url-${hashOf(spec)}`);
    if (buffer[0] === 0x43 && buffer[1] === 0x72) {
      const unpacked = await extractCrx(buffer, dest);
      const { manifest } = await readManifest(unpacked.dir);
      return { dir: unpacked.dir, source: 'url', spec, id: null, name: manifest.name, version: manifest.version };
    }
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    extractZip(buffer, dest);
    const root = await findManifestRoot(dest);
    if (!root) throw new IpsenavError(Codes.INVALID_ARGUMENT, '下载内容既不是 CRX 也不是含 manifest.json 的 ZIP');
    const { manifest } = await readManifest(root);
    return { dir: root, source: 'url', spec, id: null, name: manifest.name, version: manifest.version };
  }

  throw new IpsenavError(Codes.INVALID_ARGUMENT, `无法识别的扩展来源: ${spec}`);
}

/** 批量准备，按最终目录去重。 */
export async function prepareExtensions(specs, options = {}) {
  if (!Array.isArray(specs) || specs.length === 0) return [];
  const prepared = [];
  const seen = new Set();
  for (const spec of specs) {
    const item = await prepareExtension(spec, options);
    const key = path.resolve(item.dir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    prepared.push(item);
  }
  return prepared;
}

/** 列出缓存里已准备好的扩展（供 CLI ext list）。 */
export async function listPrepared(cacheDir = EXTENSIONS_DIR) {
  let entries = [];
  try {
    entries = await readdir(cacheDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'downloads') continue;
    const root = await findManifestRoot(path.join(cacheDir, entry.name));
    if (!root) continue;
    try {
      const { manifest } = await readManifest(root);
      found.push({ dir: root, id: isExtensionId(entry.name) ? entry.name : null, name: manifest.name, version: manifest.version });
    } catch {
      // 跳过损坏缓存
    }
  }
  return found;
}

/** 删除缓存里的扩展（按 ID 或目录）。目录来源不会被删除。 */
export async function removePrepared(spec, cacheDir = EXTENSIONS_DIR) {
  if (isExtensionId(spec)) {
    const target = path.join(cacheDir, spec);
    if (!existsSync(target)) return { removed: false, reason: '缓存里没有这个扩展' };
    await rm(target, { recursive: true, force: true });
    return { removed: true, dir: target };
  }
  const resolved = path.resolve(spec);
  const cacheRoot = path.resolve(cacheDir);
  if (!resolved.startsWith(cacheRoot + path.sep)) {
    return { removed: false, reason: '只删除缓存目录里的扩展，目录来源请自行管理' };
  }
  await rm(resolved, { recursive: true, force: true });
  return { removed: true, dir: resolved };
}

export { readManifest };
