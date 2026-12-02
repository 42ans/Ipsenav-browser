/**
 * 登录窗口的远程视图（v0.18，D31）：帧、点击、文本、导航、校验。
 *
 * 这里不弹任何窗口：`login.begin {mode:"headless"}` 在无头里开登录窗口，然后只走 RPC。
 * 验证的是"DSH 页面能看到什么、能输入什么"，而不是截图长什么样。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { listenSafe } from '../test-support/listen.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { STATE_DIR_NAME } = await import('../src/identity.js');

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-login-view-'));
process.env.IPSENAV_HOME = HOME;

const { resolvePinnedChrome } = await import('../src/runtime.js');
const repoCacheDir = path.join(ROOT, STATE_DIR_NAME, 'cache');
const pinned = existsSync(repoCacheDir) ? await resolvePinnedChrome({ cacheDir: repoCacheDir }) : null;
const chromePath = pinned?.path;

const { IpsenavClient } = await import('../src/sdk.js');
const { keyParams, mouseParams } = await import('../src/login-viewer.js');

let server;
let base;

/** 输入框固定在 (20,20)-(320,60)：坐标可预测，点击/输入都能断言。 */
test.before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/second') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>second</title><p>second</p>');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>form</title>
      <input id="q" style="position:absolute;left:20px;top:20px;width:300px;height:40px"
             oninput="document.title='typed:'+this.value">
      <p style="position:absolute;top:120px;left:20px">登录窗口远程视图</p>`);
  });
  base = `http://127.0.0.1:${await listenSafe(server)}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
});

test('输入映射：鼠标坐标/按键校验在转发前就完成', () => {
  assert.deepEqual(mouseParams({ event: 'down', x: 10, y: 20, button: 'left' }), {
    type: 'mousePressed',
    x: 10,
    y: 20,
    modifiers: 0,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  assert.equal(mouseParams({ event: 'wheel', x: 1, y: 2, deltaY: -120 }).type, 'mouseWheel');
  assert.equal(mouseParams({ event: 'move', x: 1, y: 2 }).button, 'none');
  assert.throws(() => mouseParams({ event: 'down', x: 'no', y: 2 }), /坐标非法/);
  assert.throws(() => mouseParams({ event: 'down', x: 1, y: 2, button: 'nope' }), /未知鼠标键/);
  assert.throws(() => mouseParams({ event: 'nope', x: 1, y: 2 }), /未知鼠标事件/);

  const enter = keyParams({ event: 'down', key: 'Enter' });
  assert.equal(enter.type, 'rawKeyDown');
  assert.equal(enter.windowsVirtualKeyCode, 13);
  assert.equal(keyParams({ event: 'up', key: 'Enter' }).type, 'keyUp');
  assert.throws(() => keyParams({ event: 'down', key: 'a' }), /不支持的按键/);
});

test('RPC：读帧 → 点击输入框 → 转发文本 → 导航 → 取消', async () => {
  const client = await new IpsenavClient().start();
  try {
    const begin = await client.loginBegin({ profile: 'lv-a', mode: 'headless', url: `${base}/`, chromePath });
    assert.equal(begin.mode, 'headless');
    assert.equal(begin.incognito, true);

    const view = await client.loginView(begin.loginId);
    assert.equal(typeof view.data, 'string');
    assert.match(view.data.slice(0, 6), /^\/9j\//, 'JPEG 头');
    assert.ok(view.w > 0 && view.h > 0, `视口应可读：${view.w}x${view.h}`);
    assert.match(view.url ?? '', /^http:\/\/127\.0\.0\.1:/);

    // 输入框在 (20,20)-(320,60)：点中心 (170,40) 让它拿到焦点。
    await client.loginInput(begin.loginId, [
      { type: 'mouse', event: 'move', x: 170, y: 40 },
      { type: 'mouse', event: 'down', x: 170, y: 40, clickCount: 1 },
      { type: 'mouse', event: 'up', x: 170, y: 40, clickCount: 1 },
    ]);
    await client.loginInput(begin.loginId, [{ type: 'text', text: 'hello' }]);

    let typed = null;
    // 并行跑全量时 Chromium 起得慢，输入落到页面可能要几秒；给足重试窗口。
    for (let i = 0; i < 80; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      typed = (await client.loginView(begin.loginId)).title;
      if (/typed:hello/.test(typed ?? '')) break;
    }
    assert.match(typed ?? '', /typed:hello/, `输入应落到页面上，实际 title=${typed}`);

    const nav = await client.loginNavigate(begin.loginId, `${base}/second`);
    assert.equal(nav.url, `${base}/second`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.match((await client.loginView(begin.loginId)).title ?? '', /second/);

    await assert.rejects(() => client.loginNavigate(begin.loginId, 'chrome://settings'), /只允许 http/);
    await assert.rejects(() => client.loginInput(begin.loginId, []), /events 必须是非空数组/);
    await assert.rejects(
      () => client.loginInput(begin.loginId, [{ type: 'text', text: '' }]),
      /text 为空/,
    );

    const cancelled = await client.loginCancel(begin.loginId);
    assert.equal(cancelled.cancelled, true);
  } finally {
    await client.stop();
  }
});
