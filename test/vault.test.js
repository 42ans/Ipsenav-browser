import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { readFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';
import {
  getSecret,
  listSecrets,
  normalizeSecretName,
  removeSecret,
  setSecret,
} from '../src/vault.js';

const url = (name) => pathToFileURL(path.join(FIXTURES_DIR, name)).href;
const vaultPath = path.join(os.tmpdir(), `ipsenav-vault-test-${process.pid}.json`);
process.env.IPSENAV_VAULT_FILE = vaultPath;

let session;

test.before(async () => {
  await rm(vaultPath, { force: true });
});

test.after(async () => {
  await session?.close();
  await rm(vaultPath, { force: true });
});

test('vault：名字校验', () => {
  assert.equal(normalizeSecretName('Demo.1'), 'demo.1');
  assert.throws(() => normalizeSecretName('Bad Name'), /不合法/);
  assert.throws(() => normalizeSecretName(''), /不合法/);
});

test('vault：写入后能读回，文件里没有明文', { skip: process.platform !== 'win32' }, async () => {
  const secret = 'p@ssw0rd-测试';
  await setSecret('demo', secret);

  assert.equal(await getSecret('demo'), secret);
  const list = await listSecrets();
  assert.deepEqual(list.map((entry) => entry.name), ['demo']);
  assert.equal(list[0].value, undefined);

  const raw = await readFile(vaultPath, 'utf8');
  assert.ok(!raw.includes(secret), '凭据文件不应出现明文');
  assert.match(raw, /"alg": "dpapi-currentuser"/);
});

test('vault：缺失时报 SECRET_MISSING，删除后清单为空', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(() => getSecret('nope'), (error) => error.code === 'SECRET_MISSING');

  assert.deepEqual(await removeSecret('demo'), { name: 'demo', removed: true });
  assert.deepEqual(await listSecrets(), []);
  assert.deepEqual(await removeSecret('demo'), { name: 'demo', removed: false });
});

test('fill(secret)：从凭据库取密码输入，返回结果不含明文', { skip: process.platform !== 'win32' }, async () => {
  const secret = 'S3cret-from-vault';
  await setSecret('login-password', secret);

  session = await Session.open({ headless: true });
  await session.navigate(url('form.html'));

  const result = await session.act(
    [{ op: 'fill', selector: '#password', secret: 'login-password' }],
    { seed: 7 },
  );
  const value = await session.eval('document.getElementById("password").value');
  assert.equal(value, secret);
  assert.ok(!JSON.stringify(result).includes(secret), 'act 结果不应带出凭据明文');
});
