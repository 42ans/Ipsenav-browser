/**
 * 持久 profile：目录、锁、跨会话 cookie、清理边界。
 *
 * 用一个临时 IPSENAV_HOME 跑，避免污染仓库状态；浏览器仍用仓库里 pinned 的 Chromium
 * （IPSENAV_HOME 换掉后它自己找不到运行时，所以显式传 chromePath）。
 */

import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { STATE_DIR_NAME } = await import('../src/identity.js');

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-profile-home-'));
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
const { PROFILES_DIR, TEMP_PROFILES_DIR } = await import('../src/paths.js');
const {
  LOCK_FILE,
  acquireProfileLock,
  listProfiles,
  normalizeProfileName,
  readProfileLock,
  releaseProfileLock,
  removeProfile,
  resolveProfileDir,
} = await import('../src/profile.js');
const { sweepStaleProfiles } = await import('../src/chrome.js');

const CLI = path.join(ROOT, 'src/cli.js');
let server;
let base;

test.before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/set') {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        // 必须是持久 cookie（带 Max-Age）；不带过期时间的会话 cookie 会在浏览器关闭时被丢弃。
        'Set-Cookie': 'ipsenav_profile=1; Path=/; Max-Age=86400',
      });
      response.end('<!doctype html><title>set</title>cookie set');
      return;
    }
    if (request.url === '/check') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(`<!doctype html><title>check</title><body>${request.headers.cookie ?? ''}</body>`);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>home</title>home');
  });
  base = `http://127.0.0.1:${await listenSafe(server)}`;
});

test.after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  // Windows 上浏览器退出后句柄可能还占用一两秒，给删除留重试窗口。
  for (let i = 0; i < 10; i += 1) {
    try {
      await rm(HOME, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
});

/** 跑一次 CLI，返回 {code, stdout, stderr}；IPSENAV_HOME 固定到临时目录。 */
function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, IPSENAV_HOME: HOME },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
    child.once('error', (error) => resolve({ code: -1, stdout, stderr: String(error) }));
  });
}

test('profile 名字：归一化、非法与保留名', () => {
  assert.equal(normalizeProfileName('Work'), 'work');
  assert.equal(normalizeProfileName('a.b-c_1'), 'a.b-c_1');
  const invalid = ['', '  ', 'a'.repeat(33), '工作', '-lead', 'a b', '../x', 'a/b', 'a:b'];
  for (const name of invalid) {
    assert.throws(() => normalizeProfileName(name), (error) => error.code === 'INVALID_ARGUMENT', `应拒绝: ${name}`);
  }
  for (const name of ['temp', 'run-abc', 'run-']) {
    assert.throws(() => normalizeProfileName(name), (error) => error.code === 'INVALID_ARGUMENT', `保留名: ${name}`);
  }
});

test('profile 目录：落在 PROFILES_DIR 下，按名字区分', () => {
  assert.equal(resolveProfileDir('Work'), path.join(PROFILES_DIR, 'work'));
  assert.equal(resolveProfileDir('work'), resolveProfileDir('work'));
  assert.notEqual(resolveProfileDir('work'), resolveProfileDir('personal'));
});

test('profile 锁：同名第二次被拒绝，释放后可再用', async () => {
  const dir = resolveProfileDir('lock-test');
  const lock = await acquireProfileLock(dir, { name: 'lock-test' });
  const lockFile = path.join(dir, LOCK_FILE);
  assert.ok(existsSync(lockFile), '应写入锁文件');

  const listed = await listProfiles();
  const entry = listed.find((item) => item.name === 'lock-test');
  assert.ok(entry, 'listProfiles 应列出 lock-test');
  assert.equal(entry.locked, true);

  await assert.rejects(
    () => acquireProfileLock(dir, { name: 'lock-test' }),
    (error) => {
      assert.equal(error.code, 'PROFILE_BUSY');
      assert.match(error.message, new RegExp(`pid ${process.pid}`));
      return true;
    },
  );

  await lock.release();
  assert.equal(existsSync(lockFile), false, '释放后锁文件应消失');
  const again = await acquireProfileLock(dir, { name: 'lock-test' });
  await again.release();
});

test('profile 锁：死进程/损坏的锁被自动接管', async () => {
  const dir = resolveProfileDir('stale-test');
  await mkdir(dir, { recursive: true });
  const lockFile = path.join(dir, LOCK_FILE);

  await writeFile(lockFile, `${JSON.stringify({ pid: 999999, host: os.hostname(), startedAt: '2026-01-01T00:00:00.000Z' })}\n`);
  const dead = await acquireProfileLock(dir, { name: 'stale-test' });
  assert.equal(dead.pid, process.pid);
  await dead.release();

  await writeFile(lockFile, 'not-json\n');
  const corrupt = await acquireProfileLock(dir, { name: 'stale-test' });
  await corrupt.release();
});

