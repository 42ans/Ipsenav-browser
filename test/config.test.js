/**
 * 主目录、config.json 与 profile 存储位置。
 *
 * 大多数用例直接测纯函数或子进程，不启动浏览器；显式清理临时目录。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ensureConfig, updateConfig, defaultProfileHome } from '../src/config.js';
import { ensureReadWrite, probeReadWrite, resolveStorage } from '../src/paths.js';
import { STATE_DIR_NAME } from '../src/identity.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'src', 'cli.js');

function tempDir(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function inspectPaths({ cwd, env = {} }) {
  const merged = { ...process.env };
  delete merged.IPSENAV_HOME;
  delete merged.IPSENAV_PROFILE_HOME;
  Object.assign(merged, env);
  const pathsUrl = pathToFileURL(path.join(ROOT, 'src', 'paths.js')).href;
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e',
      `const p = await import(${JSON.stringify(pathsUrl)}); console.log(JSON.stringify({ HOME_DIR: p.HOME_DIR, STATE_DIR: p.STATE_DIR, STATE_DIR_SOURCE: p.STATE_DIR_SOURCE, CONFIG_FILE: p.CONFIG_FILE, PROFILE_HOME: p.PROFILE_HOME, PROFILES_DIR: p.PROFILES_DIR, TEMP_PROFILES_DIR: p.TEMP_PROFILES_DIR, PROFILE_HOME_SOURCE: p.PROFILE_HOME_SOURCE }));`],
    { cwd, encoding: 'utf8', env: merged },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
}

test('resolveStorage：主目录可读写时使用 <主目录>/.ipsenav', () => {
  const calls = [];
  const selected = resolveStorage({
    explicitHome: '/workspace/project',
    cwd: '/elsewhere',
    packageRoot: '/package',
    tempRoot: '/temp',
    probe: (dir) => { calls.push(dir); return true; },
  });
  assert.deepEqual(selected, {
    home: path.resolve('/workspace/project'),
    stateDir: path.join(path.resolve('/workspace/project'), STATE_DIR_NAME),
    source: 'env',
  });
  assert.equal(calls.length, 1);
});

test('resolveStorage：为空时继承 cwd，并标记来源为 cwd', () => {
  const selected = resolveStorage({
    cwd: '/inherited/cwd',
    packageRoot: '/package',
    tempRoot: '/temp',
    probe: () => true,
  });
  assert.equal(selected.home, path.resolve('/inherited/cwd'));
  assert.equal(selected.stateDir, path.join(path.resolve('/inherited/cwd'), STATE_DIR_NAME));
  assert.equal(selected.source, 'cwd');
});

test('resolveStorage：主目录不可读写时退化到包根 .ipsenav', () => {
  const pkg = path.resolve('/package');
  const selected = resolveStorage({
    explicitHome: '/blocked/home',
    cwd: '/elsewhere',
    packageRoot: pkg,
    tempRoot: '/temp',
    probe: (dir) => dir === path.join(pkg, STATE_DIR_NAME),
  });
  assert.deepEqual(selected, { home: pkg, stateDir: path.join(pkg, STATE_DIR_NAME), source: 'package' });
});

test('resolveStorage：主目录与包根都不可读写时退化到临时目录 .ipsenav', () => {
  const tmp = path.resolve('/temp-root');
  const selected = resolveStorage({
    explicitHome: '/blocked/home',
    cwd: '/elsewhere',
    packageRoot: '/blocked-package',
    tempRoot: tmp,
    probe: (dir) => dir === path.join(tmp, STATE_DIR_NAME),
  });
  assert.deepEqual(selected, { home: tmp, stateDir: path.join(tmp, STATE_DIR_NAME), source: 'temp' });
});

test('resolveStorage：三处都不可读写时明确报错，不静默降级', () => {
  assert.throws(
    () => resolveStorage({
      explicitHome: '/blocked/home',
      packageRoot: '/blocked-package',
      tempRoot: '/blocked-temp',
      probe: () => false,
    }),
    (error) => error.code === 'CONTAINER_ERROR' && /状态目录/.test(error.message),
  );
});

test('可读写探测与建目录：真实写入探针，文件占位不算目录', async () => {
  const root = await tempDir('ipsenav-config-probe-');
  try {
    const nested = path.join(root, 'a', 'b');
    assert.equal(ensureReadWrite(nested), true);
    assert.equal(probeReadWrite(nested), true);
    assert.equal(existsSync(path.join(nested, '.write-probe')), false);
    const blocked = path.join(root, 'not-a-dir');
    await writeFile(blocked, 'x', 'utf8');
    assert.equal(ensureReadWrite(blocked), false);
    assert.equal(probeReadWrite(path.join(blocked, 'child')), false);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('config.json：首次使用即创建默认 profileHome', async () => {
  const home = await tempDir('ipsenav-config-home-');
  try {
    const stateDir = path.join(home, STATE_DIR_NAME);
    await mkdir(stateDir, { recursive: true });
    const file = path.join(stateDir, 'config.json');
    const first = ensureConfig({ stateDir, homeDir: home });
    assert.equal(first.file, file);
    assert.equal(first.created, true);
    assert.equal(first.value.profileHome, defaultProfileHome(home));
    assert.equal(first.value.profileHome, path.join(home, '.ipsenav', 'profiles'));
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved, { profileHome: first.value.profileHome });

    const again = ensureConfig({ stateDir, homeDir: home });
    assert.equal(again.created, false);
    assert.deepEqual(again.value, saved);
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('config.json：旧文件补默认 profileHome，保留运行时字段并合并新字段', async () => {
  const home = await tempDir('ipsenav-config-merge-');
  try {
    const stateDir = path.join(home, STATE_DIR_NAME);
    await mkdir(stateDir, { recursive: true });
    const file = path.join(stateDir, 'config.json');
    await writeFile(file, JSON.stringify({ mode: 'system', chromePath: '/chrome', protocolVersion: 1 }), 'utf8');
    const ensured = ensureConfig({ stateDir, homeDir: home });
    assert.equal(ensured.value.profileHome, defaultProfileHome(home));
    assert.equal(ensured.value.mode, 'system');
    assert.equal(ensured.value.chromePath, '/chrome');

    const merged = updateConfig({ stateDir, homeDir: home }, { mode: 'pinned', version: '1.2.3' });
    assert.equal(merged.profileHome, defaultProfileHome(home));
    assert.equal(merged.mode, 'pinned');
    assert.equal(merged.version, '1.2.3');
    assert.equal(merged.chromePath, '/chrome', 'updateConfig 不应丢掉旧字段');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved, merged);
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('config.json：损坏或 profileHome 类型错误时给出 CONFIG_INVALID', async () => {
  const home = await tempDir('ipsenav-config-bad-');
  try {
    const stateDir = path.join(home, STATE_DIR_NAME);
    await mkdir(stateDir, { recursive: true });
    const file = path.join(stateDir, 'config.json');
    await writeFile(file, '{ broken', 'utf8');
    assert.throws(
      () => ensureConfig({ stateDir, homeDir: home }),
      (error) => error.code === 'CONFIG_INVALID' && error.message.includes(file),
    );
    await writeFile(file, JSON.stringify({ profileHome: 42 }), 'utf8');
    assert.throws(() => ensureConfig({ stateDir, homeDir: home }), (error) => error.code === 'CONFIG_INVALID');
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('CLI 继承 cwd 作为主目录，并在该目录创建 config.json 与默认 profiles 位置', async () => {
  const cwd = await tempDir('ipsenav-config-cwd-');
  try {
    const state = inspectPaths({ cwd });
    assert.equal(state.HOME_DIR, cwd);
    assert.equal(state.STATE_DIR, path.join(cwd, '.ipsenav'));
    assert.equal(state.STATE_DIR_SOURCE, 'cwd');
    assert.equal(state.CONFIG_FILE, path.join(cwd, '.ipsenav', 'config.json'));
    assert.equal(state.PROFILE_HOME, path.join(cwd, '.ipsenav', 'profiles'));
    assert.equal(state.PROFILES_DIR, state.PROFILE_HOME);
    assert.equal(state.TEMP_PROFILES_DIR, path.join(state.PROFILE_HOME, 'temp'));
    assert.equal(state.PROFILE_HOME_SOURCE, 'config');
    const config = JSON.parse(await readFile(state.CONFIG_FILE, 'utf8'));
    assert.equal(config.profileHome, path.join(cwd, '.ipsenav', 'profiles'));
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
});

test('profile 位置：config.json 可控制，相对路径按主目录解析', async () => {
  const home = await tempDir('ipsenav-config-profile-file-');
  try {
    await mkdir(path.join(home, '.ipsenav'), { recursive: true });
    await writeFile(
      path.join(home, '.ipsenav', 'config.json'),
      JSON.stringify({ profileHome: 'state/profiles', mode: 'system', chromePath: '/chrome' }),
      'utf8',
    );
    const state = inspectPaths({ cwd: home, env: { IPSENAV_HOME: home } });
    assert.equal(state.STATE_DIR_SOURCE, 'env');
    assert.equal(state.PROFILE_HOME, path.join(home, 'state', 'profiles'));
    assert.equal(state.PROFILE_HOME_SOURCE, 'config');
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('profile 位置：IPSENAV_PROFILE_HOME 优先于 config.json', async () => {
  const home = await tempDir('ipsenav-config-profile-env-');
  try {
    await mkdir(path.join(home, '.ipsenav'), { recursive: true });
    await writeFile(
      path.join(home, '.ipsenav', 'config.json'),
      JSON.stringify({ profileHome: path.join(home, 'from-config') }),
      'utf8',
    );
    const override = path.join(home, 'from-env');
    const state = inspectPaths({ cwd: home, env: { IPSENAV_HOME: home, IPSENAV_PROFILE_HOME: override } });
    assert.equal(state.PROFILE_HOME, override);
    assert.equal(state.PROFILES_DIR, override);
    assert.equal(state.PROFILE_HOME_SOURCE, 'env');
    assert.equal(state.TEMP_PROFILES_DIR, path.join(override, 'temp'));
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('CLI --help 说明主目录、退化顺序与 profile 配置', () => {
  const result = spawnSync(process.execPath, [CLI, '--help'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /IPSENAV_HOME\s+当前主目录/);
  assert.match(result.stdout, /命令行继承当前工作目录/);
  assert.match(result.stdout, /退化到包根 .ipsenav/);
  assert.match(result.stdout, /IPSENAV_PROFILE_HOME\s+profile 存储根/);
  assert.match(result.stdout, /优先于 config\.json 的 profileHome/);
});
