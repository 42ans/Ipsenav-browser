import test from 'node:test';
import assert from 'node:assert/strict';
import { describeChar, describeKey } from '../src/input-cdp.js';

test('字符描述：字母/数字/标点/换行的 key、code、location', () => {
  assert.deepEqual(
    { key: describeChar('a').key, code: describeChar('a').code, location: describeChar('a').location },
    { key: 'a', code: 'KeyA', location: 0 },
  );
  assert.equal(describeChar('7').code, 'Digit7');
  assert.equal(describeChar(' ').code, 'Space');
  assert.equal(describeChar('\n').key, 'Enter');
});

test('按键描述：修饰键区分左右（location 1/2）', () => {
  assert.deepEqual(
    { code: describeKey('ControlLeft').code, location: describeKey('ControlLeft').location },
    { code: 'ControlLeft', location: 1 },
  );
  assert.deepEqual(
    { code: describeKey('ShiftRight').code, location: describeKey('ShiftRight').location },
    { code: 'ShiftRight', location: 2 },
  );
  assert.equal(describeKey('ArrowLeft').code, 'ArrowLeft');
  assert.equal(describeKey('不存在'), null);
});