test('profile 持久化：cookie 跨会话保留；默认一次性不保留', async () => {
  const name = 'cookie-test';
  const first = await Session.open({ headless: true, chromePath, profile: name });
  assert.equal(first.chrome.profile.persistent, true);
  await first.navigate(`${base}/set`);
  await first.close();

  const second = await Session.open({ headless: true, chromePath, profile: name });
  await second.navigate(`${base}/check`);
  const kept = await second.eval('document.cookie');
  await second.close();
  assert.match(String(kept), /ipsenav_profile=1/, `持久 profile 应保留 cookie，实际: ${kept}`);

  const tempFirst = await Session.open({ headless: true, chromePath });
  assert.equal(tempFirst.chrome.profile.persistent, false);
  assert.ok(tempFirst.chrome.profileDir.startsWith(TEMP_PROFILES_DIR), '临时目录应在 profiles/temp 下');
  await tempFirst.navigate(`${base}/set`);
  await tempFirst.close();

  const tempSecond = await Session.open({ headless: true, chromePath });
  await tempSecond.navigate(`${base}/check`);
  const dropped = await tempSecond.eval('document.cookie');
  await tempSecond.close();
  assert.doesNotMatch(String(dropped), /ipsenav_profile=1/, `一次性会话不应保留 cookie，实际: ${dropped}`);

  await removeProfile(name);
  assert.equal(existsSync(resolveProfileDir(name)), false);
});

test('临时 profile：关闭后目录消失，不留在 profiles/temp 里', async () => {
  const session = await Session.open({ headless: true, chromePath });
  const dir = session.chrome.profileDir;
  assert.ok(existsSync(dir), '会话打开时目录存在');
  await session.close();
  assert.equal(existsSync(dir), false, '关闭后临时目录应删除');
});

test('sweep：只清 run-*，命名 profile 不动', async () => {
  const old = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const staleTemp = path.join(TEMP_PROFILES_DIR, 'run-stale');
  const legacyTemp = path.join(PROFILES_DIR, 'run-legacy');
  const named = path.join(PROFILES_DIR, 'keep-me');
  for (const dir of [staleTemp, legacyTemp, named]) {
    await mkdir(dir, { recursive: true });
    await utimes(dir, old, old);
  }

  await sweepStaleProfiles(60 * 1000);

  assert.equal(existsSync(staleTemp), false, '陈旧的临时目录应清掉');
  assert.equal(existsSync(legacyTemp), false, '旧版遗留的 run-* 应清掉');
  assert.equal(existsSync(named), true, '命名 profile 不能被当残留删掉');

  await rm(named, { recursive: true, force: true });
});

test('cleanup：不动持久 profile 数据，只清临时目录与死锁', async () => {
  const keep = path.join(PROFILES_DIR, 'keep-clean');
  const temp = path.join(TEMP_PROFILES_DIR, 'run-clean-me');
  await mkdir(keep, { recursive: true });
  await writeFile(path.join(keep, 'marker.txt'), 'login state');
  await writeFile(
    path.join(keep, LOCK_FILE),
    `${JSON.stringify({ pid: 999999, host: os.hostname(), startedAt: '2026-01-01T00:00:00.000Z' })}\n`,
  );
  await mkdir(temp, { recursive: true });

  const result = await runCli(['cleanup']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(existsSync(keep), true, 'cleanup 不能删持久 profile');
  assert.equal(existsSync(path.join(keep, 'marker.txt')), true, 'cleanup 不能删 profile 数据');
  assert.equal(existsSync(path.join(keep, LOCK_FILE)), false, 'cleanup 应清掉死进程留下的锁');
  assert.equal(existsSync(temp), false, 'cleanup 应清掉临时目录');
  assert.match(result.stdout, /持久 profile 未动/);

  await rm(keep, { recursive: true, force: true });
});

test('CLI profile list / rm', async () => {
  await mkdir(path.join(PROFILES_DIR, 'cli-test'), { recursive: true });

  const listed = await runCli(['profile', 'list', '--json']);
  assert.equal(listed.code, 0, listed.stderr);
  const parsed = JSON.parse(listed.stdout);
  assert.ok(parsed.profiles.some((item) => item.name === 'cli-test'), `应列出 cli-test: ${listed.stdout}`);

  const removed = await runCli(['profile', 'rm', 'cli-test']);
  assert.equal(removed.code, 0, removed.stderr);
  assert.equal(existsSync(path.join(PROFILES_DIR, 'cli-test')), false);

  const missing = await runCli(['profile', 'rm', 'cli-test']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /不存在/);
});

test('serve：session.open 支持 profile，profile.list / profile.remove 可用', async () => {
  const { IpsenavClient } = await import('../src/sdk.js');
  const client = await new IpsenavClient().start();
  try {
    const opened = await client.open({ headless: true, chromePath, profile: 'rpc-test' });
    assert.equal(opened.profile?.persistent, true);
    assert.equal(opened.profile?.name, 'rpc-test');
    await client.close(opened.sessionId);
    assert.ok(existsSync(resolveProfileDir('rpc-test')), 'serve 关闭会话后持久目录仍在');

    const listed = await client.profileList();
    assert.ok(listed.profiles.some((item) => item.name === 'rpc-test'), 'profile.list 应包含 rpc-test');

    const removed = await client.profileRemove('rpc-test');
    assert.equal(removed.name, 'rpc-test');
    assert.equal(existsSync(resolveProfileDir('rpc-test')), false);
  } finally {
    await client.stop();
  }
});
