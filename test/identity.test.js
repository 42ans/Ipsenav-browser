/**
 * 身份层：名字的单一来源。
 *
 * 0.17.0 起旧名（`BROWSIM_*` 环境变量、`.browsim` 状态目录、旧类名）已移除，
 * 这里只测新名的行为，不再测兼容通道。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { ENV_PREFIX, NAME, env, envLabel } from '../src/identity.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('名字常量：ipsenav 与环境变量前缀', () => {
  assert.equal(NAME, 'ipsenav');
  assert.equal(ENV_PREFIX, 'IPSENAV');
});

test('env()：读前缀变量，空字符串按"没设置"处理', () => {
  assert.equal(env('LAUNCH_MODE', { IPSENAV_LAUNCH_MODE: 'isolated' }), 'isolated');
  assert.equal(env('HOME', { IPSENAV_HOME: '' }), undefined);
  assert.equal(env('NOT_SET_ANYWHERE', {}), undefined);
});

test('envLabel()：只展示新名', () => {
  assert.equal(envLabel('LAUNCH_MODE'), 'IPSENAV_LAUNCH_MODE');
});

test('主目录：IPSENAV_HOME 指向主目录，状态放在其 .ipsenav 下', async () => {
  const dir = path.join(os.tmpdir(), `ipsenav-identity-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', "import { STATE_DIR, HOME_DIR, CONFIG_FILE } from './src/paths.js'; console.log(JSON.stringify({ STATE_DIR, HOME_DIR, CONFIG_FILE }));"],
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, IPSENAV_HOME: dir } },
    );
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.HOME_DIR, path.resolve(dir));
    assert.equal(output.STATE_DIR, path.join(path.resolve(dir), '.ipsenav'));
    assert.equal(output.CONFIG_FILE, path.join(path.resolve(dir), '.ipsenav', 'config.json'));
    const config = JSON.parse(await readFile(output.CONFIG_FILE, 'utf8'));
    assert.equal(config.profileHome, path.join(path.resolve(dir), '.ipsenav', 'profiles'));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
