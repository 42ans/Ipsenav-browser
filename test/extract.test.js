import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';
import { normalizeSpec, buildExtractExpression } from '../src/extract.js';

const url = (name) => pathToFileURL(path.join(FIXTURES_DIR, name)).href;

let session;

test.before(async () => {
  session = await Session.open({ headless: true });
});

test.after(async () => {
  await session?.close();
});

test('extract：规格校验与表达式可编译', () => {
  assert.throws(() => normalizeSpec({ mode: 'nope' }), /不支持 mode/);
  assert.throws(() => normalizeSpec({}), /fields/);
  assert.throws(() => normalizeSpec({ fields: [{ name: 'x' }] }), /selector 或 label/);
  assert.throws(() => normalizeSpec({ mode: 'table', rows: { selector: 'tr' } }), /rows.fields/);

  const spec = normalizeSpec({ fields: [{ name: 'email', selector: '#email' }] });
  assert.equal(spec.mode, 'fields');
  assert.equal(spec.scope, 'body');
  assert.doesNotThrow(() => new Function(buildExtractExpression(spec)));
});

test('extract fields：选择器与 label 两种定位', async () => {
  await session.navigate(url('form.html'));
  const result = await session.extract({
    fields: [
      { name: 'email', selector: '#email' },
      { name: 'password', label: '密码' },
      { name: 'submit', selector: '#submit' },
      { name: 'help', selector: '#help', attr: 'href' },
      { name: 'missing', selector: '#nope' },
    ],
  });

  assert.equal(result.mode, 'fields');
  const byName = Object.fromEntries(result.items.map((item) => [item.name, item]));
  assert.equal(byName.email.value, '');
  assert.equal(byName.password.value, '');
  assert.equal(byName.submit.value, '提交');
  assert.equal(byName.help.value, '#help');
  assert.equal(byName.missing.value, null);
  assert.equal(byName.missing.count, 0);
});

test('extract fields：密集页面取第一个并报总数', async () => {
  await session.navigate(url('dense.html'));
  const result = await session.extract({ fields: [{ name: 'first', selector: 'button' }] });
  assert.equal(result.items[0].value, 'b0');
  assert.equal(result.items[0].count, 800);
});

test('extract table / links / text', async () => {
  await session.navigate(url('table.html'));

  const table = await session.extract({
    mode: 'table',
    rows: {
      selector: '#orders tbody tr',
      fields: [
        { name: 'code', selector: 'td:nth-child(1)' },
        { name: 'item', selector: 'td:nth-child(2)' },
        { name: 'price', selector: 'td:nth-child(3)' },
        { name: 'link', selector: 'td:nth-child(4) a', attr: 'href' },
      ],
    },
  });
  assert.equal(table.total, 3);
  assert.deepEqual(table.rows[0], { code: 'A-1', item: '键盘', price: '¥299', link: '/k/1' });

  const links = await session.extract({ mode: 'links', scope: '#orders' });
  assert.equal(links.links.length, 3);
  assert.equal(links.links[0].text, '详情');
  assert.ok(links.links[0].href.endsWith('/k/1'));

  const text = await session.extract({ mode: 'text', scope: '#orders' });
  assert.match(text.text, /键盘/);
  assert.match(text.text, /A-2/);
});

test('extract：超过预算时截断并标记', async () => {
  await session.navigate(url('table.html'));
  await session.eval(`for (let i = 0; i < 60; i += 1) {
    const a = document.createElement('a');
    a.href = '#extra-' + i;
    a.textContent = '追加链接 ' + i;
    document.body.appendChild(a);
  }`);

  const result = await session.extract({ mode: 'links', maxChars: 600, limit: 200 });
  assert.ok(result.truncated, '应标记截断');
  assert.ok(result.bytes <= 600, `预算内，实际 ${result.bytes}B`);
  assert.ok(result.links.length < 64, '链接应被裁掉部分');
});

test('extract：scope 不存在时报 TARGET_GONE', async () => {
  await session.navigate(url('table.html'));
  await assert.rejects(() => session.extract({ scope: '#nope', mode: 'text' }), /scope 找不到/);
});
