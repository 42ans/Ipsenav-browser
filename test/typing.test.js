/**
 * v0.23：`text` 里的真换行等于按一次回车（单行输入框提交 / textarea 换行 / 富文本换段）。
 * 同时锁住"不做二次转义"：本层收到的是解码后的明文，反斜杠必须原样打进页面。
 * 全部 headless。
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

test('fill 多行：换行在 textarea 里落成换行，结果报告 lines / enters', async () => {
  await session.navigate(url('typing.html'));
  const result = await session.act([{
    op: 'fill',
    selector: '#body',
    text: '第一行\n第二行',
    wpm: 4000,
  }]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.steps[0].lines, 2);
  assert.equal(result.steps[0].enters, 1);
  assert.equal(await session.eval('document.getElementById("body").value'), '第一行\n第二行');
});

test('fill 里带换行等于填完按回车：一次调用就提交搜索框', async () => {
  await session.navigate(url('typing.html'));
  const result = await session.act([{
    op: 'fill',
    selector: '#query',
    text: 'Ipsena\n',
    wpm: 4000,
  }]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(await session.eval('document.getElementById("status").textContent'), 'submitted:Ipsena');
});

test('contenteditable：换行是换段，不是把换行符插进文本', async () => {
  await session.navigate(url('typing.html'));
  const result = await session.act([{
    op: 'fill',
    selector: '#editor',
    text: '第一段\n第二段',
    wpm: 4000,
  }]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const text = await session.eval('document.getElementById("editor").innerText');
  assert.match(text, /第一段/);
  assert.match(text, /第二段/);
  const blocks = await session.eval('document.getElementById("editor").querySelectorAll("div,p,br").length');
  assert.ok(blocks >= 1, `换段应产生块级元素或 <br>，实际 ${blocks}`);
});

test('不做二次转义：反斜杠原样进页面，路径里的 \\t 不会变制表符', async () => {
  await session.navigate(url('typing.html'));
  // 这就是 JSON 解码后到达本层的字符串：C:\temp\new
  const result = await session.act([{
    op: 'fill',
    selector: '#query',
    text: 'C:\\temp\\new',
    wpm: 4000,
  }]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.steps[0].lines, undefined, '反斜杠不该被当成换行');
  const value = await session.eval('document.getElementById("query").value');
  assert.equal(value, 'C:\\temp\\new');
  assert.ok(!value.includes('\t'), '路径里的反斜杠 + t 不能被改成制表符');
});

test('不做二次转义：字面反斜杠 + n 是两个字符，不会被按成回车', async () => {
  await session.navigate(url('typing.html'));
  const result = await session.act([{
    op: 'fill',
    selector: '#query',
    text: 'snake\\n',
    wpm: 4000,
  }]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.steps[0].enters, undefined);
  assert.equal(await session.eval('document.getElementById("query").value'), 'snake\\n');
  assert.equal(await session.eval('document.getElementById("status").textContent'), 'idle', '没按回车就不该提交');
});
