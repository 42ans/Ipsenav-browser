/**
 * 会话自愈（v0.13）：浏览器被杀后的恢复。
 *
 * 关键约束（D22）：
 * - 恢复浏览器，**不重放动作**——act 返回 SESSION_LOST + executed:0；
 * - 默认开，`recover:false` 关；
 * - 命名 profile 恢复后锁重新持有、登录态还在；一次性 profile 复用原目录；
 * - 恢复失败不反复起浏览器（recoveryDisabled）。
 *
 * 用临时 IPSENAV_HOME + 仓库里 pinned 的 Chromium 跑，避免污染仓库状态。
 */

import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IpsenavClient } from '../src/sdk.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { STATE_DIR_NAME } = await import('../src/identity.js');

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-recover-home-'));
process.env.IPSENAV_HOME = HOME;

/**
 * 仓库里 pinned 的 Chromium。
 *
 * 按 runtime.json 重新解析，缓存根取状态目录；不读 config.json 里记的绝对路径：
 * 目录一改名那个路径就失效（v0.14 踩过一次）。
 */
const { resolvePinnedChrome } = await import('../src/runtime.js');
const repoCacheDir = path.join(ROOT, STATE_DIR_NAME, 'cache');
const pinned = existsSync(repoCacheDir) ? await resolvePinnedChrome({ cacheDir: repoCacheDir }) : null;
const chromePath = pinned?.path;

const { Session } = await import('../src/session.js');
const { killChromeProcesses } = await import('../src/chrome.js');
const { LOCK_FILE, resolveProfileDir } = await import('../src/profile.js');
const { sleep } = await import('../src/util.js');

let server;
let base;
let hits = 0;

test.before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/set') {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'ipsenav_recover=1; Path=/; Max-Age=86400' });
      response.end('<!doctype html><title>set</title>cookie set');
      return;
    }
    if (request.url === '/check') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(`<!doctype html><title>check</title><body>${request.headers.cookie ?? ''}</body>`);
      return;
    }
    if (request.url === '/hit') hits += 1;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>${request.url}</title><body>${request.url} hits=${hits}</body>`);
  });
  base = `http://127.0.0.1:${await listenSafe(server)}`;
});

test.after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  // Windows 上 Chrome 退出后句柄可能还占用一两秒。
  for (let i = 0; i < 10; i += 1) {
    try {
      await rm(HOME, { recursive: true, force: true });
      break;
    } catch {
      await sleep(200);
    }
  }
});

/** 打开一个测试会话；chromePath 固定为仓库里 pin 的版本。 */
function open(options = {}) {
  return Session.open({ headless: true, chromePath, ...options });
}

/** 杀掉会话的浏览器进程树，并等 CDP 侧真的观察到断开。 */
async function crash(session) {
  await killChromeProcesses(session.chrome.profileDir);
  // 全量并行跑时机器上同时有好几个 Chrome，Windows 关句柄 + WebSocket 事件投递会慢；
  // 5 秒偶尔不够（2026-12-01 全量跑就因此偶发失败），放宽到 15 秒，单跑时几乎立刻返回。
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !session.health().lost) await sleep(50);
  assert.equal(session.health().lost, true, '杀掉后应观察到 CDP 断开');
}

async function closeQuietly(session) {
  if (!session) return;
  await session.close().catch(() => {});
}

/** 起一个"别的活进程"，用来模拟 profile 被占用。 */
function spawnAliveProcess() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true });
  return child;
}

