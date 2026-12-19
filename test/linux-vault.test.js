import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  getSecret,
  listSecrets,
  removeSecret,
  setSecret,
  vaultInfo,
} from '../src/vault.js';

const linuxOnly = { skip: process.platform !== 'linux' };
const fixture = fileURLToPath(new URL('../test-support/fake-secret-tool.js', import.meta.url));

test.after(async () => {
  delete process.env.IPSENAV_SECRET_TOOL;
  delete process.env.FAKE_SECRET_DIR;
  delete process.env.IPSENAV_VAULT_FILE;
});

test('Linux 凭据库通过 Secret Service 保存，vault.json 只有定位信息', linuxOnly, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-secret-test-'));
  const tool = path.join(dir, 'secret-tool');
  const vaultPath = path.join(dir, 'vault.json');
  process.env.FAKE_SECRET_DIR = path.join(dir, 'keyring');
  process.env.IPSENAV_VAULT_FILE = vaultPath;
  try {
    await copyFile(fixture, tool);
    await chmod(tool, 0o755);
    process.env.IPSENAV_SECRET_TOOL = tool;
    const secret = 'p@ssw0rd-测试';
    await setSecret('demo', secret);
    assert.equal(await getSecret('demo'), secret, '含中文的密码应无损往返');
    const raw = await readFile(vaultPath, 'utf8');
    assert.ok(!raw.includes(secret));
    assert.ok(!raw.includes(Buffer.from(secret).toString('base64')));
    assert.match(raw, /"alg": "secret-service"/);
    assert.ok(!JSON.parse(raw).entries.demo.cipher);
    assert.equal((await vaultInfo()).entries, 1);
    assert.deepEqual(await listSecrets().then((items) => items.map((item) => item.name)), ['demo']);
    assert.deepEqual(await removeSecret('demo'), { name: 'demo', removed: true });
    await assert.rejects(() => getSecret('demo'), (error) => error.code === 'SECRET_MISSING');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Linux 凭据库：没有 secret-tool 时明确拒绝，不落明文', linuxOnly, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-secret-none-'));
  const vaultPath = path.join(dir, 'vault.json');
  process.env.IPSENAV_VAULT_FILE = vaultPath;
  process.env.IPSENAV_SECRET_TOOL = path.join(dir, 'missing-secret-tool');
  try {
    await assert.rejects(() => setSecret('demo', 'plain'), (error) => error.code === 'UNSUPPORTED');
    await assert.rejects(() => readFile(vaultPath), { code: 'ENOENT' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Linux 凭据库不尝试解开 Windows DPAPI 条目', linuxOnly, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-secret-foreign-'));
  const vaultPath = path.join(dir, 'vault.json');
  process.env.IPSENAV_VAULT_FILE = vaultPath;
  try {
    await writeFile(vaultPath, JSON.stringify({
      version: 1,
      entries: { demo: { v: 1, alg: 'dpapi-currentuser', cipher: 'AAAA', updatedAt: new Date().toISOString() } },
    }));
    process.env.IPSENAV_SECRET_TOOL = path.join(dir, 'not-needed');
    await assert.rejects(() => getSecret('demo'), (error) => error.code === 'UNSUPPORTED');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
