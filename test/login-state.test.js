/**
 * 登录态导入（v0.16 的 login）：解析、归一化、写进持久 profile、扩展真机验证。
 *
 * 背景（移植自 docs/04-decisions.md D27）：Chrome 127+ 的 cookie 是 v20
 * App-Bound Encryption，复制 profile 后连 Chrome 自己都解不开；Chrome 136+
 * 又禁止默认 profile 开调试端口。所以唯一入口是浏览器扩展的 chrome.cookies。
 */

import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { STATE_DIR_NAME } = await import('../src/identity.js');

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-login-home-'));
process.env.IPSENAV_HOME = HOME;

const { resolvePinnedChrome } = await import('../src/runtime.js');
const repoCacheDir = path.join(ROOT, STATE_DIR_NAME, 'cache');
const pinned = existsSync(repoCacheDir) ? await resolvePinnedChrome({ cacheDir: repoCacheDir }) : null;
const chromePath = pinned?.path;

const { Session } = await import('../src/session.js');
const { MAX_EXPORT_BYTES, importLoginState, parseLoginExport } = await import('../src/login-state.js');
const { buildExport } = await import('../extensions/login-export/popup.js');

const EXT_DIR = path.join(ROOT, 'extensions', 'login-export');

/** 扩展加载需要 pinned Chrome for Testing：标准版 Chrome 137+ 禁 `--load-extension`。 */
const EXT_SKIP = chromePath ? false : '需要 pinned Chrome for Testing（系统 Chrome 137+ 禁 --load-extension）';
const CLI = path.join(ROOT, 'src', 'cli.js');

const future = Math.floor(Date.now() / 1000) + 3600;

let server;
let base;

