/**
 * Firefox 登录窗口与登录态往返：临时 profile 登录 → BiDi 导出 → 持久 Firefox
 * profile 写入 → 关闭重启后站点仍收到 cookie。默认跳过，真实浏览器测试见文件头条件。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { listenSafe } from '../test-support/listen.js';

const firefoxPath = process.env.IPSENAV_FIREFOX;
const driverPath = process.env.IPSENAV_GECKODRIVER;
const supported = process.platform === 'linux' && process.arch === 'x64';
const available = supported && Boolean(firefoxPath && driverPath && existsSync(firefoxPath) && existsSync(driverPath));
const skip = available ? false : supported ? '需要设置 IPSENAV_FIREFOX 与 IPSENAV_GECKODRIVER 指向真实 Firefox 与 geckodriver' : 'Firefox 后端当前仅支持 Linux x64';

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-firefox-login-'));
process.env.IPSENAV_HOME = HOME;
process.env.IPSENAV_BROWSER_MODE = 'firefox';

const { Session } = available ? await import('../src/session.js') : {};
const {
  openLoginBrowser,
  captureLoginCookies,
  commitFirefoxLoginProfile,
  cancelFirefoxLoginProfile,
} = available ? await import('../src/login-browser.js') : {};
const { importLoginState } = available ? await import('../src/login-state.js') : {};
const { IpsenavClient } = available ? await import('../src/sdk.js') : {};

let server;
let origin;
test.before(async () => {
  if (!available) return;
  server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    if (request.url === '/login') {
      response.setHeader('set-cookie', [
        'ff_session=session-value; Path=/; HttpOnly; SameSite=Lax',
        'ff_pref=persistent-value; Path=/; Max-Age=86400; SameSite=Strict',
      ]);
      response.end('<!doctype html><title>Login</title>signed in');
      return;
    }
    if (request.url === '/chips') {
      response.setHeader('set-cookie', [
        'ff_normal=normal-value; Path=/; Max-Age=3600; SameSite=Lax',
        'ff_chip=partitioned-value; Path=/; Max-Age=3600; Secure; SameSite=None; Partitioned',
        'ff_session_dev=dev-session; Path=/; SameSite=Lax',
        'ff_session_secure=secure-session; Path=/; Secure; SameSite=Lax',
      ]);
      response.end('<!doctype html><title>CHIPS</title>partitioned');
      return;
    }
    response.end(`<!doctype html><title>Home</title><p id="cookies">${request.headers.cookie ?? ''}</p>`);
  });
  origin = `http://127.0.0.1:${await listenSafe(server)}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(HOME, { recursive: true, force: true }).catch(() => {});
});

test('Firefox：临时登录窗口导出 cookie 并写回持久 profile，重启后仍生效', { skip }, async () => {
  const login = await openLoginBrowser({ mode: 'headless' });
  let captured;
  try {
    await login.navigate(origin + '/login');
    captured = await captureLoginCookies(login);
  } finally {
    await login.close().catch(() => {});
  }
  assert.equal(captured.cookies.length, 2);
  const byName = Object.fromEntries(captured.cookies.map((cookie) => [cookie.name, cookie]));
  assert.equal(byName.ff_session.value, 'session-value');
  assert.equal(byName.ff_session.httpOnly, true);
  assert.ok(byName.ff_pref.expires > Math.floor(Date.now() / 1000), 'expiry 应从 Firefox 原始 expiry 保留');

  const imported = await importLoginState({
    profile: 'ff-login-roundtrip',
    cookies: captured.cookies,
    mode: 'headless',
  });
  assert.equal(imported.imported, 2);
  assert.equal(imported.accepted, 2);
  assert.equal(imported.verified, 2);
  assert.equal(imported.sessionConverted, 1);

  const reopened = await Session.open({ profile: 'ff-login-roundtrip', mode: 'headless' });
  try {
    await reopened.navigate(origin + '/');
    const header = await reopened.eval('document.getElementById("cookies").textContent');
    assert.match(header, /ff_session=session-value/);
    assert.match(header, /ff_pref=persistent-value/);
  } finally {
    await reopened.close().catch(() => {});
  }
});

test('Firefox：replace=true 清空目标 profile 的旧 cookie 后再写入', { skip }, async () => {
  const first = await importLoginState({
    profile: 'ff-login-replace',
    cookies: [
      { name: 'old', value: 'stale', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, expires: Math.floor(Date.now() / 1000) + 3600 },
      { name: 'keep', value: 'before', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, expires: Math.floor(Date.now() / 1000) + 3600 },
    ],
  });
  assert.equal(first.verified, 2);
  const second = await importLoginState({
    profile: 'ff-login-replace',
    cookies: [
      { name: 'new', value: 'fresh', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, expires: Math.floor(Date.now() / 1000) + 3600 },
    ],
    replace: true,
  });
  assert.equal(second.verified, 1);

  const reopened = await Session.open({ profile: 'ff-login-replace', mode: 'headless' });
  try {
    await reopened.navigate(origin + '/');
    const header = await reopened.eval('document.getElementById("cookies").textContent');
    assert.equal(header.trim(), 'new=fresh');
  } finally {
    await reopened.close().catch(() => {});
  }
});

test('Firefox：登录克隆保留目标已有数据，提交后包含分区 Cookie，取消则完全丢弃', { skip }, async () => {
  const existing = await importLoginState({
    profile: 'ff-login-clone',
    cookies: [
      { name: 'existing', value: 'keep-me', domain: '127.0.0.1', path: '/', secure: false, httpOnly: false, expires: Math.floor(Date.now() / 1000) + 3600 },
    ],
  });
  assert.equal(existing.verified, 1);

  const login = await openLoginBrowser({ mode: 'headless', profile: 'ff-login-clone' });
  let committed;
  try {
    await login.navigate(origin + '/chips');
    const captured = await captureLoginCookies(login);
    assert.equal(captured.cookies.some((cookie) => cookie.name === 'ff_chip'), true);
    committed = await commitFirefoxLoginProfile(login);
  } finally {
    await cancelFirefoxLoginProfile(login).catch(() => {});
  }
  assert.equal(committed.method, 'firefox-profile-clone');
  assert.equal(committed.sessionConverted, 1);
  assert.equal(committed.skippedSecureSession, 1);

  const reopened = await Session.open({ profile: 'ff-login-clone', mode: 'headless' });
  try {
    await reopened.navigate(origin + '/');
    const header = await reopened.eval('document.getElementById("cookies").textContent');
    assert.match(header, /existing=keep-me/);
    assert.match(header, /ff_normal=normal-value/);
    assert.match(header, /ff_chip=partitioned-value/);
    assert.match(header, /ff_session_dev=dev-session/);
    assert.doesNotMatch(header, /ff_session_secure=secure-session/);
  } finally {
    await reopened.close().catch(() => {});
  }

  let DatabaseSync = null;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    // Node 22 早期小版本没有 node:sqlite；仍已由 profile 克隆方式保证 sqlite 原样复制。
  }
  if (DatabaseSync) {
    const db = new DatabaseSync(path.join(HOME, '.ipsenav', 'profiles', '.firefox', 'ff-login-clone', 'cookies.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare("SELECT name, isPartitionedAttributeSet FROM moz_cookies WHERE name IN ('ff_normal', 'ff_chip')").all();
      const byName = Object.fromEntries(rows.map((row) => [row.name, row.isPartitionedAttributeSet]));
      assert.equal(byName.ff_chip, 1, 'Partitioned Cookie 必须保留分区属性');
      assert.equal(byName.ff_normal, 0);
    } finally {
      db.close();
    }
  }

  const cancelled = await openLoginBrowser({ mode: 'headless', profile: 'ff-login-cancel' });
  try {
    await cancelled.navigate(origin + '/login');
    assert.equal((await captureLoginCookies(cancelled)).cookies.length, 2);
  } finally {
    await cancelFirefoxLoginProfile(cancelled);
  }
  const afterCancel = await Session.open({ profile: 'ff-login-cancel', mode: 'headless' });
  try {
    await afterCancel.navigate(origin + '/');
    assert.equal((await afterCancel.eval('document.getElementById("cookies").textContent')).trim(), '');
  } finally {
    await afterCancel.close().catch(() => {});
  }
});

test('Firefox RPC：login.begin/commit 使用 profile 克隆并写回目标', { skip }, async () => {
  const client = await new IpsenavClient().start();
  try {
    const begin = await client.loginBegin({
      profile: 'ff-login-rpc',
      mode: 'headless',
      url: origin + '/login',
    });
    assert.ok(begin.loginId);
    const committed = await client.loginCommit(begin.loginId);
    assert.equal(committed.method, 'firefox-profile-clone');
    assert.equal(committed.profile, 'ff-login-rpc');
    assert.equal(committed.sessionConverted, 1);
  } finally {
    await client.stop();
  }
  const reopened = await Session.open({ profile: 'ff-login-rpc', mode: 'headless' });
  try {
    await reopened.navigate(origin + '/');
    const header = await reopened.eval('document.getElementById("cookies").textContent');
    assert.match(header, /ff_session=session-value/);
    assert.match(header, /ff_pref=persistent-value/);
  } finally {
    await reopened.close().catch(() => {});
  }
});
