import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';

const url = (name) => pathToFileURL(path.join(FIXTURES_DIR, name)).href;

let session;

test.before(async () => {
  session = await Session.open({ headless: true });
});

test.after(async () => {
  await session?.close();
});

test('reload：重新加载并清掉页面状态', async () => {
  await session.navigate(url('form.html'));
  await session.eval('window.__marker = "alive"');

  const result = await session.act([{ op: 'reload' }]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.match(result.steps[0].url, /form\.html$/);
  assert.equal(await session.eval('window.__marker ?? null'), null);
});

test('back / forward：按 CDP 历史索引走', async () => {
  await session.navigate(url('hit-test.html'));
  await session.navigate(url('form.html'));

  const back = await session.act([{ op: 'back' }]);
  assert.equal(back.ok, true, JSON.stringify(back.error));
  assert.match(await session.eval('location.href'), /hit-test\.html$/);

  const forward = await session.act([{ op: 'forward' }]);
  assert.equal(forward.ok, true, JSON.stringify(forward.error));
  assert.match(await session.eval('location.href'), /form\.html$/);
});

test('viewport.set：改尺寸与 DPR，可复位', async () => {
  await session.navigate(url('hit-test.html'));

  const changed = await session.act([{ op: 'viewport.set', width: 900, height: 600, dpr: 2 }]);
  assert.equal(changed.ok, true, JSON.stringify(changed.error));
  assert.deepEqual(session.viewport, { w: 900, h: 600, dpr: 2 });
  assert.equal(await session.eval('innerWidth'), 900);
  assert.equal(await session.eval('devicePixelRatio'), 2);

  const reset = await session.act([{ op: 'viewport.set', reset: true }]);
  assert.equal(reset.ok, true);
  assert.equal(reset.steps[0].viewport.reset, true);
  assert.notEqual(session.viewport.w, 900);
});

test('viewport.set：参数不合法时报 INVALID_ARGUMENT', async () => {
  const result = await session.act([{ op: 'viewport.set', width: 10, height: 10 }]);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'INVALID_ARGUMENT');
});

test('key.text fast：只走 insertText，值直接到位', async () => {
  await session.navigate(url('form.html'));
  const snapshot = await session.observe();
  const email = snapshot.page.nodes.find((node) => node.role === 'textbox' && node.name.includes('邮箱'));
  assert.ok(email);

  const result = await session.act([
    { op: 'click', ref: email.ref },
    { op: 'key.text', text: 'fast@example.com', mode: 'fast' },
  ]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.steps[1].mode, 'fast');
  assert.equal(await session.eval('document.getElementById("email").value'), 'fast@example.com');
});

test('drag：带按键的轨迹会触发 mousemove 与 mouseup', async () => {
  await session.navigate(url('drag.html'));
  const snapshot = await session.observe();
  const knob = snapshot.page.nodes.find((node) => node.name === '拖动圆点');
  assert.ok(knob, `节点: ${snapshot.page.nodes.map((n) => `${n.role}:${n.name}`).join(' | ')}`);

  const result = await session.act([
    { op: 'drag', fromRef: knob.ref, to: [358, 270], duration: 420 },
  ]);
  assert.equal(result.ok, true, JSON.stringify(result.error));

  const drag = await session.eval('window.__drag');
  assert.equal(drag.down, 1);
  assert.equal(drag.up, 1);
  assert.ok(drag.moves >= 5, `mousemove 次数太少: ${drag.moves}`);
  assert.ok(drag.dx > 100, `位移太小: dx=${drag.dx}`);
  assert.ok(drag.buttonsSeen.includes(1), '拖动过程中应带按键掩码');
});

test('drag：缺少起点/终点时报 INVALID_ARGUMENT', async () => {
  await session.navigate(url('drag.html'));
  const result = await session.act([{ op: 'drag', to: [100, 100] }]);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'INVALID_ARGUMENT');
});

test('未知动作报 UNSUPPORTED，且不执行后续步骤', async () => {
  await session.navigate(url('hit-test.html'));
  const result = await session.act([
    { op: 'teleport', to: [1, 2] },
    { op: 'delay', ms: 10 },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UNSUPPORTED');
  assert.equal(result.error.step, 0);
  assert.equal(result.executed, 0);
});

test('导航打断动作时升级为 NAVIGATION_INTERRUPTED', async () => {
  await session.navigate(url('form.html'));
  // 真实场景里 action 执行到一半页面开始导航；这里直接构造 loading 状态，
  // 免得测试依赖"导航与动作赛跑"这种不稳定时序。
  session.loading = true;
  try {
    const result = await session.act([{ op: 'eval', expression: 'window.__boom.deep' }], { checkpoint: 'none' });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'NAVIGATION_INTERRUPTED');
  } finally {
    session.loading = false;
  }
});

test('checkpoint 里如实报告焦点状态', async () => {
  await session.navigate(url('form.html'));
  const result = await session.act([{ op: 'delay', ms: 10 }]);
  assert.equal(result.ok, true);
  assert.equal(typeof result.steps[0].checkpoint.focused, 'boolean');
});
