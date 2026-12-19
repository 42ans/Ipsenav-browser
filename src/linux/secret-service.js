/**
 * Linux Secret Service 适配。使用 systemd 的 secret-tool 命令，不引入 npm 依赖。
 *
 * 只通过 stdin/stdout 传 base64，不进命令行参数，也不进错误文本。
 */

import { spawn } from 'node:child_process';
import { findExecutable } from './x11.js';

/** 找到当前可用的 secret-tool；IPSENAV_SECRET_TOOL 可指向自备实现。 */
export function secretToolPath(env = process.env) {
  return findExecutable(env.IPSENAV_SECRET_TOOL || 'secret-tool', { env });
}

export function secretServiceSupport(env = process.env) {
  const tool = secretToolPath(env);
  return tool
    ? { available: true, tool }
    : {
        available: false,
        reason: 'Linux 凭据库需要 Secret Service：安装 libsecret-tools（提供 secret-tool），并确保钥匙环已解锁',
      };
}

function requireTool() {
  const support = secretServiceSupport();
  if (!support.available) throw new Error(support.reason);
  return support.tool;
}

function attributes(namespace, name) {
  return [
    'service', 'ipsenav-browser',
    'namespace', namespace,
    'name', name,
  ];
}

/** 把一个 base64 凭据写入系统钥匙环。返回的 id 只用属性定位，不包含秘密。 */
export async function storeSecret({ namespace, name, value }) {
  await run(requireTool(), ['store', '--label', `Ipsenav: ${name}`, ...attributes(namespace, name)], `${value}\n`, 'store');
}

export async function lookupSecret({ namespace, name }) {
  const result = await run(requireTool(), ['lookup', ...attributes(namespace, name)], null, 'lookup', { allowMissing: true });
  return result.code === 0 ? result.stdout : null;
}

export async function clearSecret({ namespace, name }) {
  await run(requireTool(), ['clear', ...attributes(namespace, name)], null, 'clear', { allowMissing: true });
}

function run(tool, args, input, action, { allowMissing = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-1000); });
    child.once('error', (error) => reject(new Error(`启动 secret-tool 失败：${error.message}`)));
    child.once('close', (code) => {
      if (code === 0 || (allowMissing && (code === 1 || code === 3))) {
        resolve({ code: code ?? 1, stdout: stdout.trim() });
        return;
      }
      reject(new Error(`Secret Service ${action} 失败（exit ${code}）${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}`));
    });
    if (input === null) child.stdin.end();
    else child.stdin.end(input);
  });
}
