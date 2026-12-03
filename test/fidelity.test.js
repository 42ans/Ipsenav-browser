/**
 * v0.8 输入保真度与高阶工具：全部在 fixture 页面上验证。
 * 默认 headless（无窗口、不动光标）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';
import { listenSafe } from '../test-support/listen.js';

const url = (name) => pathToFileURL(path.join(FIXTURES_DIR, name)).href;

let session;

test.before(async () => {
  session = await Session.open({ mode: 'headless' });
});

test.after(async () => {
  await session?.close();
});

test('键盘：rawKeyDown → char → keyUp 的次序与 location', async () => {
  await session.navigate(url('keyboard.html'));
  await session.act([{ op: 'click', selector: '#text', duration: 60 }]);
  await session.act([{ op: 'key.text', text: 'aB1', mode: 'commit', wpm: 240 }]);

  const events = await session.eval('window.__events');
  const types = events.map((event) => event.type).filter((type) => ['keydown', 'keypress', 'input', 'keyup', 'beforeinput'].includes(type));
  assert.deepEqual(types.slice(0, 5), ['keydown', 'keypress', 'beforeinput', 'input', 'keyup']);

  const first = events.find((event) => event.type === 'keydown');
  assert.equal(first.key, 'a');
  assert.equal(first.code, 'KeyA');
  assert.equal(first.location, 0);
  assert.equal(first.repeat, false);
  assert.equal(await session.eval('document.getElementById("text").value'), 'aB1');
});

test('组合键：Ctrl+A 只产生 keydown，不插入字符；Shift 组合按大写走', async () => {
  await session.navigate(url('keyboard.html'));
  await session.eval('document.getElementById("text").focus()');
  await session.eval('window.__events = []');
  await session.input.combo(['Control', 'KeyA']);

  const events = await session.eval('window.__events');
  const controlDown = events.find((event) => event.type === 'keydown' && event.key === 'Control');
  assert.equal(controlDown.location, 1);
  assert.equal(controlDown.ctrlKey, true);
  const keyDown = events.find((event) => event.type === 'keydown' && event.key === 'a');
  assert.equal(keyDown.ctrlKey, true);
  assert.ok(!events.some((event) => event.type === 'input'), 'Ctrl+A 不应插入字符');
  const controlUp = events.find((event) => event.type === 'keyup' && event.key === 'Control');
  assert.equal(controlUp.ctrlKey, false);

  await session.eval('window.__events = []');
  await session.input.combo(['Shift', 'KeyB']);
  const shifted = await session.eval('window.__events');
  const input = shifted.find((event) => event.type === 'input');
  assert.equal(input?.data, 'B');
});

test('IME：composition 事件完整，最终值正确', async () => {
  await session.navigate(url('keyboard.html'));
  await session.act([{ op: 'click', selector: '#text', duration: 60 }]);
  await session.act([{ op: 'key.text', text: '你好', mode: 'ime' }]);

  const events = await session.eval('window.__events');
  const types = events.map((event) => event.type);
  assert.ok(types.includes('compositionstart'), '缺少 compositionstart');
  assert.ok(types.includes('compositionupdate'), '缺少 compositionupdate');
  assert.ok(types.includes('compositionend'), '缺少 compositionend');
  const composingInput = events.find((event) => event.type === 'input' && event.isComposing === true);
  assert.ok(composingInput, '组合期间应有 isComposing=true 的 input');
  assert.equal(await session.eval('document.getElementById("text").value'), '你好');
});

test('双击：click detail 1/2 并触发 dblclick', async () => {
  await session.navigate(url('hit-test.html'));
  await session.eval('window.__dbl = 0; document.addEventListener("dblclick", () => { window.__dbl += 1; });');
  const result = await session.act([{ op: 'click', selector: '#target', clicks: 2, duration: 80 }]);
  assert.equal(result.ok, true);
  assert.equal(await session.eval('window.__dbl'), 1);
  const details = await session.eval('window.__events.filter((event) => event.type === "click").map((event) => event.detail)');
  assert.deepEqual(details.slice(-2), [1, 2]);
});

test('HTML5 拖拽：投放侧事件与 dataTransfer 数据', async () => {
  await session.navigate(url('dnd.html'));
  const result = await session.act([
    { op: 'drag', fromSelector: '#source', toSelector: '#target', mode: 'html5', data: 'ipsenav-drag' },
  ]);
  assert.equal(result.ok, true);
  const state = await session.eval('window.__dnd');
  assert.equal(state.drop, 1);
  assert.equal(state.data, 'ipsenav-drag');
  assert.ok(state.enter >= 1);
  assert.equal(await session.eval('document.getElementById("target").textContent'), '收到了：ipsenav-drag');
});

test('iframe：列表、选择、frame 内求值与点击', async () => {
  await session.navigate(url('iframe.html'));
  const listed = await session.act([{ op: 'frame.list' }]);
  const frames = listed.steps[0].frames;
  assert.ok(frames.length >= 2);
  const inner = frames.find((frame) => frame.depth === 1);
  assert.ok(inner, '找不到 iframe');

  await session.act([{ op: 'frame.select', frameId: inner.frameId }]);
  assert.equal(await session.act([{ op: 'eval', expression: 'document.getElementById("inner-status").textContent' }]).then((r) => r.steps[0].value), '内层');

  const clicked = await session.act([{ op: 'click', selector: '#inner-button', duration: 80 }]);
  assert.equal(clicked.ok, true);
  assert.equal(await session.eval('document.getElementById("inner-button").dataset.clicked'), '1');
  assert.equal(await session.eval('window.parent.__frameClicks'), 1);

  // 同一 frame 内按 AX 角色+名字定位（DOM.resolveNode 路径）。
  await session.eval('document.getElementById("inner-button").dataset.clicked = "0"');
  const byRole = await session.act([{ op: 'click', role: 'button', name: '帧内按钮', duration: 60 }]);
  assert.equal(byRole.ok, true, byRole.error?.message);
  assert.equal(await session.eval('document.getElementById("inner-button").dataset.clicked'), '1');

  await session.act([{ op: 'frame.select', frameId: 'top' }]);
  assert.equal(await session.eval('document.title'), 'iframe 测试');
});

test('目标解析：selector / text / role+name 都能点到同一个按钮', async () => {
  await session.navigate(url('hit-test.html'));
  const target = await session.act([{ op: 'locate', selector: '#target' }]);
  assert.ok(target.steps[0].x > 0 && target.steps[0].y > 0);

  for (const step of [
    { op: 'click', selector: '#target', duration: 70 },
    { op: 'click', text: '点我', duration: 70 },
    { op: 'click', role: 'button', name: '点我', duration: 70 },
  ]) {
    await session.eval('document.getElementById("target").dataset.clicked = "0"');
    const result = await session.act([step]);
    assert.equal(result.ok, true, `${step.selector ?? step.text ?? step.name} 点击失败`);
    assert.equal(await session.eval('document.getElementById("target").dataset.clicked'), '1');
  }
});

test('文本定位优先可交互控件，避免点到同名标题/包裹层', async () => {
  await session.navigate(url('text-target.html'));
  const result = await session.act([{ op: 'click', text: '虚构', duration: 60 }]);

  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(await session.eval('document.getElementById("btn").dataset.clicked'), '1');
  assert.equal(await session.eval('window.__labelClicks'), 0, '不应点到同名 span');
  assert.ok(result.steps[0].matches >= 2, `matches=${result.steps[0].matches}`);
  assert.match(result.steps[0].hint, /ref/, '多匹配时应提示改用 ref');
});

test('文本定位只有非交互元素时如实提示', async () => {
  await session.navigate(url('text-target.html'));
  const result = await session.act([{ op: 'click', text: '只有文字', duration: 60 }]);

  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.match(result.steps[0].hint, /可交互控件/);
});

test('高阶工具：clickAndWait / runUntil / waitForStable', async () => {
  await session.navigate(url('hit-test.html'));
  const clickAndWait = await session.act([
    { op: 'clickAndWait', selector: '#target', duration: 70, until: { selector: '#target[data-clicked]' }, timeout: 3000 },
  ]);
  assert.equal(clickAndWait.ok, true);
  assert.ok(clickAndWait.steps[0].waited >= 0);

  await session.navigate(url('hit-test.html'));
  const runUntil = await session.act([
    { op: 'runUntil', steps: [{ op: 'click', selector: '#target' }], until: { selector: '#target[data-clicked]' }, timeout: 3000, retries: 1 },
  ]);
  assert.equal(runUntil.ok, true);
  assert.equal(runUntil.steps[0].attempts, 1);

  await session.navigate(url('form.html'));
  const stable = await session.act([{ op: 'waitForStable', quietMs: 150, timeout: 3000 }]);
  assert.equal(stable.ok, true);
  assert.equal(stable.steps[0].stable, true);
});

test('错误：找不到目标 / 未知 frame', async () => {
  await session.navigate(url('hit-test.html'));
  const missing = await session.act([{ op: 'click', selector: '#does-not-exist' }]);
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'TARGET_NOT_FOUND');

  const frame = await session.act([{ op: 'frame.select', frameId: 'nope' }]);
  assert.equal(frame.ok, false);
  assert.equal(frame.error.code, 'INVALID_ARGUMENT');

  const xy = await session.act([{ op: 'click', x: 10, y: 20 }]);
  assert.equal(xy.ok, false);
  assert.equal(xy.error.code, 'INVALID_ARGUMENT');
  assert.match(xy.error.message, /point:\[x,y\]/);
});

test('跨域 iframe：observe 看不到、frame.list 只有探针、point 兜底可点', async () => {
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (request.url === '/child') {
      response.end(`<!doctype html><html><body style="margin:0">
        <button id="b" style="width:200px;height:60px;margin:20px">验证</button>
        <script>document.getElementById('b').addEventListener('click', () => parent.postMessage('clicked', '*'));</script>
      </body></html>`);
      return;
    }
    const port = server.address().port;
    response.end(`<!doctype html><html><body style="margin:0">
      <iframe src="http://localhost:${port}/child" style="position:absolute;left:100px;top:100px;width:300px;height:120px;border:0"></iframe>
      <script>addEventListener('message', (event) => { window.__childClicked = event.data; });</script>
    </body></html>`);
  });

  const port = await listenSafe(server);
  try {
    await session.navigate(`http://127.0.0.1:${port}/`);
    const outline = await session.observe({ level: 'outline' });
    assert.equal(outline.outline.counts.interactive, 0);
    assert.match(outline.hint, /point/);

    const compact = await session.observe({ level: 'compact' });
    assert.equal(compact.page.interactive, 0, JSON.stringify(compact.page));
    assert.match(compact.hint, /point/);

    const list = await session.act([{ op: 'frame.list' }]);
    assert.equal(list.ok, true);
    assert.equal(list.steps[0].frames.length, 1, '跨域 iframe 不应出现在顶层 frame 列表里');
    assert.match(list.steps[0].hint, /iframe/);

    const click = await session.act([{ op: 'click', point: [250, 150] }]);
    assert.equal(click.ok, true);
    assert.equal(await session.eval('window.__childClicked ?? null'), 'clicked');
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
