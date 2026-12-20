/**
 * Firefox 核心纵向路径：真实 Firefox + geckodriver 的导航、观察、点击、填表、
 * 抽取、截图、跨源 frame 与关闭清理。
 *
 * 默认跳过；设置 IPSENAV_FIREFOX 与 IPSENAV_GECKODRIVER 指向真实可执行文件后运行。
 * 测试使用独立临时主目录，不写仓库状态。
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

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-firefox-home-'));
process.env.IPSENAV_HOME = HOME;
process.env.IPSENAV_BROWSER_MODE = 'firefox';

const { Session } = available ? await import('../src/session.js') : {};
const { resolveBrowser } = available ? await import('../src/engine.js') : {};
const { imageSize } = available ? await import('../src/image.js') : {};
const { sleep } = available ? await import('../src/util.js') : {};

let server;
let origin;
let crossOrigin;
let session;

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

test.before(async () => {
  if (!available) return;
  const main = http.createServer((request, response) => {
    const url = request.url.split('?')[0];
    response.setHeader('content-type', 'text/html; charset=utf-8');
    if (url === '/') {
      response.end(page('Firefox Home', `
        <h1>Firefox Core</h1>
        <button id="counter" onclick="this.dataset.n = String(Number(this.dataset.n||0)+1); document.getElementById('out').textContent = 'clicked ' + this.dataset.n">点我</button>
        <p id="out">none</p>
        <label for="name">姓名</label><input id="name" value="">
        <a id="next" href="/second">下一页</a>`));
      return;
    }
    if (url === '/second') {
      response.end(page('Second', '<h1 id="secondTitle">第二页</h1>'));
      return;
    }
    if (url === '/frames') {
      response.end(page('Frames', `<h1>Frames</h1><iframe id="cross" src="${crossOrigin}/child" style="width:300px;height:160px"></iframe>`));
      return;
    }
    if (url === '/long') {
      response.end(page('Long', '<h1 id="top">Top</h1><div style="height:2400px;background:linear-gradient(#fdd,#dfd,#ddf)"></div><p id="bottom">Bottom</p>'));
      return;
    }
    if (url === '/clicks') {
      response.end(page('Clicks', `
        <button id="multi" style="width:160px;height:60px">多点几次</button>
        <script>
          window.__events = [];
          const button = document.getElementById('multi');
          for (const type of ['click', 'dblclick']) {
            button.addEventListener(type, (event) => window.__events.push({ type, detail: event.detail }));
          }
        </script>`));
      return;
    }
    response.statusCode = 404;
    response.end('missing');
  });
  const cross = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(page('Cross Child', `<button id="frameBtn" onclick="parent.postMessage({frameClicks:(window.__c=(window.__c||0)+1)}, '*')">Frame Button</button>`));
  });
  origin = `http://127.0.0.1:${await listenSafe(main)}`;
  const crossPort = await listenSafe(cross);
  crossOrigin = `http://localhost:${crossPort}`;
  server = { main, cross };
});

test.after(async () => {
  if (session) await session.close().catch(() => {});
  if (server) {
    await new Promise((resolve) => server.main.close(resolve));
    await new Promise((resolve) => server.cross.close(resolve));
  }
  for (let i = 0; i < 10; i += 1) {
    try {
      await rm(HOME, { recursive: true, force: true });
      break;
    } catch {
      await sleep?.(100);
    }
  }
});

test('Firefox：browser_mode=firefox 解析到固定版本 Firefox 并打开真实会话', { skip }, async () => {
  const resolved = await resolveBrowser();
  assert.equal(resolved.engine, 'firefox');
  assert.equal(resolved.source, 'pinned');
  assert.equal(resolved.firefoxPath, firefoxPath);
  assert.equal(resolved.driverPath, driverPath);
  session = await Session.open();
  try {
    assert.equal(session.engine, 'firefox');
    assert.match(session.browser.product, /^Firefox\//);
    await session.navigate(origin + '/');
    assert.equal(await session.eval('document.title'), 'Firefox Home');
    const state = await session.state();
    assert.equal(state.engine, 'firefox');
    assert.equal(state.alive, true);
    assert.equal(state.url, origin + '/');
  } catch (error) {
    await session.close().catch(() => {});
    session = null;
    throw error;
  }
});

test('Firefox：观察索引、ref 点击、填写、抽取与文本输入', { skip }, async () => {
  const compact = await session.observe({ level: 'compact', fresh: true });
  const button = compact.page.nodes.find((node) => node.role === 'button' && node.name.includes('点我'));
  const input = compact.page.nodes.find((node) => node.role === 'textbox');
  assert.ok(button, 'compact 应包含按钮');
  assert.ok(input, 'compact 应包含文本框');
  const clicked = await session.act([{ op: 'click', ref: button.ref }]);
  assert.equal(clicked.ok, true);
  assert.equal(await session.eval('document.getElementById("out").textContent'), 'clicked 1');
  const filled = await session.act([{ op: 'fill', ref: input.ref, text: '火狐 abc' }]);
  assert.equal(filled.ok, true);
  assert.equal(await session.eval('document.getElementById("name").value'), '火狐 abc');
  const extracted = await session.extract({ mode: 'fields', fields: [{ name: 'out', selector: '#out' }] });
  assert.equal(extracted.items[0].value, 'clicked 1');
});

test('Firefox：历史、标签、截图与网络/控制台诊断可用', { skip }, async () => {
  const nav = await session.act([{ op: 'navigate', url: origin + '/second' }, { op: 'back' }]);
  assert.equal(nav.ok, true);
  assert.equal(await session.eval('location.pathname'), '/');
  const opened = await session.openTab(origin + '/second');
  assert.equal((await session.listTabs()).length, 2);
  assert.equal(await session.eval('location.pathname'), '/second');
  const closed = await session.closeTab(opened.targetId);
  assert.equal(closed.closed, opened.targetId);

  await session.navigate(origin + '/long');
  const viewport = await session.capture({ format: 'png' });
  const full = await session.capture({ format: 'png', fullPage: true });
  const vpSize = imageSize(viewport.buffer);
  const fullSize = imageSize(full.buffer);
  assert.ok(fullSize.height > vpSize.height * 2, '整页截图应高于视口');
  assert.equal(fullSize.width, vpSize.width);

  await session.devtools({ action: 'clear' });
  await session.navigate(origin + '/');
  const summary = await session.devtools({ action: 'summary' });
  assert.equal(summary.counts.pageErrors, 0);
  assert.equal(summary.counts.networkFailures, 0);
});

test('Firefox：跨源 iframe 切换到子 frame 后可直接点击', { skip }, async () => {
  await session.navigate(origin + '/frames');
  const frames = await session.listFrames();
  const cross = frames.find((frame) => frame.url === `${crossOrigin}/child`);
  assert.ok(cross, 'frame.list 应列出跨源 iframe');
  await session.selectFrame(cross.frameId);
  const clicked = await session.act([{ op: 'click', selector: '#frameBtn' }]);
  assert.equal(clicked.ok, true);
  await session.selectFrame(null);
  await sleep(150);
  await session.selectFrame(cross.frameId);
  assert.ok((await session.eval('window.__c')) >= 1);
  await session.selectFrame(null);
});

test('Firefox：clicks=2/3 在同一 BiDi 动作链中产生 dblclick 与递增 detail', { skip }, async () => {
  await session.navigate(origin + '/clicks');
  const doubleClicked = await session.act([{ op: 'click', selector: '#multi', clicks: 2 }]);
  assert.equal(doubleClicked.ok, true);
  let events = await session.eval('window.__events');
  assert.deepEqual(events.map((event) => `${event.type}:${event.detail}`), ['click:1', 'click:2', 'dblclick:2']);

  await session.navigate(origin + '/clicks');
  const tripleClicked = await session.act([{ op: 'click', selector: '#multi', clicks: 3 }]);
  assert.equal(tripleClicked.ok, true);
  events = await session.eval('window.__events');
  assert.deepEqual(events.map((event) => `${event.type}:${event.detail}`), ['click:1', 'click:2', 'dblclick:2', 'click:3']);
});

test('Firefox：关闭后临时 profile 被清理', { skip }, async () => {
  const dir = session.profile.dir;
  assert.equal(session.profile.persistent, false);
  assert.equal(existsSync(dir), true);
  await session.close();
  session = null;
  assert.equal(existsSync(dir), false);
});
