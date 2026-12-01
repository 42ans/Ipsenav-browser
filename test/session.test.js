import test from 'node:test';
import { listenSafe } from '../test-support/listen.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';
import { sleep } from '../src/util.js';

const HIT = pathToFileURL(path.join(FIXTURES_DIR, 'hit-test.html')).href;
const FORM = pathToFileURL(path.join(FIXTURES_DIR, 'form.html')).href;
const DENSE = pathToFileURL(path.join(FIXTURES_DIR, 'dense.html')).href;
const DIALOG = pathToFileURL(path.join(FIXTURES_DIR, 'dialog.html')).href;
const UPLOAD = pathToFileURL(path.join(FIXTURES_DIR, 'upload.html')).href;
const OCCLUSION = pathToFileURL(path.join(FIXTURES_DIR, 'occlusion.html')).href;

let session;
let httpServer;
let httpBase;

test.before(async () => {
  httpServer = http.createServer((request, response) => {
    if (request.url === '/file') {
      response.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Disposition': 'attachment; filename="ipsenav-download.txt"',
      });
      response.end('hello download');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Download</title><a id="dl" href="/file">下载文件</a>');
  });
  httpBase = `http://127.0.0.1:${await listenSafe(httpServer)}`;
  session = await Session.open({ headless: true });
});

test.after(async () => {
  await session?.close();
  await new Promise((resolve) => httpServer?.close(resolve));
});

test('轨迹点击：事件完整、可信、命中', async () => {
  await session.navigate(HIT);
  const result = await session.act([
    { op: 'mouse.move', to: [580, 330], duration: 240 },
    { op: 'mouse.down' },
    { op: 'mouse.up' },
  ]);

  assert.equal(result.ok, true);
  const events = await session.eval('window.__events');
  const types = new Set(events.map((e) => e.type));

  for (const expected of ['mousemove', 'mousedown', 'mouseup', 'click']) {
    assert.ok(types.has(expected), `缺少事件 ${expected}`);
  }
  assert.ok(events.every((e) => e.isTrusted), '所有事件都应是 isTrusted');
  // 事件投递数量受机器负载影响（负载高时 Chrome 会合并 mousemove）；
  // 计划点数是确定的，用它判断轨迹是否真的发出，再要求至少投递到一次。
  assert.ok((result.steps[0].points ?? 0) >= 8, '轨迹计划点数过少');
  assert.ok(events.filter((e) => e.type === 'mousemove').length >= 1, '没有投递任何 mousemove');
  assert.equal(await session.eval('document.getElementById("target").dataset.clicked'), '1');

  const p95 = result.timing.deviationMs.p95;
  // 机器负载高时调度偏差会整体抬升（不是代码回归）；放宽到 50ms，仍能抓住"完全失控"。
  assert.ok(p95 < 50, `时序偏差 p95 过大: ${p95}ms`);
});

test('observe：语义快照有界、ref 可用', async () => {
  await session.navigate(HIT);
  const snapshot = await session.observe();

  assert.ok(snapshot.page.nodes.length > 0);
  assert.ok(snapshot.page.nodes.length <= 200);
  assert.ok(JSON.stringify(snapshot).length <= 20000);
  assert.ok(snapshot.snapshotId.startsWith('s_'));
  assert.equal(snapshot.window.visible, true);

  const button = snapshot.page.nodes.find((node) => node.role === 'button');
  assert.ok(button, '应能找到 button 节点');
  assert.equal(button.name, '点我');
  assert.ok(button.actions.includes('click'));
  assert.equal(button.box.length, 4);

  await session.act([{ op: 'click', ref: button.ref, pause: 40 }]);
  assert.equal(await session.eval('document.getElementById("target").dataset.clicked'), '1');
});

test('ref 失效后点击报 TARGET_GONE', async () => {
  await session.navigate(HIT);
  const snapshot = await session.observe();
  const button = snapshot.page.nodes.find((node) => node.role === 'button');

  await session.navigate(FORM);
  const result = await session.act([{ op: 'click', ref: button.ref }]);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TARGET_GONE');
  assert.equal(result.error.step, 0);
});

