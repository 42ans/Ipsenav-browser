import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Session } from '../src/session.js';
import { probeOcr } from '../src/ocr.js';
import { FIXTURES_DIR } from '../src/paths.js';

const CANVAS = pathToFileURL(path.join(FIXTURES_DIR, 'canvas.html')).href;

let session;
let available = false;

test.before(async () => {
  const probe = await probeOcr();
  // 画布夹具是中文；托管的英文 Windows 运行器没有中文 OCR 语言包，只跳过依赖它的用例。
  available = probe.available && probe.engine === 'windows' && probe.languages.includes('zh-Hans-CN');
  if (available) session = await Session.open({ headless: true });
});

test.after(async () => {
  await session?.close();
});

test('Windows OCR 可用（本机语言包）', { skip: process.platform !== 'win32' }, async () => {
  const probe = await probeOcr();
  assert.equal(probe.engine, 'windows');
  assert.ok(probe.available, JSON.stringify(probe));
  assert.ok(Array.isArray(probe.languages) && probe.languages.length > 0, JSON.stringify(probe.languages));
});

test('OCR：读取画布上的文字与坐标', async (t) => {
  if (!available) return t.skip('没有可用的 Windows OCR 中文语言包');
  await session.navigate(CANVAS);
  const result = await session.observe({ level: 'ocr' });
  assert.equal(result.level, 'ocr');
  assert.equal(result.engine, 'windows');
  const texts = result.lines.map((line) => line.text);
  assert.ok(texts.some((text) => text.includes('开始')), JSON.stringify(texts));
  assert.ok(texts.some((text) => text.includes('设置')), JSON.stringify(texts));

  const start = result.lines.find((line) => line.text.includes('开始'));
  assert.ok(start.box[0] >= 0 && start.box[1] >= 0);
  assert.ok(start.box[0] + start.box[2] <= result.viewport.w);
  assert.ok(start.box[1] + start.box[3] <= result.viewport.h);
  assert.equal(start.point.length, 2);
});

test('OCR：focus 无 DOM 命中时返回 ocrMatches，并能按 ref 点击', async (t) => {
  if (!available) return t.skip('没有可用的 Windows OCR 中文语言包');
  await session.navigate(CANVAS);
  const result = await session.observe({ focus: { text: '开始' }, ocr: true });
  assert.equal(result.page.total, 0);
  assert.ok(Array.isArray(result.ocrMatches) && result.ocrMatches.length >= 1, JSON.stringify(result.ocrMatches));
  assert.equal(result.ocrMatches[0].ref, 'o1');

  const clicked = await session.act([{ op: 'click', ref: 'o1', pause: 30 }]);
  assert.equal(clicked.ok, true, JSON.stringify(clicked.error));
  assert.equal(await session.eval('window.__clicked'), '开始');
});

test('OCR：同一区域第二次走缓存，结果一致', async (t) => {
  if (!available) return t.skip('没有可用的 Windows OCR 中文语言包');
  await session.navigate(CANVAS);
  const first = await session.observe({ level: 'ocr' });
  const second = await session.observe({ level: 'ocr' });
  assert.equal(second.lines.length, first.lines.length);
  assert.deepEqual(
    second.lines.map((line) => line.text),
    first.lines.map((line) => line.text),
  );
});