test('一次性 profile：浏览器被杀后 state 自动恢复并回到原 URL', async () => {
  const session = await open();
  const dir = session.chrome.profileDir;
  try {
    await session.navigate(`${base}/a`);
    await session.setViewport({ width: 900, height: 600 });
    const before = await session.observe();
    assert.ok(before.page.nodes.length > 0);

    await crash(session);
    assert.equal(session.health().alive, false);

    const startedAt = Date.now();
    const state = await session.state();
    const elapsed = Date.now() - startedAt;

    assert.equal(state.alive, true);
    assert.match(state.url, /\/a$/);
    assert.equal(state.recovered.recovered, true);
    assert.equal(state.recovered.count, 1);
    assert.equal(state.recovered.attempts, 1);
    assert.equal(state.recovered.resumeUrl, `${base}/a`);
    assert.ok(elapsed < 8000, `恢复太慢: ${elapsed}ms`);
    assert.equal(existsSync(dir), true, '一次性目录应被复用而不是删掉重建');

    const viewport = await session.eval('({ w: innerWidth, h: innerHeight })');
    assert.equal(viewport.w, 900, '用户设过的视口应在恢复后保留');
    assert.equal(viewport.h, 600);
  } finally {
    await closeQuietly(session);
  }
});

test('act 不重放：恢复只重建浏览器，步骤一条都不执行', async () => {
  const session = await open();
  const before = hits;
  try {
    await session.navigate(`${base}/a`);
    await crash(session);

    const first = await session.act([{ op: 'navigate', url: `${base}/hit` }]);
    assert.equal(first.ok, false);
    assert.equal(first.error.code, 'SESSION_LOST');
    assert.equal(first.error.recovered, true);
    assert.equal(first.executed, 0);
    assert.deepEqual(first.steps, []);
    assert.equal(hits, before, '恢复路径不能执行步骤（否则会重复提交）');
    assert.equal(first.error.resumeUrl, `${base}/a`);

    // 调用方确认后显式重发，这一次才真的执行。
    const second = await session.act([{ op: 'navigate', url: `${base}/hit` }]);
    assert.equal(second.ok, true);
    assert.equal(hits, before + 1);
  } finally {
    await closeQuietly(session);
  }
});