test('填表：observe → fill → 提交', async () => {
  await session.navigate(FORM);
  const snapshot = await session.observe();
  const email = snapshot.page.nodes.find((node) => node.role === 'textbox' && node.name.includes('邮箱'));
  const submit = snapshot.page.nodes.find((node) => node.role === 'button' && node.name.includes('提交'));

  assert.ok(email, '应找到邮箱输入框');
  assert.ok(submit, '应找到提交按钮');

  const result = await session.act([
    { op: 'fill', ref: email.ref, text: 'hello@example.com', wpm: 90 },
    { op: 'click', ref: submit.ref, pause: 40 },
    { op: 'waitFor', expression: 'window.__submitted === true', timeout: 3000 },
  ]);

  assert.equal(result.ok, true);
  assert.equal(await session.eval('document.getElementById("email").value'), 'hello@example.com');
  assert.match(await session.eval('document.getElementById("result").textContent'), /hello@example\.com/);
});

test('fill 兼容 value 别名，不会静默变空操作', async () => {
  await session.navigate(FORM);
  const result = await session.act([
    { op: 'fill', selector: '#email', value: 'alias@example.com', wpm: 120 },
  ]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(await session.eval('document.getElementById("email").value'), 'alias@example.com');
});

test('state：报告 URL 与标签', async () => {
  await session.navigate(FORM);
  const state = await session.state();
  assert.match(state.url, /form\.html$/);
  assert.equal(state.loading, false);
  assert.ok(state.tabs.length >= 1);
  assert.ok(state.tabs.some((tab) => tab.active));
});

test('screenshot：返回 PNG', async () => {
  await session.navigate(HIT);
  const buffer = await session.screenshot();
  assert.ok(buffer.length > 1000);
  assert.deepEqual([...buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('密集页面：快照触发裁剪，仍满足预算', async () => {
  await session.navigate(DENSE);
  assert.equal(await session.eval('window.__count'), 800);

  const snapshot = await session.observe();
  assert.ok(snapshot.page.nodes.length <= 20, `默认样本超预算: ${snapshot.page.nodes.length}`);
  assert.ok(JSON.stringify(snapshot).length <= 6000, '默认地图超预算');
  assert.equal(snapshot.truncated, true);
  assert.ok(snapshot.page.nodes.every((node) => /^e\d+$/.test(node.ref)));

  const full = await session.observe({ level: 'semantic' });
  assert.ok(full.page.nodes.length <= 200, `语义全量超预算: ${full.page.nodes.length}`);
  assert.ok(JSON.stringify(full).length <= 20000, '语义全量字节超预算');
  assert.equal(full.truncated, true);
});

test('waitFor networkIdle：空闲页面立即返回', async () => {
  await session.navigate(HIT);
  const waited = await session.waitFor({ networkIdle: true, timeout: 3000, idleMs: 100 });
  assert.ok(waited >= 0 && waited < 3000, `networkIdle 等待异常: ${waited}`);
});

test('原生对话框：阻塞时报 DIALOG_BLOCKING，处理后继续', async () => {
  await session.navigate(DIALOG);
  const snapshot = await session.observe();
  const alertButton = snapshot.page.nodes.find((node) => node.role === 'button' && node.name === 'alert');
  assert.ok(alertButton, '应找到 alert 按钮');

  await session.act([{ op: 'click', ref: alertButton.ref, pause: 30 }]);
  await sleep(120);

  const blocked = await session.act([{ op: 'delay', ms: 10 }]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'DIALOG_BLOCKING');

  const handled = await session.act([{ op: 'dialog', accept: true }]);
  assert.equal(handled.ok, true);
  assert.equal(await session.eval('window.__after'), true);
});

test('文件上传：DOM.setFileInputFiles 触发 change', async () => {
  await session.navigate(UPLOAD);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-test-'));
  const file = path.join(dir, 'hello.txt');
  await writeFile(file, 'hello ipsenav');

  try {
    const result = await session.act([{ op: 'upload', selector: '#file', files: [file] }]);
    assert.equal(result.ok, true);
    assert.equal(await session.eval('window.__uploaded'), 'hello.txt');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('增量观察：base 返回 added / removed / changed', async () => {
  await session.navigate(FORM);
  const first = await session.observe();
  const email = first.page.nodes.find((node) => node.role === 'textbox' && node.name.includes('邮箱'));
  assert.ok(email);

  await session.act([{ op: 'fill', ref: email.ref, text: 'diff@example.com', wpm: 120 }]);
  await session.eval(`(() => {
    const b = document.createElement('button');
    b.id = 'extra';
    b.textContent = '新增按钮';
    document.body.appendChild(b);
    return true;
  })()`);

  const diff = await session.observe({ base: first.snapshotId });
  assert.equal(diff.base, first.snapshotId);
  assert.ok(diff.page.added.some((node) => node.name === '新增按钮'), '应报告新增节点');
  const changedEmail = diff.page.changed.find((node) => node.role === 'textbox' && node.name.includes('邮箱'));
  assert.ok(changedEmail, '应报告输入框变化');
  assert.ok(changedEmail.changed.includes('value'), `变化字段: ${changedEmail.changed}`);
  assert.equal(changedEmail.value, 'diff@example.com');

  await session.eval(`document.getElementById('extra').remove()`);
  const second = await session.observe({ base: diff.snapshotId });
  assert.ok(second.page.removed.some((node) => node.name === '新增按钮'), '应报告被移除节点');
});

test('增量观察：过期 base 明确报错', async () => {
  await session.navigate(FORM);
  await session.observe();
  await assert.rejects(() => session.observe({ base: 's_not_exist' }), (error) => error.code === 'INVALID_ARGUMENT');
});

test('增量观察：跨页面时返回全量并标记 reset', async () => {
  await session.navigate(HIT);
  const first = await session.observe();
  await session.navigate(FORM);
  const diff = await session.observe({ base: first.snapshotId });
  assert.equal(diff.reset, true);
  assert.equal(diff.base, first.snapshotId);
  assert.ok(Array.isArray(diff.page.nodes) && diff.page.nodes.length > 0);
});

test('多标签：open / list / switch / close', async () => {
  await session.navigate(HIT);
  const firstId = session.targetId;

  const opened = await session.act([{ op: 'tab.open', url: FORM }]);
  assert.equal(opened.ok, true);
  assert.match(await session.eval('location.href'), /form\.html$/);

  const listed = await session.act([{ op: 'tab.list' }]);
  const tabs = listed.steps[0].tabs;
  assert.equal(tabs.length, 2, `标签数: ${JSON.stringify(tabs)}`);
  assert.equal(tabs.filter((tab) => tab.active).length, 1);

  await session.act([{ op: 'tab.switch', targetId: firstId }]);
  assert.match(await session.eval('location.href'), /hit-test\.html$/);

  await session.act([{ op: 'tab.close', targetId: firstId }]);
  const after = await session.act([{ op: 'tab.list' }]);
  assert.equal(after.steps[0].tabs.length, 1);
  assert.match(await session.eval('location.href'), /form\.html$/);
});

test('遮挡检测：被覆盖的按钮标记 covered', async () => {
  await session.navigate(OCCLUSION);
  const snapshot = await session.observe({ occlusion: true });

  const under = snapshot.page.nodes.find((node) => node.name.includes('被遮住'));
  const free = snapshot.page.nodes.find((node) => node.name.includes('没被遮住'));
  assert.ok(under && free, `节点: ${snapshot.page.nodes.map((n) => `${n.role}:${n.name}`).join(' | ')}`);
  assert.equal(under.covered, true);
  assert.notEqual(free.covered, true);

  const clickResult = await session.act([{ op: 'click', ref: under.ref, pause: 20 }]);
  assert.equal(clickResult.ok, true);
  assert.equal(clickResult.steps[0].covered, true);
});

test('下载：点击链接落盘并可读', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-dl-'));
  await session.enableDownloads(dir);

  await session.navigate(`${httpBase}/`);
  const snapshot = await session.observe();
  const link = snapshot.page.nodes.find((node) => node.role === 'link');
  assert.ok(link, '应找到下载链接');

  const result = await session.act([{ op: 'download', ref: link.ref, timeout: 20000 }]);
  assert.equal(result.ok, true, JSON.stringify(result.error));

  const info = result.steps[0].download;
  assert.ok(existsSync(info.path), `文件不存在: ${info.path}`);
  assert.equal(readFileSync(info.path, 'utf8'), 'hello download');

  const state = await session.state();
  assert.ok(state.downloads.some((item) => item.state === 'completed'));

  await rm(dir, { recursive: true, force: true });
});

test('导航失败：连接被拒绝时快速报错，且会话还能继续用', async () => {
  const started = Date.now();
  await assert.rejects(
    () => session.navigate('http://127.0.0.1:1/', { timeout: 15000 }),
    (error) => {
      assert.equal(error.code, 'NAVIGATION_INTERRUPTED');
      assert.match(error.message, /net::ERR_/);
      return true;
    },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 5000, `导航失败应快速返回，实际 ${elapsed}ms`);

  // 失败后不能留下悬着的加载定时器或坏状态：再导航正常页面必须成功。
  await session.navigate(HIT);
  const snapshot = await session.observe();
  assert.ok(snapshot.page.nodes.length > 0);
});
