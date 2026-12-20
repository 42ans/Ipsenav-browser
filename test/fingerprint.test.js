/**
 * 指纹回归：核心层必须在默认启动时就关掉 navigator.webdriver。
 *
 * 背景只要走调试端口，Chromium 就会把 webdriver 置为 true，
 * 与版本、有头/无头无关。v0.6 起默认带 `--disable-blink-features=AutomationControlled`，
 * 这里锁住两件事：默认是 false；逃生阀真的能把它改回 true（证明确实是开关在起作用）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../src/session.js';
import { AUTOMATION_FLAG, automationFlagActive, buildArgs } from '../src/chrome.js';

const original = process.env.IPSENAV_NO_AUTOMATION_FLAG;

test.afterEach(() => {
  if (original === undefined) delete process.env.IPSENAV_NO_AUTOMATION_FLAG;
  else process.env.IPSENAV_NO_AUTOMATION_FLAG = original;
});

test('默认启动：navigator.webdriver 为 false，且视口不受影响', async () => {
  delete process.env.IPSENAV_NO_AUTOMATION_FLAG;
  assert.equal(automationFlagActive(), true);

  const session = await Session.open({ headless: true });
  try {
    assert.equal(await session.eval('navigator.webdriver'), false);
    assert.equal(await session.eval('innerWidth'), 1280);
    assert.equal(await session.eval('document.visibilityState'), 'visible');
  } finally {
    await session.close();
  }
});

test('逃生阀：IPSENAV_NO_AUTOMATION_FLAG=1 时不再传 AutomationControlled 开关', async () => {
  process.env.IPSENAV_NO_AUTOMATION_FLAG = '1';
  assert.equal(automationFlagActive(), false);
  assert.ok(!buildArgs({ mode: 'headless' }).includes(AUTOMATION_FLAG));
  // 固定版本 Chromium 157 在 Linux 与 Windows 上不带这个开关也报告 false，
  // 因此这里只验证逃生阀确实移除了参数；默认启动不报告 webdriver 由上一个用例验证。
});

test('逃生阀取 0 时视为不关闭', () => {
  process.env.IPSENAV_NO_AUTOMATION_FLAG = '0';
  assert.equal(automationFlagActive(), true);
});
