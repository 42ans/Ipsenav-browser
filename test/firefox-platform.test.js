/** Firefox 的平台边界：非 Linux x64 不启动驱动、不安装运行时。 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { launchFirefox } from '../src/firefox/driver.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'src', 'cli.js');
const supported = process.platform === 'linux' && process.arch === 'x64';
const nonLinux = { skip: supported ? '仅在非 Linux x64 上验证拒绝路径' : false };

test('launchFirefox 在非 Linux x64 上创建 profile 或启动驱动前即拒绝', nonLinux, async () => {
  await assert.rejects(
    () => launchFirefox({
      firefoxPath: path.join(os.tmpdir(), 'ipsenav-missing-firefox'),
      driverPath: path.join(os.tmpdir(), 'ipsenav-missing-geckodriver'),
    }),
    (error) => error.code === 'CONTAINER_ERROR'
      && /仅支持 Linux x64/.test(error.message)
      && /Windows/.test(error.message),
  );
});

test('CLI up --firefox 在非 Linux x64 上以非零状态拒绝且不创建运行时缓存', nonLinux, () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ipsenav-firefox-blocked-'));
  try {
    const result = spawnSync(process.execPath, [CLI, 'up', '--firefox'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, IPSENAV_HOME: home },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /仅支持 Linux x64/);
    assert.equal(result.stdout, '');
    assert.equal(existsSync(path.join(home, '.ipsenav', 'cache')), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
