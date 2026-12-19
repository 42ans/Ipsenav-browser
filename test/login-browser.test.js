/**
 * 内置登录窗口（v0.17）：用户在我们的临时浏览器里手动登录，再把 cookie 复制进 profile。
 *
 * 测的是"复制"这段管道：从登录窗口读 cookie → 归一化 → 写进目标 profile → 目标会话可见。
 * 真实登录动作由人完成，自动化里用本地 HTTP fixture 的 Set-Cookie 模拟，不涉及任何密码。
 */

import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { STATE_DIR_NAME } = await import('../src/identity.js');

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-login-browser-'));
process.env.IPSENAV_HOME = HOME;

const { resolvePinnedChrome } = await import('../src/runtime.js');
const repoCacheDir = path.join(ROOT, STATE_DIR_NAME, 'cache');
const pinned = existsSync(repoCacheDir) ? await resolvePinnedChrome({ cacheDir: repoCacheDir }) : null;
const chromePath = pinned?.path;
if (chromePath) process.env.IPSENAV_CHROME = chromePath;

const { Session } = await import('../src/session.js');
const { captureLoginCookies, openLoginBrowser } = await import('../src/login-browser.js');
const { importLoginState } = await import('../src/login-state.js');
const { IpsenavClient } = await import('../src/sdk.js');

const CLI = path.join(ROOT, 'src', 'cli.js');

let server;
let base;

/** 模拟"用户已登录"的站点：/set 种两个 session cookie，/set-persist 种一个持久 cookie，/echo 回显 cookie。 */
test.before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/set') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': ['lb=1; Path=/', 'lb2=2; Path=/'],
      });
      response.end('<!doctype html><title>set</title><p>cookie set</p>');
      return;
    }
    if (request.url === '/set-persist') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': ['lp=1; Max-Age=3600; Path=/'],
      });
      response.end('<!doctype html><title>persist</title><p>persistent cookie set</p>');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ cookie: request.headers.cookie ?? '' }));
  });
  base = `http://127.0.0.1:${await listenSafe(server)}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
});

test('捕获：从登录窗口读到 cookie，写进 profile 后目标会话可见；窗口关闭即删临时目录', async () => {
  const login = await Session.open({ mode: 'headless', chromePath });
  try {
    await login.navigate(`${base}/set`);
    const captured = await captureLoginCookies(login);
    assert.equal(captured.cookies.length, 2);
    assert.deepEqual(captured.cookies.map((cookie) => cookie.name).sort(), ['lb', 'lb2']);
    assert.equal(captured.domains, 1);
    assert.equal(captured.topDomains[0].domain, '127.0.0.1');

    const result = await importLoginState({ profile: 'lb-a', cookies: captured.cookies, chromePath });
    assert.equal(result.verified, 2);

    const target = await Session.open({ profile: 'lb-a', chromePath, mode: 'headless' });
    try {
      await target.navigate(`${base}/echo`);
      const echoed = await target.eval('document.body.innerText');
      assert.match(echoed, /lb=1/);
      assert.match(echoed, /lb2=2/);
    } finally {
      await target.close();
    }

    const tempDir = login.chrome.profileDir;
    assert.equal(existsSync(tempDir), true, '登录窗口运行期间临时目录存在');
    await login.close();
    assert.equal(existsSync(tempDir), false, '登录窗口关闭后临时目录应删除');
  } finally {
    await login.close().catch(() => {});
  }
});

test('登录窗口无痕：页面在 OTR 上下文里，窗口里的登录态不会写进 profile', async () => {
  const login = await openLoginBrowser({ mode: 'headless', chromePath, startUrl: `${base}/set` });
  const tempDir = login.chrome.profileDir;
  try {
    assert.equal(login.incognito, true);
    assert.ok(login.browserContextId, '无痕会话应有 OTR browser context');
    assert.equal((await captureLoginCookies(login)).cookies.length, 2, '无痕上下文里仍读得到 cookie（复制依赖它）');
  } finally {
    await login.close();
  }
  assert.equal(existsSync(tempDir), false, '关闭后临时目录应删除');
  assert.equal(login.browserContextId, null, '关闭后上下文的 id 应清掉');

  // 判据不是"参数带了就算"：无痕写进同一个命名 profile 的持久 cookie，重开普通会话不应可见。
  const otr = await Session.open({ profile: 'lb-otr', mode: 'headless', chromePath, incognito: true });
  try {
    await otr.navigate(`${base}/set-persist`);
    assert.equal((await captureLoginCookies(otr)).cookies.length, 1);
  } finally {
    await otr.close();
  }

  const reopened = await Session.open({ profile: 'lb-otr', mode: 'headless', chromePath });
  try {
    await reopened.navigate(`${base}/echo`);
    assert.doesNotMatch(await reopened.eval('document.body.innerText'), /lp=1/, '无痕窗口的 cookie 不应留在 profile 里');
  } finally {
    await reopened.close();
  }

  // 对照组：普通会话写同一 profile，重开后读得到——证明上面"读不到"是无痕造成的。
  const plain = await Session.open({ profile: 'lb-otr', mode: 'headless', chromePath });
  try {
    await plain.navigate(`${base}/set-persist`);
  } finally {
    await plain.close();
  }

  const verify = await Session.open({ profile: 'lb-otr', mode: 'headless', chromePath });
  try {
    await verify.navigate(`${base}/echo`);
    assert.match(await verify.eval('document.body.innerText'), /lp=1/, '普通会话的 cookie 应保留（对照组）');
  } finally {
    await verify.close();
  }
});

test('RPC：login.begin → login.commit 把窗口 cookie 写进 profile', async () => {
  const client = await new IpsenavClient().start();
  try {
    const info = await client.version();
    assert.ok(info.capabilities.includes('login'));

    const begin = await client.loginBegin({
      profile: 'lb-rpc',
      mode: 'headless',
      url: `${base}/set`,
      chromePath,
    });
    assert.ok(begin.loginId);
    assert.equal(begin.profile, 'lb-rpc');

    const committed = await client.loginCommit(begin.loginId);
    assert.equal(committed.verified, 2);
    assert.equal(committed.profile, 'lb-rpc');

    const session = await Session.open({ profile: 'lb-rpc', chromePath, mode: 'headless' });
    try {
      await session.navigate(`${base}/echo`);
      assert.match(await session.eval('document.body.innerText'), /lb=1/);
    } finally {
      await session.close();
    }

    await assert.rejects(() => client.loginCommit(begin.loginId), /未知登录会话/);
  } finally {
    await client.stop();
  }
});

test('RPC：没有 cookie 时 commit 报错且窗口保留，cancel 后清掉', async () => {
  const client = await new IpsenavClient().start();
  try {
    const begin = await client.loginBegin({ profile: 'lb-empty', mode: 'headless', chromePath });
    await assert.rejects(() => client.loginCommit(begin.loginId), /没有捕获到 cookie/);

    // 窗口还在：commit 仍可再次尝试（这里直接取消）。
    const cancel = await client.loginCancel(begin.loginId);
    assert.equal(cancel.cancelled, true);
    await assert.rejects(() => client.loginCommit(begin.loginId), /未知登录会话/);
  } finally {
    await client.stop();
  }
});

test('CLI：--browser 在非交互终端里明确拒绝，不开窗口', async () => {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'login', '--profile', 'lb-cli', '--browser'], {
      env: { ...process.env, IPSENAV_HOME: HOME },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /--browser 需要交互终端/);
});
