import test from 'node:test';
import assert from 'node:assert/strict';
import { runSteps } from '../src/actions.js';

/** 记录调用的假会话：不碰浏览器，只验证编排语义。 */
function createFakeSession() {
  const calls = [];
  return {
    calls,
    navigations: 0,
    frameId: null,
    refs: new Map([['e1', { backendNodeId: 1 }]]),
    async send(method) {
      switch (method) {
        case 'DOM.scrollIntoViewIfNeeded':
          return {};
        case 'DOM.getBoxModel':
          return { model: { content: [10, 20, 30, 20, 30, 40, 10, 40] } };
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'top' } } };
        case 'DOM.pushNodesByBackendIdsToFrontend':
          return { nodeIds: [5] };
        case 'DOM.getNodeForLocation':
          return { nodeId: 5 };
        default:
          throw new Error(`fake session 未实现: ${method}`);
      }
    },
    input: {
      pointer: { x: 0, y: 0 },
      mouseMoveFast(x, y) {
        calls.push(['move', x, y]);
        this.pointer = { x, y };
      },
      async mouseDown(button) {
        calls.push(['down', button]);
      },
      async mouseUp(button) {
        calls.push(['up', button]);
      },
      mouseDownFast(button) {
        calls.push(['down', button]);
      },
      mouseUpFast(button) {
        calls.push(['up', button]);
      },
      async wheel(dx, dy) {
        calls.push(['wheel', dx, dy]);
      },
      async keyDown(code) {
        calls.push(['keydown', code]);
      },
      async keyUp(code) {
        calls.push(['keyup', code]);
      },
      async char(ch) {
        calls.push(['char', ch]);
      },
      charFast(ch) {
        calls.push(['char', ch]);
      },
      async insertText(text) {
        calls.push(['insert', text]);
      },
      async combo(keys) {
        calls.push(['combo', keys.join('+')]);
      },
    },
    async flush() {},
    async checkpointSafe() {
      return { url: 'about:blank' };
    },
    async resolvePoint() {
      return { x: 20, y: 30, box: [10, 20, 20, 20], ref: 'e1' };
    },
  };
}

test('按顺序执行原语，并记录时序', async () => {
  const session = createFakeSession();
  const result = await runSteps(
    session,
    [
      { op: 'mouse.move', points: [[10, 10], [20, 20], [30, 30]], duration: 60 },
      { op: 'mouse.down' },
      { op: 'mouse.up' },
    ],
    { checkpoint: 'none' },
  );

  assert.equal(result.ok, true);
  assert.equal(result.executed, 3);
  assert.deepEqual(session.calls.slice(0, 3), [
    ['move', 10, 10],
    ['move', 20, 20],
    ['move', 30, 30],
  ]);
  assert.deepEqual(session.calls.at(-2), ['down', 'left']);
  assert.deepEqual(session.calls.at(-1), ['up', 'left']);
  assert.ok(result.timing.events >= 3);
});

test('stopOnError：遇到不支持的动作立即停，报出步骤索引', async () => {
  const session = createFakeSession();
  const result = await runSteps(
    session,
    [{ op: 'mouse.down' }, { op: 'teleport' }, { op: 'mouse.up' }],
    { stopOnError: true, checkpoint: 'none' },
  );

  assert.equal(result.ok, false);
  assert.equal(result.executed, 1);
  assert.equal(result.error.code, 'UNSUPPORTED');
  assert.equal(result.error.step, 1);
  assert.equal(session.calls.filter((c) => c[0] === 'up').length, 0);
});

test('click 糖：展开成移动 + 停顿 + 按下 + 抬起', async () => {
  const session = createFakeSession();
  const result = await runSteps(session, [{ op: 'click', ref: 'e1', pause: 10 }], { checkpoint: 'none' });

  assert.equal(result.ok, true);
  const kinds = session.calls.map((c) => c[0]);
  assert.ok(kinds.includes('move'));
  assert.deepEqual(kinds.slice(-2), ['down', 'up']);
});

test('fill 糖：先清空（Ctrl+A / Backspace）再逐字输入', async () => {
  const session = createFakeSession();
  const result = await runSteps(session, [{ op: 'fill', ref: 'e1', text: 'ab' }], { checkpoint: 'none' });

  assert.equal(result.ok, true);
  const kinds = session.calls.map((c) => c[0]);
  assert.ok(kinds.includes('combo'));
  assert.ok(kinds.includes('keydown'));
  assert.equal(session.calls.filter((c) => c[0] === 'char').length, 2);
});

test('waitFor 缺少条件时明确报错', async () => {
  const session = createFakeSession();
  session.waitFor = async () => {
    const { IpsenavError, Codes } = await import('../src/errors.js');
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'waitFor 需要 selector/text/url/expression');
  };
  const result = await runSteps(session, [{ op: 'waitFor' }], { checkpoint: 'none' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'INVALID_ARGUMENT');
  assert.equal(result.error.step, 0);
});
