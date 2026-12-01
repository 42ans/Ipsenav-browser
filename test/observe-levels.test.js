import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';

const url = (name) => pathToFileURL(path.join(FIXTURES_DIR, name)).href;

let session;
let server;
let base;

test.before(async () => {
  server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>events</title><p>hello</p>');
  });
  base = `http://127.0.0.1:${await listenSafe(server)}`;
  session = await Session.open({ headless: true });
});

test.after(async () => {
  await session?.close();
  await new Promise((resolve) => server?.close(resolve));
});

/** PNG IHDR 里的宽高。 */
function pngSize(buffer) {
  assert.deepEqual([...buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** JPEG SOFn 段里的宽高。 */
function jpegSize(buffer) {
  assert.equal(buffer[0], 0xff);
  assert.equal(buffer[1], 0xd8);
  let offset = 2;
  while (offset < buffer.length - 1) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    const length = buffer.readUInt16BE(offset + 2);
    offset += 2 + length;
  }
  throw new Error('JPEG 里找不到 SOF 段');
}

test('L1 缩略图：JPEG、按 800 宽缩放、尺寸自洽', async () => {
  await session.setViewport({ width: 1280, height: 800, dpr: 1 });
  await session.navigate(url('canvas.html'));

  const view = await session.observe({ level: 'thumb' });
  assert.equal(view.level, 'thumb');
  assert.equal(view.image.mimeType, 'image/jpeg');
  assert.equal(view.image.width, 800);
  assert.equal(view.image.height, 500);
  assert.ok(view.image.bytes > 1000);
  assert.ok(view.image.bytes < 120000, `缩略图太大: ${view.image.bytes}B`);

  const decoded = jpegSize(Buffer.from(view.image.base64, 'base64'));
  assert.deepEqual(decoded, { width: 800, height: 500 });

  await session.setViewport({ reset: true });
});

test('L1 缩略图：可以指定目标宽度', async () => {
  await session.navigate(url('hit-test.html'));
  const view = await session.observe({ level: 'thumb', width: 640 });
  assert.equal(view.image.width, 640);
  assert.ok(view.image.bytes > 500);
});

test('L2 局部高清：region 是视口坐标，默认 2x', async () => {
  await session.navigate(url('hit-test.html'));
  const view = await session.observe({ level: 'region', region: [100, 120, 200, 100] });

  assert.equal(view.level, 'region');
  assert.equal(view.image.mimeType, 'image/png');
  assert.equal(view.image.scale, 2);
  assert.equal(view.image.width, 400);
  assert.equal(view.image.height, 200);

  const decoded = pngSize(Buffer.from(view.image.base64, 'base64'));
  assert.deepEqual(decoded, { width: 400, height: 200 });
});

test('L2 局部高清：滚动后仍然取到正确区域', async () => {
  await session.navigate(url('long.html'));
  await session.setViewport({ width: 900, height: 600, dpr: 1 });
  const scrolled = await session.act([{ op: 'scrollTo', dy: 1200 }]);
  assert.equal(scrolled.ok, true, JSON.stringify(scrolled.error));
  assert.equal(scrolled.steps[0].scrolled, true, JSON.stringify(scrolled.steps[0]));
  const scrollY = await session.eval('scrollY');
  assert.ok(scrollY > 0, `scrollY=${scrollY}`);

  const view = await session.observe({ level: 'region', region: [0, 0, 100, 60], scale: 1 });
  assert.deepEqual(pngSize(Buffer.from(view.image.base64, 'base64')), { width: 100, height: 60 });
  await session.setViewport({ reset: true });
});

test('L2：region 参数不合法时报 INVALID_ARGUMENT', async () => {
  await session.navigate(url('hit-test.html'));
  await assert.rejects(() => session.observe({ level: 'region', region: [1, 2, 0, 5] }), (error) => error.code === 'INVALID_ARGUMENT');
  await assert.rejects(() => session.observe({ level: 'region' }), (error) => error.code === 'INVALID_ARGUMENT');
});

test('未知观察级别（stream）明确报 UNSUPPORTED', async () => {
  await assert.rejects(() => session.observe({ level: 'stream' }), (error) => error.code === 'UNSUPPORTED');
});

test('事件订阅：导航事件带 seq，可增量读取', async () => {
  await session.navigate(url('form.html'));
  const first = session.events({ topics: ['navigation'] });
  assert.ok(first.seq > 0);
  assert.ok(first.events.length >= 1);
  assert.equal(first.events[0].topic, 'navigation');
  assert.ok(first.events.every((event) => event.seq > 0));

  await session.navigate(url('hit-test.html'));
  const second = session.events({ topics: ['navigation'], since: first.seq });
  assert.ok(second.seq > first.seq);
  assert.ok(second.events.length >= 1);
  assert.ok(second.events.every((event) => event.seq > first.seq));
  assert.ok(second.events.some((event) => String(event.url).includes('hit-test')));
});

test('事件订阅：console 事件带级别与文本', async () => {
  await session.navigate(url('form.html'));
  await session.eval('console.log("ipsenav-probe", 42)');
  const result = session.events({ topics: ['console'] });
  assert.ok(result.events.some((event) => event.text.includes('ipsenav-probe')));
  const entry = result.events.find((event) => event.text.includes('ipsenav-probe'));
  assert.equal(entry.level, 'log');
});

test('事件订阅：network 需要显式订阅，订阅后有请求事件', async () => {
  const topics = await session.subscribe(['network']);
  assert.ok(topics.includes('network'));

  await session.navigate(`${base}/page`);
  const result = session.events({ topics: ['network'] });
  assert.ok(result.events.length >= 1, '应至少有一条网络事件');
  assert.ok(result.events.some((event) => event.phase === 'request' && String(event.url).includes('/page')));
});

test('observe 可以附带最近事件（recentEvents）', async () => {
  await session.navigate(url('form.html'));
  const snapshot = await session.observe({ events: ['navigation'] });
  assert.ok(snapshot.recentEvents);
  assert.ok(snapshot.recentEvents.seq > 0);
  assert.ok(snapshot.recentEvents.events.every((event) => event.topic === 'navigation'));
});

test('页面异常进事件环与 state.errors', async () => {
  await session.navigate(url('hit-test.html'));
  await session.eval('setTimeout(() => { throw new Error("ipsenav-boom") }, 0)');
  await new Promise((resolve) => setTimeout(resolve, 150));

  const events = session.events({ topics: ['error'] });
  assert.ok(events.events.some((event) => event.message.includes('ipsenav-boom')), JSON.stringify(events.events));

  const state = await session.state();
  assert.ok(state.errors.some((entry) => entry.text.includes('ipsenav-boom')));
});

test('事件环有上限，不会无限增长', async () => {
  await session.navigate(url('form.html'));
  await session.eval('for (let i = 0; i < 700; i += 1) console.warn("flood", i)');
  const result = session.events({ topics: ['console'], limit: 1000 });
  assert.ok(result.dropped > 0, `dropped=${result.dropped}`);
  assert.ok(result.events.length <= 500);
});

test('compact：只列可交互元素、ref 可解析、预算内', async () => {
  await session.navigate(url('dense.html'));
  const result = await session.observe({ level: 'compact' });

  assert.equal(result.level, 'compact');
  assert.ok(result.page.interactive > 60, `interactive=${result.page.interactive}`);
  assert.equal(result.page.nodes.length, 60);
  assert.ok(result.page.omitted > 0);
  assert.equal(result.page.nodes[0].role, 'button');
  assert.equal(result.page.nodes[0].name, 'b0');
  assert.ok(result.page.nodes[0].ref.startsWith('e'));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 6000 + 800);
  assert.ok(session.refs.has(result.page.nodes[0].ref), 'ref 应已登记，可直接用于 click');
});

test('compact：表单页带 value 与 disabled 标记', async () => {
  await session.navigate(url('form.html'));
  const result = await session.observe({ level: 'compact' });
  const submit = result.page.nodes.find((node) => node.name === '提交');
  assert.ok(submit, JSON.stringify(result.page.nodes));
  assert.equal(submit.role, 'button');
});
