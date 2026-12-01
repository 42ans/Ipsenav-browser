import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFocus, matchNode, describeFocus, matchText } from '../src/focus.js';

const node = (overrides = {}) => ({
  role: 'button',
  name: '提交',
  value: null,
  searchText: '提交\n',
  interactive: true,
  backendNodeId: 7,
  docBox: [10, 20, 100, 30],
  ...overrides,
});

test('focus：字符串按正则匹配', () => {
  const matcher = normalizeFocus('提\\s*交');
  assert.equal(matchNode(node(), matcher), true);
  assert.equal(matchNode(node({ name: '取消', searchText: '取消\n' }), matcher), false);
  assert.deepEqual(describeFocus(matcher), { regex: '提\\s*交', flags: '' });
});

test('focus：text 是字面量，特殊字符不解释', () => {
  const matcher = normalizeFocus({ text: 'a.b(c)' });
  assert.equal(matchNode(node({ name: 'a.b(c)', searchText: 'a.b(c)\n' }), matcher), true);
  assert.equal(matchNode(node({ name: 'axb(c)', searchText: 'axb(c)\n' }), matcher), false);
});

test('focus：role + regex 是 AND', () => {
  const matcher = normalizeFocus({ role: 'button', regex: '提交' });
  assert.equal(matchNode(node(), matcher), true);
  assert.equal(matchNode(node({ role: 'link' }), matcher), false);
});

test('focus：all / any / not 组合', () => {
  const all = normalizeFocus({ all: [{ role: 'button' }, { regex: '提交' }] });
  assert.equal(matchNode(node(), all), true);
  assert.equal(matchNode(node({ role: 'link' }), all), false);

  const any = normalizeFocus({ any: [{ regex: '提交' }, { regex: '取消' }] });
  assert.equal(matchNode(node({ name: '取消', searchText: '取消\n' }), any), true);
  assert.equal(matchNode(node({ name: '帮助', searchText: '帮助\n' }), any), false);

  const not = normalizeFocus({ not: { role: 'link' } });
  assert.equal(matchNode(node(), not), true);
  assert.equal(matchNode(node({ role: 'link' }), not), false);
});

test('focus：region 用文档坐标相交', () => {
  const matcher = normalizeFocus({ region: [0, 0, 50, 50] });
  assert.equal(matchNode(node(), matcher), true);
  assert.equal(matchNode(node({ docBox: [200, 200, 10, 10] }), matcher), false);
});

test('focus：visible 走调用方给的可见性判断', () => {
  const matcher = normalizeFocus({ visible: true });
  assert.equal(matchNode(node(), matcher, { isVisible: () => true }), true);
  assert.equal(matchNode(node(), matcher, { isVisible: () => false }), false);
});

test('focus：ref 只命中指定 backendNodeId', () => {
  const matcher = normalizeFocus({ ref: 'e1' });
  assert.equal(matchNode(node(), matcher, { refBackendId: 7 }), true);
  assert.equal(matchNode(node(), matcher, { refBackendId: 8 }), false);
});

test('focus：非法输入明确报 INVALID_ARGUMENT', () => {
  const bad = ['(', { nope: 1 }, {}, { regex: 123 }, { regex: 'x', flags: 'g' }, { region: [0, 0, 0, 10] }];
  for (const spec of bad) {
    assert.throws(() => normalizeFocus(spec), (error) => error.code === 'INVALID_ARGUMENT', JSON.stringify(spec));
  }
});

test('focus：OCR 文本匹配忽略空格', () => {
  const matcher = normalizeFocus({ text: '开始' });
  assert.equal(matchText(matcher, '开 始'), true);
  assert.equal(matchText(matcher, '开始'), true);
  assert.equal(matchText(normalizeFocus({ role: 'button' }), '开始'), false);
});

test('focus：组合不能与其它字段同层', () => {
  assert.throws(
    () => normalizeFocus({ all: [{ regex: 'a' }], role: 'button' }),
    (error) => error.code === 'INVALID_ARGUMENT',
  );
});
