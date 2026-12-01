/**
 * 凭据库：把登录口令/密钥与浏览器 profile 分开存放。
 *
 * 为什么分开（Notte 的 vault 思路）：`profiles/` 是"用完即删、可清理、可打包给别人"
 * 的目录；凭据混进去，一次 `profile rm` 或一次分享就把密码带走了。这里把凭据放进
 * `<state>/vault.json`，用 Windows DPAPI（CurrentUser）加密——文件被拷到别的账号/
 * 机器上解不开，`cleanup` 与 profile 管理都不碰它。
 *
 * 边界：只解决"放哪儿、怎么加密"，不做审计、不做权限模型、不做跨机器同步。
 * 非 Windows 直接 UNSUPPORTED（DPAPI 是 Windows 的；Linux/macOS 等有需求再议）。
 */

import { spawn } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STATE_DIR } from './paths.js';
import { IpsenavError, Codes } from './errors.js';

const DPAPI_SCRIPT = fileURLToPath(new URL('./win/dpapi.ps1', import.meta.url));
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const MAX_SECRET_BYTES = 8192;
const VAULT_VERSION = 1;

/** 测试与排错可以指向别的文件；正常路径固定在 state 根，不在 profiles/ 里。 */
function vaultFile() {
  return process.env.IPSENAV_VAULT_FILE || path.join(STATE_DIR, 'vault.json');
}

export function normalizeSecretName(name) {
  const value = String(name ?? '').trim().toLowerCase();
  if (!NAME_PATTERN.test(value)) {
    throw new IpsenavError(
      Codes.INVALID_ARGUMENT,
      `凭据名不合法: ${name}（1–32 位，小写字母/数字开头，只含 a-z 0-9 . _ -）`,
    );
  }
  return value;
}

/** 只读清单：名字与更新时间，**永远不返回明文**。 */
export async function listSecrets() {
  const vault = await readVault();
  return Object.entries(vault.entries)
    .map(([name, entry]) => ({ name, updatedAt: entry.updatedAt ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 写入/覆盖一条凭据；明文只在内存里存在一次。 */
export async function setSecret(name, value) {
  assertWindows();
  const key = normalizeSecretName(name);
  const text = String(value ?? '');
  if (!text) throw new IpsenavError(Codes.INVALID_ARGUMENT, '凭据内容不能为空');
  if (Buffer.byteLength(text, 'utf8') > MAX_SECRET_BYTES) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `凭据最长 ${MAX_SECRET_BYTES} 字节`);
  }

  const cipher = await dpapi('protect', Buffer.from(text, 'utf8').toString('base64'));
  const vault = await readVault();
  vault.entries[key] = { v: 1, alg: 'dpapi-currentuser', cipher, updatedAt: new Date().toISOString() };
  await writeVault(vault);
  return { name: key, updatedAt: vault.entries[key].updatedAt };
}

/** 读取明文；只在 fill(secret) 这类执行路径里调用。 */
export async function getSecret(name) {
  assertWindows();
  const key = normalizeSecretName(name);
  const vault = await readVault();
  const entry = vault.entries[key];
  if (!entry) {
    throw new IpsenavError(Codes.SECRET_MISSING, `凭据不存在: ${key}（先用 vault set 写入）`);
  }
  const base64 = await dpapi('unprotect', entry.cipher);
  return Buffer.from(base64, 'base64').toString('utf8');
}

export async function removeSecret(name) {
  const key = normalizeSecretName(name);
  const vault = await readVault();
  if (!vault.entries[key]) return { name: key, removed: false };
  delete vault.entries[key];
  await writeVault(vault);
  return { name: key, removed: true };
}

/** 元信息：文件位置、条目数；不含明文。 */
export async function vaultInfo() {
  const vault = await readVault();
  return { file: vaultFile(), entries: Object.keys(vault.entries).length, version: vault.version };
}

function assertWindows() {
  if (process.platform !== 'win32') {
    throw new IpsenavError(Codes.UNSUPPORTED, '凭据库目前只支持 Windows（DPAPI CurrentUser）');
  }
}

async function readVault() {
  try {
    const raw = await readFile(vaultFile(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.entries !== 'object') throw new Error('bad vault');
    return { version: parsed.version ?? VAULT_VERSION, entries: parsed.entries };
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: VAULT_VERSION, entries: {} };
    if (error instanceof SyntaxError || error?.message === 'bad vault') {
      throw new IpsenavError(Codes.CONTAINER_ERROR, `${vaultFile()} 不是合法的凭据库`);
    }
    throw error;
  }
}

async function writeVault(vault) {
  const file = vaultFile();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(vault, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(temp, file);
}

function dpapi(action, base64) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', DPAPI_SCRIPT, '-Action', action],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );

    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && out.trim()) return resolve(out.trim());
      return reject(
        new IpsenavError(Codes.CONTAINER_ERROR, `DPAPI ${action} 失败（code ${code}）: ${err.trim().slice(0, 300) || '无输出'}`),
      );
    });

    child.stdin.end(base64);
  });
}
