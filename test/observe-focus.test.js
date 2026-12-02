import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Session } from '../src/session.js';

const ROWS = 2000;
const rows = Array.from(
  { length: ROWS },
  (_, i) => `<tr><td>账号 ${i}</td><td><button id="b${i}">行 ${i}</button></td><td>状态 ${i}</td></tr>`,
).join('');

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>大页面</title>
<style>body{margin:0;font:12px sans-serif}td{padding:2px;border-bottom:1px solid #ddd}</style></head>
<body><table>${rows}</table></body></html>`);
});

let session;
let base;

test.before(async () => {
  base = `http://127.0.0.1:${await listenSafe(server)}`;
  session = await Session.open({ headless: true });
  await session.navigate(base);
});

test.after(async () => {
  await session?.close();
  await new Promise((resolve) => server.close(resolve));
});

test('默认 outline：地图 + 20 个视口节点，预算内', async () => {
  const snapshot = await session.observe();
  assert.equal(snapshot.level, 'outline');
  assert.ok(snapshot.page.nodes.length <= 20, `节点数: ${snapshot.page.nodes.length}`);
  assert.ok(snapshot.page.total > ROWS, `total: ${snapshot.page.total}`);
  assert.ok(snapshot.outline.counts.interactive >= ROWS, `interactive: ${snapshot.outline.counts.interactive}`);
  assert.ok(snapshot.outline.sections.length > 0, '应有区块');
  assert.equal(snapshot.truncated, true);
  const bytes = JSON.stringify(snapshot).length;
  assert.ok(bytes <= 6000, `字节数超预算: ${bytes}`);
});

test('semantic：兼容档仍是 ≤200 节点 / ≤20KB', async () => {
  const snapshot = await session.observe({ level: 'semantic' });
  assert.equal(snapshot.level, 'semantic');
  assert.ok(snapshot.page.nodes.length <= 200);
  assert.ok(JSON.stringify(snapshot).length <= 20000);
  assert.equal(snapshot.truncated, true);
});

test('focus：正则命中视口外的行，不滚动', async () => {
  const before = await session.eval('scrollY');
  const snapshot = await session.observe({ focus: '行 1999' });
  assert.equal(snapshot.level, 'focus');
  assert.ok(snapshot.page.total >= 1, JSON.stringify(snapshot.page.nodes));
  const node = snapshot.page.nodes.find((item) => item.role === 'button');
  assert.ok(node, JSON.stringify(snapshot.page.nodes));
  assert.equal(node.visible, false);
  assert.ok(node.docBox[1] > 800, `docBox: ${node.docBox}`);
  assert.equal(await session.eval('scrollY'), before);
});

test('focus：角色 + 正则', async () => {
  const snapshot = await session.observe({ focus: { role: 'button', regex: '行 1999' } });
  assert.equal(snapshot.page.total, 1);
  assert.equal(snapshot.page.nodes[0].role, 'button');
});

test('focus：分页稳定，第二页不重叠', async () => {
  const matcher = { role: 'button', regex: '行 \\d+' };
  const first = await session.observe({ focus: matcher, limit: 5, offset: 0 });
  assert.equal(first.page.total, ROWS);
  assert.equal(first.page.nodes.length, 5);
  assert.deepEqual(first.next, { offset: 5, limit: 5 });

  const second = await session.observe({ focus: matcher, limit: 5, offset: 5 });
  const firstName = first.page.nodes.map((node) => node.name);
  const secondName = second.page.nodes.map((node) => node.name);
  assert.equal(secondName.length, 5);
  assert.equal(firstName.filter((name) => secondName.includes(name)).length, 0);
});

test('cursor：按文档顺序分页并报告 total', async () => {
  const outline = await session.observe();
  const page = await session.observe({ level: 'cursor', offset: 100, limit: 10 });
  assert.equal(page.level, 'cursor');
  assert.equal(page.page.total, outline.page.total);
  assert.equal(page.page.nodes.length, 10);
  assert.equal(page.page.offset, 100);
});

test('focus：region 使用文档坐标', async () => {
  const seed = await session.observe({ focus: '行 1000' });
  const target = seed.page.nodes[0];
  const [x, y, w, h] = target.docBox;
  const snapshot = await session.observe({ focus: { region: [x - 10, y - 10, w + 20, h + 20] } });
  assert.ok(snapshot.page.total >= 1);
  assert.ok(snapshot.page.nodes.some((node) => node.name === target.name));
});

test('focus：ref + depth 返回祖先/子节点上下文', async () => {
  const seed = await session.observe({ focus: '行 1500' });
  const ref = seed.page.nodes[0].ref;
  const context = await session.observe({ focus: { ref }, depth: 1 });
  assert.ok(context.page.nodes.length >= 1);
  assert.ok(context.page.nodes.some((node) => node.rel === 'match'));
  assert.ok(context.page.nodes.every((node) => ['match', 'ancestor', 'descendant'].includes(node.rel)));
});

test('focus：无匹配返回 0 与提示，不抛错', async () => {
  const snapshot = await session.observe({ focus: '这一行不存在' });
  assert.equal(snapshot.page.total, 0);
  assert.equal(snapshot.page.nodes.length, 0);
  assert.ok(snapshot.hint.includes('没有匹配'));
});

test('focus：非法正则 / 未知字段 / base 组合都明确报错', async () => {
  await assert.rejects(() => session.observe({ focus: '(' }), (error) => error.code === 'INVALID_ARGUMENT');
  await assert.rejects(() => session.observe({ focus: { nope: 1 } }), (error) => error.code === 'INVALID_ARGUMENT');
  const first = await session.observe();
  await assert.rejects(
    () => session.observe({ focus: '行 1', base: first.snapshotId }),
    (error) => error.code === 'INVALID_ARGUMENT',
  );
});

test('focus：maxChars 压输出并标记截断', async () => {
  const snapshot = await session.observe({ focus: { interactive: true }, maxChars: 1200 });
  assert.equal(snapshot.level, 'focus');
  assert.ok(snapshot.page.nodes.length < 20, `节点数: ${snapshot.page.nodes.length}`);
  assert.equal(snapshot.page.shown, snapshot.page.nodes.length);
  assert.ok(snapshot.page.omitted > 0);
  assert.equal(snapshot.truncated, true);
  assert.match(snapshot.hint, /maxChars/);
  assert.ok(snapshot.next, '截断后应能用 next 继续');
  assert.equal(snapshot.next.offset, snapshot.page.nodes.length);
  assert.ok(JSON.stringify(snapshot).length <= 1300, `字节数: ${JSON.stringify(snapshot).length}`);
});

test('索引缓存：同一页面第二次 focus 明显更快', async () => {
  const first = await session.observe({ focus: { role: 'button', regex: '^行 42(\\n|$)' }, fresh: true });
  assert.equal(first.page.total, 1);
  const started = Date.now();
  const second = await session.observe({ focus: { role: 'button', regex: '^行 43(\\n|$)' } });
  const elapsed = Date.now() - started;
  assert.equal(second.page.total, 1);
  assert.ok(elapsed < 800, `缓存后仍耗时 ${elapsed}ms`);
});

test('页面自更新后索引失效：focus 能找到新节点', async () => {
  await session.eval(`(() => {
    const button = document.createElement('button');
    button.textContent = '新出现的按钮';
    document.body.prepend(button);
    return true;
  })()`);
  const snapshot = await session.observe({ focus: { role: 'button', text: '新出现的按钮' } });
  assert.equal(snapshot.page.total, 1);
  assert.equal(snapshot.page.nodes[0].role, 'button');
});
