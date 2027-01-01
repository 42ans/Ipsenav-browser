/**
 * 共享 profile：多个 serve/DSH 会话链接到同一个 profile 主机。
 *
 * 验证：同一 profile 只有一个浏览器与锁；多个会话共享标签页；
 * 调用原子（串行）；旧 ref 在别人 observe 后仍可用、在别人写入后失效；
 * expectRevision 能检测观察后的改动；会话断开只解除链接。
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

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { STATE_DIR_NAME } = await import('../src/identity.js');

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-profile-host-'));
process.env.IPSENAV_HOME = HOME;
process.env.IPSENAV_PROFILE_IDLE_MS = '20000';

const { resolvePinnedChrome } = await import('../src/runtime.js');
const repoCacheDir = path.join(ROOT, STATE_DIR_NAME, 'cache');
const pinned = existsSync(repoCacheDir) ? await resolvePinnedChrome({ cacheDir: repoCacheDir }) : null;
const chromePath = pinned?.path;
if (chromePath) process.env.IPSENAV_CHROME = chromePath;

const { IpsenavClient } = await import('../src/sdk.js');
const { resolveProfileDir } = await import('../src/profile.js');

let server;
let base;

test.before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/one') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>one</title><h1>one</h1><button id="btn">go</button><p id="clicks">0</p>');
      return;
    }
    if (request.url === '/two') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>two</title><h1>two</h1><button id="btn">go</button><p id="clicks">0</p>');
      return;
    }
    response.writeHead(404);
    response.end('missing');
  });
  base = `http://127.0.0.1:${await listenSafe(server)}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(HOME, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

test('两个 serve 链接同一个 profile：共享浏览器、原子调用、ref 隔离与 revision 冲突', { timeout: 180000 }, async () => {
  const a = await new IpsenavClient().start();
  const b = await new IpsenavClient().start();
  try {
    // 两个会话各自链接到同一个 profile；主机只启动一个浏览器。
    const openedA = await a.open({ headless: true, chromePath, profile: 'shared', clientId: 'client-a', clientLabel: 'alice' });
    const openedB = await b.open({ headless: true, chromePath, profile: 'shared', clientId: 'client-b', clientLabel: 'bob' });
    assert.ok(openedA.sessionId && openedB.sessionId);
    assert.notEqual(openedA.sessionId, openedB.sessionId, '每个链接有自己的会话 id');
    assert.equal(openedA.profile?.name, 'shared');
    assert.equal(openedB.profile?.name, 'shared');

    const status = await a.call('profile.status', { profile: 'shared' });
    assert.equal(status.clients.length, 2);
    assert.deepEqual(status.clients.map((item) => item.label).sort(), ['alice', 'bob']);
    assert.equal(status.browser.open, true);

    // A 导航，B 立即看到同一个标签页。
    await a.act(openedA.sessionId, [{ op: 'navigate', url: `${base}/one` }]);
    const stateB = await b.state(openedB.sessionId);
    assert.equal(stateB.url, `${base}/one`, '另一个会话共享同一个浏览器与标签页');
    assert.equal(typeof stateB.revision, 'number');

    // 引用按会话隔离：B observe 不会覆盖 A 的 ref。
    const obsA = await a.observe(openedA.sessionId, { level: 'compact', fresh: true });
    const refA = obsA.page.nodes.find((node) => node.ref && node.actions?.includes('click'))?.ref
      ?? obsA.page.nodes.find((node) => node.ref)?.ref;
    assert.ok(refA, '紧凑观察应给出可点击的 ref');
    await b.observe(openedB.sessionId, { level: 'compact', fresh: true });
    const clicked = await a.act(openedA.sessionId, [{ op: 'click', ref: refA }]);
    assert.equal(clicked.ok, true, 'B 的 observe 不能让 A 的 ref 失效');

    // revision 冲突：A 观察后 B 写入，A 带旧 revision 的 act 被拒绝。
    const before = await a.state(openedA.sessionId);
    const previousRevision = before.revision;
    await b.act(openedB.sessionId, [{ op: 'click', selector: '#btn' }]);
    await assert.rejects(
      () => a.act(openedA.sessionId, [{ op: 'click', selector: '#btn' }], { expectRevision: previousRevision }),
      (error) => error.code === 'STALE_REVISION' && error.data?.currentRevision > previousRevision,
    );
    const fresh = await a.state(openedA.sessionId);
    assert.ok(fresh.revision > previousRevision);
    const second = await a.act(openedA.sessionId, [{ op: 'click', selector: '#btn' }], { expectRevision: fresh.revision });
    assert.equal(second.ok, true);

    // B 写入后 A 的旧 ref 失效，模型需要重新 observe。
    const staleObs = await a.observe(openedA.sessionId, { level: 'compact', fresh: true });
    const staleRef = staleObs.page.nodes.find((node) => node.ref)?.ref;
    await b.act(openedB.sessionId, [{ op: 'click', selector: '#btn' }]);
    const staleResult = await a.act(openedA.sessionId, [{ op: 'click', ref: staleRef }]);
    assert.equal(staleResult.steps?.[0]?.ok, false, '其他会话写入后旧 ref 应无法操作');
    assert.match(JSON.stringify(staleResult), /ref|重新|未知/i);

    // A 关闭链接，B 仍在同一页面/同一浏览器上继续。
    await a.close(openedA.sessionId);
    const stateAfterA = await b.state(openedB.sessionId);
    assert.equal(stateAfterA.alive, true);
    assert.equal(stateAfterA.url, `${base}/one`);
    const remaining = await b.call('profile.status', { profile: 'shared' });
    assert.deepEqual(remaining.clients.map((item) => item.id), ['client-b']);

    // B 显式关闭：最后一个链接关闭后浏览器与锁释放，profile 仍是持久目录可删除。
    await b.close(openedB.sessionId);
    const listed = await b.profileList();
    const item = listed.profiles.find((entry) => entry.name === 'shared');
    assert.ok(item, '共享 profile 仍是持久目录');
    assert.equal(item.locked, false, '最后一个会话显式关闭后 profile 锁应释放');
    assert.equal(existsSync(resolveProfileDir('shared')), true);
    const removed = await b.profileRemove('shared');
    assert.equal(removed.name, 'shared');
  } finally {
    await a.stop().catch(() => {});
    await b.stop().catch(() => {});
  }
});

test('会话断开只解除链接，宽限期内重新链接沿用同一浏览器；其他会话不受影响', { timeout: 120000 }, async () => {
  const c = await new IpsenavClient().start();
  let d;
  try {
    const opened = await c.open({ headless: true, chromePath, profile: 'idle', clientId: 'client-c', clientLabel: 'carol' });
    await c.act(opened.sessionId, [{ op: 'navigate', url: `${base}/two` }]);
    const before = await c.profileList();
    const locked = before.profiles.find((entry) => entry.name === 'idle');
    assert.ok(locked, 'idle profile 已创建');
    assert.equal(locked.locked, true, '浏览器运行时持有 profile 锁');

    // 不调用 session.close，直接断开 serve：隐式脱离，浏览器留给宽限期。
    await c.stop();
    await new Promise((resolve) => setTimeout(resolve, 400));
    d = await new IpsenavClient().start();
    const opened2 = await d.open({ headless: true, chromePath, profile: 'idle', clientId: 'client-d', clientLabel: 'dave' });
    const state = await d.state(opened2.sessionId);
    assert.equal(state.url, `${base}/two`, '宽限期内重新链接应看到同一浏览器与页面，而不是 PROFILE_BUSY');
    await d.close(opened2.sessionId);
    assert.equal(existsSync(resolveProfileDir('idle')), true);
  } finally {
    await d?.stop().catch(() => {});
  }
});
