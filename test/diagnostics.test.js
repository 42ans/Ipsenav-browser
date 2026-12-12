/**
 * v0.23：诊断面（devtools / assert / 移动端视口 / 文案候选）。
 * 全部 headless：本文件只验证数据面，不碰桌面与可见窗口。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';

const url = (name) => pathToFileURL(path.join(FIXTURES_DIR, name)).href;

let session;

test.before(async () => {
  session = await Session.open({ mode: 'headless' });
});

test.after(async () => {
  await session?.close();
});

test('文案定位：同一文案的多个控件给候选，matches 不再数祖先容器', async () => {
  await session.navigate(url('diagnostics.html'));

  const single = await session.act([{ op: 'locate', text: '预览' }]);
  assert.equal(single.ok, true, JSON.stringify(single.error));
  assert.equal(single.steps[0].matches, 1, '只有一个「预览」按钮时不应报多匹配');
  assert.equal(single.steps[0].candidates, undefined);

  const many = await session.act([{ op: 'locate', text: '引用' }]);
  assert.equal(many.ok, true, JSON.stringify(many.error));
  assert.equal(many.steps[0].matches, 3, '三个「引用」按钮 = 三个不同目标');
  assert.equal(many.steps[0].candidates.length, 3);
  assert.ok(many.steps[0].candidates.every((item) => item.path && item.tag === 'button'));

  // 候选里的 path 是可直接用的选择器：用它点工具条里的「引用」，状态栏应变成它的 id。
  const target = many.steps[0].candidates.find((item) => item.path.includes('toolbar-quote'));
  assert.ok(target, `候选里应有 toolbar-quote：${JSON.stringify(many.steps[0].candidates)}`);
  const clicked = await session.act([{ op: 'click', selector: target.path, duration: 40 }]);
  assert.equal(clicked.ok, true, JSON.stringify(clicked.error));
  assert.equal(await session.eval('document.getElementById("status").textContent'), '点了 toolbar-quote');
});

test('assert：条件成立通过，不成立抛 ASSERTION_FAILED 并带 expected/actual', async () => {
  await session.navigate(url('diagnostics.html'));

  const passed = await session.act([
    { op: 'assert', text: '就绪', selector: '#app', url: 'diagnostics.html', title: 'Diagnostics' },
    { op: 'assert', count: { selector: 'button', eq: 5 } },
  ]);
  assert.equal(passed.ok, true, JSON.stringify(passed.error));
  assert.equal(passed.steps[0].checks.length, 4);
  assert.equal(passed.steps[1].checks[0].actual, 5);

  const failed = await session.act([{ op: 'assert', text: '这条文案不存在' }]);
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'ASSERTION_FAILED');
  assert.match(failed.error.message, /text/);
  assert.equal(failed.error.failed.length, 1);
  assert.equal(failed.error.checks[0].ok, false);
});

test('assert：轮询到条件成立（timeout）', async () => {
  await session.navigate(url('diagnostics.html'));
  const started = Date.now();
  const result = await session.act([
    {
      op: 'assert',
      expression: 'document.getElementById("status").textContent === "就绪"',
      timeout: 2000,
    },
  ]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.ok(Date.now() - started < 2000);
});

test('devtools：CSP 违规进 logs 与计数，clear 归零', async () => {
  await session.navigate(url('csp.html'));
  await session.waitFor({ selector: 'h1', timeout: 5000 }).catch(() => {});

  const logs = await session.devtools({ action: 'logs' });
  assert.ok(logs.counts.cspViolations >= 1, `cspViolations=${logs.counts.cspViolations}`);
  assert.ok(logs.logs.some((entry) => entry.source === 'security' || /Content Security Policy/i.test(entry.text)));

  const network = await session.devtools({ action: 'network' });
  assert.ok(network.failed.length >= 1, '缺失的本地图片应记为失败请求');

  await session.devtools({ action: 'clear' });
  const cleared = await session.devtools({ action: 'summary' });
  assert.deepEqual(cleared.counts, { consoleErrors: 0, pageErrors: 0, cspViolations: 0, networkFailures: 0 });
  assert.equal(cleared.logs.length, 0);
});

test('devtools：console.error 与未捕获异常分别计数', async () => {
  await session.devtools({ action: 'clear' });
  await session.navigate(url('diagnostics.html'));
  await session.eval('console.error("boom")');
  await session.eval('setTimeout(() => { throw new Error("async boom") }, 10)');
  await new Promise((resolve) => setTimeout(resolve, 300));

  const consoleState = await session.devtools({ action: 'console' });
  assert.ok(consoleState.counts.consoleErrors >= 1);
  assert.ok(consoleState.console.some((entry) => entry.type === 'error' && /boom/.test(entry.text)));
  assert.ok(consoleState.errors.length >= 1, 'executeContext 里的未捕获异常应出现在 errors');
});

test('viewport：设备预设给到移动端视口与 touch，reset 还原', async () => {
  const before = await session.eval('innerWidth');
  const mobile = await session.act([{ op: 'viewport.set', device: 'iphone-13' }]);
  assert.equal(mobile.ok, true, JSON.stringify(mobile.error));
  assert.equal(mobile.steps[0].viewport.mobile, true);
  assert.equal(mobile.steps[0].viewport.touch, true);

  const probe = await session.eval('({ w: innerWidth, h: innerHeight, touch: navigator.maxTouchPoints, coarse: matchMedia("(pointer: coarse)").matches })');
  assert.equal(probe.w, 390);
  assert.equal(probe.h, 844);
  assert.ok(probe.touch >= 1, 'touch 模拟要生效');
  assert.equal(probe.coarse, true);

  const unknown = await session.act([{ op: 'viewport.set', device: 'nokia-3310' }]);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'INVALID_ARGUMENT');

  const reset = await session.act([{ op: 'viewport.set', reset: true }]);
  assert.equal(reset.ok, true);
  assert.equal(await session.eval('innerWidth'), before);
});