test('命名 profile：恢复后锁重新持有，登录 cookie 还在', async () => {
  const name = `recover-${Date.now().toString(36)}`;
  const session = await open({ profile: name });
  const dir = resolveProfileDir(name);
  try {
    await session.navigate(`${base}/set`);
    await crash(session);

    const state = await session.state();
    assert.equal(state.alive, true);
    assert.equal(state.profile.name, name);
    assert.equal(state.recovered.count, 1);

    const lock = JSON.parse(await readFile(path.join(dir, LOCK_FILE), 'utf8'));
    assert.equal(lock.pid, process.pid, '恢复后锁应重新由本进程持有');

    await session.navigate(`${base}/check`);
    const body = await session.eval('document.body.textContent');
    assert.match(body, /ipsenav_recover=1/, '持久 cookie 应随 profile 保留');
  } finally {
    await closeQuietly(session);
    for (let i = 0; i < 10; i += 1) {
      try {
        await rm(dir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(200);
      }
    }
  }
});

test('recover:false：只报错，不重建浏览器', async () => {
  const session = await open({ recover: false });
  try {
    await session.navigate(`${base}/a`);
    await crash(session);

    for (let i = 0; i < 2; i += 1) {
      await assert.rejects(
        () => session.state(),
        (error) => {
          assert.equal(error.code, 'SESSION_LOST');
          assert.equal(error.extra?.recoverable, false);
          assert.equal(error.extra?.recovered, false);
          return true;
        },
      );
    }
    assert.equal(session.recoveries, 0);
  } finally {
    await closeQuietly(session);
  }
});

test('恢复失败：profile 被别的活进程占用时报 PROFILE_BUSY', async () => {
  const name = `recover-${Date.now().toString(36)}`;
  const child = spawnAliveProcess();
  const session = await open({ profile: name });
  const dir = resolveProfileDir(name);
  try {
    await session.navigate(`${base}/a`);
    // 模拟"浏览器崩溃后、恢复前，另一个进程抢到了同名 profile"。
    await writeFile(
      path.join(dir, LOCK_FILE),
      `${JSON.stringify({ pid: child.pid, host: os.hostname(), startedAt: new Date().toISOString(), name })}\n`,
    );

    await crash(session);
    await assert.rejects(
      () => session.state(),
      (error) => {
        assert.equal(error.code, 'SESSION_LOST');
        assert.equal(error.extra?.recovered, false);
        assert.equal(error.extra?.recoveryError?.code, 'PROFILE_BUSY');
        return true;
      },
    );
    assert.equal(session.recoveryDisabled, true);

    // 占用者退出后，显式 recover() 能接管并成功。
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    const recovered = await session.recover();
    assert.equal(recovered.recovered, true);
    const state = await session.state();
    assert.match(state.url, /\/a$/);
  } finally {
    try {
      child.kill();
    } catch {
      // 已退出
    }
    await closeQuietly(session);
    for (let i = 0; i < 10; i += 1) {
      try {
        await rm(dir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(200);
      }
    }
  }
});

test('script.add：恢复后重放一次且不重复', async () => {
  const session = await open();
  try {
    await session.addInitScript('window.__recover_marker = "kept";');
    await session.navigate(`${base}/a`);
    await crash(session);

    const state = await session.state();
    assert.equal(state.alive, true);
    assert.equal(state.scripts.length, 1, '脚本不能因为恢复而重复登记');
    assert.equal(await session.eval('window.__recover_marker'), 'kept');
  } finally {
    await closeQuietly(session);
  }
});

test('事件流：session.lost 与 session.recovered 都在', async () => {
  const session = await open();
  try {
    await session.subscribe(['session']);
    await session.navigate(`${base}/a`);
    await crash(session);
    await session.state();

    const { events } = session.events({ topics: ['session'] });
    const phases = events.map((event) => event.phase);
    assert.ok(phases.includes('lost'), `缺少 lost: ${JSON.stringify(phases)}`);
    const recovered = events.find((event) => event.phase === 'recovered');
    assert.ok(recovered);
    assert.equal(recovered.attempts, 1);
    assert.equal(recovered.resumeUrl, `${base}/a`);
  } finally {
    await closeQuietly(session);
  }
});

test('RPC：open 报 recoverable，auto 关掉时 session.recover 显式可用', async () => {
  const client = await new IpsenavClient().start();
  try {
    const opened = await client.open({ headless: true, chromePath, url: `${base}/a`, recover: false });
    assert.equal(opened.recoverable, false);

    await client.eventsSubscribe(opened.sessionId, ['session']);
    await killChromeProcesses(opened.profile.dir);
    await sleep(400);

    await assert.rejects(
      () => client.state(opened.sessionId),
      (error) => error.code === 'SESSION_LOST',
    );

    const recovered = await client.recover(opened.sessionId);
    assert.equal(recovered.recovered, true);
    assert.match(recovered.resumeUrl, /\/a$/);

    const state = await client.state(opened.sessionId);
    assert.equal(state.alive, true);
    assert.equal(state.recovered.count, 1);

    const list = await client.call('session.list');
    const entry = list.sessions.find((item) => item.sessionId === opened.sessionId);
    assert.equal(entry.alive, true);
    assert.equal(entry.recoveries, 1);
  } finally {
    await client.stop();
  }
});

test('恢复失败后不风暴：连续调用立即报错，不再起浏览器', async () => {
  const name = `recover-${Date.now().toString(36)}`;
  const child = spawnAliveProcess();
  const session = await open({ profile: name });
  const dir = resolveProfileDir(name);
  try {
    await session.navigate(`${base}/a`);
    await writeFile(
      path.join(dir, LOCK_FILE),
      `${JSON.stringify({ pid: child.pid, host: os.hostname(), startedAt: new Date().toISOString(), name })}\n`,
    );
    await crash(session);
    await assert.rejects(() => session.state(), (error) => error.code === 'SESSION_LOST');

    for (let i = 0; i < 3; i += 1) {
      const startedAt = Date.now();
      await assert.rejects(() => session.state(), (error) => error.code === 'SESSION_LOST');
      assert.ok(Date.now() - startedAt < 300, '失败后应立即返回，不再尝试重启');
    }
  } finally {
    try {
      child.kill();
    } catch {
      // 已退出
    }
    await closeQuietly(session);
    for (let i = 0; i < 10; i += 1) {
      try {
        await rm(dir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(200);
      }
    }
  }
});