test.before(async () => {
  server = http.createServer((request, response) => {
    const cookie = request.headers.cookie ?? '';
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ cookie }));
  });
  base = `http://127.0.0.1:${await listenSafe(server)}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
});

test('解析：包装对象/裸数组、去重、丢弃非法与过期', () => {
  const cookies = [
    { name: 'a', value: '1', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, sameSite: 'lax', expirationDate: future },
    { name: 'a', value: '2', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, sameSite: 'lax', expirationDate: future },
    { name: 'bad name', value: 'x', domain: 'example.com', path: '/' },
    { name: 'expired', value: 'x', domain: 'example.com', path: '/', expirationDate: 1 },
    { name: 'p', value: 'v', domain: 'example.com', path: '/', secure: true, sameSite: 'no_restriction', partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false } },
  ];
  const parsed = parseLoginExport(JSON.stringify({
    format: 'ipsenav-login-export',
    version: 1,
    browser: 'chrome',
    exportedAt: '2026-11-26T00:00:00.000Z',
    cookies,
  }));
  assert.equal(parsed.count, 2);
  assert.equal(parsed.duplicates, 1);
  assert.equal(parsed.dropped, 2);
  assert.equal(parsed.domains, 2);
  const a = parsed.cookies.find((cookie) => cookie.name === 'a');
  assert.equal(a.value, '2', '同键后写覆盖先写');
  assert.equal(a.sameSite, 'Lax');
  assert.equal(a.expires, future);
  const p = parsed.cookies.find((cookie) => cookie.name === 'p');
  assert.deepEqual(p.partitionKey, { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false });
  assert.equal(p.secure, true);

  const bare = parseLoginExport(JSON.stringify(cookies));
  assert.equal(bare.count, 2);

  assert.throws(() => parseLoginExport('{not json'), (error) => error.code === 'INVALID_ARGUMENT');
  assert.throws(() => parseLoginExport(JSON.stringify({ format: 'other', cookies: [] })), /不认识的导出格式/);
  assert.throws(() => parseLoginExport(Buffer.alloc(MAX_EXPORT_BYTES + 1, 32)), /过大/);
  assert.throws(
    () => parseLoginExport(JSON.stringify({ cookies: Array.from({ length: 8001 }, (_, i) => ({ name: `c${i}`, value: 'v', domain: 'x.test', path: '/' })) })),
    /数量过多/,
  );
});

test('导入：写进 profile，页面收到 cookie，跨重启保留', async () => {
  const profile = 'login-a';
  const cookies = [
    { name: 'a', value: '1', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, expires: future },
    { name: 'b', value: '2', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, expires: future },
  ];

  const result = await importLoginState({ profile, cookies, chromePath });
  assert.equal(result.imported, 2);
  assert.equal(result.verified, 2);
  assert.equal(result.domains, 1);

  const session = await Session.open({ profile, chromePath, mode: 'headless' });
  try {
    await session.navigate(`${base}/echo`);
    const echoed = await session.eval('document.body.innerText');
    assert.match(echoed, /a=1/);
    assert.match(echoed, /b=2/);
    const { cookies: stored } = await session.cdp.send('Storage.getCookies');
    assert.equal(stored.length, 2);
  } finally {
    await session.close();
  }

  // 关掉再开：cookie 必须还在 profile 里。
  const again = await Session.open({ profile, chromePath, mode: 'headless' });
  try {
    const { cookies: stored } = await again.cdp.send('Storage.getCookies');
    assert.equal(stored.length, 2);
  } finally {
    await again.close();
  }
});

test('replace：导入前清掉旧 cookie，--replace 语义一致', async () => {
  const profile = 'login-b';
  await importLoginState({
    profile,
    cookies: [{ name: 'old', value: '1', domain: '127.0.0.1', path: '/', expires: future }],
    chromePath,
  });
  const result = await importLoginState({
    profile,
    cookies: [{ name: 'new', value: '2', domain: '127.0.0.1', path: '/', expires: future }],
    chromePath,
    replace: true,
  });
  assert.equal(result.replaced, true);
  assert.equal(result.verified, 1);

  const session = await Session.open({ profile, chromePath, mode: 'headless' });
  try {
    await session.navigate(`${base}/echo`);
    const echoed = await session.eval('document.body.innerText');
    assert.match(echoed, /new=2/);
    assert.doesNotMatch(echoed, /old=1/);
  } finally {
    await session.close();
  }
});

test('CLI login：从文件导入并默认删除源文件', async () => {
  const file = path.join(HOME, 'export.json');
  await writeFile(file, JSON.stringify({
    format: 'ipsenav-login-export',
    version: 1,
    cookies: [{ name: 'cli', value: 'yes', domain: '127.0.0.1', path: '/', expirationDate: future }],
  }), 'utf8');

  const run = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, IPSENAV_HOME: HOME },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
  });

  const result = await run(['login', '--profile', 'login-cli', '--file', file, ...(chromePath ? ['--chrome', chromePath] : [])]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /已导入 1\/1 条 cookie/);
  assert.equal(existsSync(file), false, '默认导入成功后删除源文件');

  const session = await Session.open({ profile: 'login-cli', chromePath, mode: 'headless' });
  try {
    await session.navigate(`${base}/echo`);
    assert.match(await session.eval('document.body.innerText'), /cli=yes/);
  } finally {
    await session.close();
  }
});

test('扩展：Chrome 里 chrome.cookies 能导出（不需要密码）', { skip: EXT_SKIP }, async () => {
  const session = await Session.open({ chromePath, mode: 'headless', extensions: [EXT_DIR] });
  try {
    await session.cdp.send('Storage.setCookies', {
      cookies: [
        { name: 'ext-a', value: '1', domain: '127.0.0.1', path: '/', secure: false, expires: future },
        { name: 'ext-b', value: '2', domain: '127.0.0.1', path: '/', secure: false, expires: future },
      ],
    });
    const extensions = await session.listExtensions();
    const installed = extensions.find((item) => item.name?.includes('Ipsenav'));
    assert.ok(installed?.id, `扩展应已加载：${JSON.stringify(extensions)}`);

    const { targetId } = await session.cdp.send('Target.createTarget', { url: `chrome-extension://${installed.id}/popup.html` });
    await session.switchTab(targetId);
    await session.waitFor({ expression: 'typeof __ipsenavCollect === "function"', timeout: 8000 });
    const data = await session.eval('__ipsenavCollect()', { awaitPromise: true });
    assert.equal(data.format, 'ipsenav-login-export');
    assert.equal(data.version, 1);
    assert.equal(data.cookies.length, 2);
    assert.deepEqual(data.cookies.map((cookie) => cookie.name).sort(), ['ext-a', 'ext-b']);

    // 导出结果能被同一个入口解析并导入另一个 profile。
    const parsed = parseLoginExport(JSON.stringify(data));
    assert.equal(parsed.count, 2);
    const result = await importLoginState({ profile: 'login-ext', cookies: parsed.cookies, chromePath });
    assert.equal(result.verified, 2);
  } finally {
    await session.close();
  }
});

test('扩展导出函数：排序与字段裁剪', () => {
  const data = buildExport([
    { name: 'z', value: '1', domain: 'b.test', path: '/', hostOnly: true, session: false, expirationDate: future },
    { name: 'a', value: '2', domain: 'a.test', path: '/', hostOnly: false, session: true },
  ], { now: new Date('2026-11-26T00:00:00.000Z') });
  assert.equal(data.format, 'ipsenav-login-export');
  assert.equal(data.exportedAt, '2026-11-26T00:00:00.000Z');
  assert.deepEqual(data.cookies.map((cookie) => cookie.domain), ['a.test', 'b.test']);
  assert.equal(data.cookies[1].expirationDate, future);
  assert.equal(data.cookies[0].session, true);
});
