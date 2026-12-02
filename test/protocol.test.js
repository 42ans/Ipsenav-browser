import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { IpsenavClient } from '../src/sdk.js';
import { FIXTURES_DIR } from '../src/paths.js';

const HIT = pathToFileURL(path.join(FIXTURES_DIR, 'hit-test.html')).href;

let client;

test.before(async () => {
  client = await new IpsenavClient().start();
});

test.after(async () => {
  await client?.stop();
});

test('协议版本与能力', async () => {
  const info = await client.version();
  assert.equal(info.protocolVersion, 1);
  assert.deepEqual(info.capabilities, ['act', 'observe', 'extract', 'state', 'screenshot', 'record', 'events', 'recover', 'login']);
});

test('宿主通过 JSON-RPC 完成 open → act → observe → close', async () => {
  const opened = await client.open({ headless: true, url: HIT });
  assert.ok(opened.sessionId);

  const act = await client.act(opened.sessionId, [
    { op: 'mouse.move', to: [580, 330], duration: 200 },
    { op: 'mouse.down' },
    { op: 'mouse.up' },
  ]);
  assert.equal(act.ok, true);

  const snapshot = await client.observe(opened.sessionId);
  assert.ok(snapshot.page.nodes.length > 0);
  assert.ok(snapshot.page.nodes.some((node) => node.role === 'button'));

  const focused = await client.observe(opened.sessionId, { focus: { role: 'button' }, limit: 5 });
  assert.equal(focused.level, 'focus');
  assert.ok(focused.page.total >= 1);
  assert.ok(focused.focus.role === 'button');

  const state = await client.state(opened.sessionId);
  assert.match(state.url, /hit-test\.html$/);

  const closed = await client.close(opened.sessionId);
  assert.equal(closed.closed, true);
});

test('extract 走 RPC：text 与 links 可用', async () => {
  const opened = await client.open({ headless: true, url: HIT });
  const text = await client.extract(opened.sessionId, { mode: 'text' });
  assert.equal(text.mode, 'text');
  assert.ok(text.text.length > 0, '正文不应为空');

  const links = await client.extract(opened.sessionId, { mode: 'links' });
  assert.ok(Array.isArray(links.links));

  await client.close(opened.sessionId);
});

test('未知方法与未知会话都有结构化错误', async () => {
  await assert.rejects(() => client.call('nope/nope'), (error) => error.code === 'UNSUPPORTED');
  await assert.rejects(() => client.observe('sess_missing'), (error) => error.code === 'INVALID_ARGUMENT');
});

test('截图：RPC 落盘并返回字节数', async () => {
  const opened = await client.open({ headless: true, url: HIT });
  const file = path.join(os.tmpdir(), `ipsenav-shot-${Date.now()}.png`);
  const shot = await client.screenshot(opened.sessionId, { saveTo: file });

  assert.equal(shot.format, 'png');
  assert.ok(shot.bytes > 1000, `截图太小: ${shot.bytes}`);
  assert.equal(shot.path, file);
  assert.ok(existsSync(file));

  await client.close(opened.sessionId);
  const { rm } = await import('node:fs/promises');
  await rm(file, { force: true });
});
