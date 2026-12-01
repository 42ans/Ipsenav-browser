/** 开发者脚本：预注入、隔离世界、移除。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../src/session.js';

const PAGE = 'data:text/html,<html><body><script>window.__observed = window.__init ?? null;</script></body></html>';

let session;

test.before(async () => {
  session = await Session.open({ mode: 'headless' });
});

test.after(async () => {
  await session?.close();
});

test('script.add：新文档先执行，页面脚本能读到', async () => {
  const added = await session.addInitScript('window.__init = "yes";');
  try {
    assert.match(added.identifier, /\S+/);
    await session.navigate(PAGE);
    assert.equal(await session.eval('window.__observed'), 'yes');
    assert.equal(session.listInitScripts().length, 1);
    assert.equal(session.listInitScripts()[0].worldName, 'main');
  } finally {
    await session.removeInitScript(added.identifier);
  }
});

test('script.remove：移除后新文档不再执行', async () => {
  for (const script of session.listInitScripts()) await session.removeInitScript(script.identifier);
  await session.navigate(PAGE);
  const added = await session.addInitScript('window.__init = "again";');
  await session.navigate(PAGE);
  assert.equal(await session.eval('window.__observed'), 'again');
  await session.removeInitScript(added.identifier);
  await session.navigate(PAGE);
  assert.equal(await session.eval('window.__observed'), null);
  assert.equal(session.listInitScripts().length, 0);
});

test('隔离世界：页面主世界看不到', async () => {
  assert.equal(await session.eval('window.__iso = 42', { world: 'isolated' }), 42);
  assert.equal(await session.eval('window.__iso ?? null', { world: 'isolated' }), 42);
  assert.equal(await session.eval('window.__iso ?? null'), null);
});

test('script.add 的 worldName 生效（隔离世界预注入）', async () => {
  const added = await session.addInitScript('window.__initIso = "iso";', { worldName: 'ipsenav' });
  try {
    await session.navigate(PAGE);
    assert.equal(await session.eval('window.__initIso ?? null'), null);
    assert.equal(await session.eval('window.__initIso ?? null', { world: 'isolated' }), 'iso');
  } finally {
    await session.removeInitScript(added.identifier);
  }
});

test('script.add 参数校验：空源码/过大源码报 INVALID_ARGUMENT', async () => {
  await assert.rejects(() => session.addInitScript(''), (error) => error.code === 'INVALID_ARGUMENT');
  await assert.rejects(() => session.addInitScript('x'.repeat(256 * 1024 + 1)), (error) => error.code === 'INVALID_ARGUMENT');
});
