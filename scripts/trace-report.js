/**
 * 痕迹体检：把"页面能观测到的输入事件"抓下来，逐项和人类特征对照。
 *
 *   node scripts/trace-report.js                 # 只测 T0（CDP 注入）
 *   node scripts/trace-report.js --human 10      # 开有头窗口，操作员真实操作 10 秒，再对比
 *   node scripts/trace-report.js --json          # 原始数据
 *
 * 为什么只采集"页面能看到的"：任何检测脚本能用的素材也就这些。
 * 结论会写进 docs/mvp.md 的"痕迹体检"一节；这是 D1 的测量部分，不预设结论。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { Session } from '../src/session.js';
import { automationFlagActive } from '../src/chrome.js';
import { FIXTURES_DIR, OUT_DIR } from '../src/paths.js';
import { describeStats, sleep, writeJson } from '../src/util.js';

const PROBE = pathToFileURL(path.join(FIXTURES_DIR, 'trace-probe.html')).href;

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : (args[index + 1] ?? true);
};
const humanSeconds = args.includes('--human') ? Number(opt('--human', 10)) : 0;
const asJson = args.includes('--json');

const session = await Session.open({ mode: humanSeconds ? 'visible' : undefined });
try {
  await session.navigate(PROBE);

  await session.eval('window.__resetTrace()');
  if (humanSeconds) {
    process.stdout.write(`\n开了一个有头窗口。请在 ${humanSeconds} 秒内自然地：点按钮、移动几下、\n`);
    process.stdout.write('在输入框里打几个字、再点一下按钮。然后不要动，等它自己结束。\n\n');
    await sleep(humanSeconds * 1000);
  } else {
    // 用 Ipsenav 的标准动作做一遍"人类会做的事"：移动 → 停 → 按下 → 抬起 → 聚焦输入 → 打字。
    const snapshot = await session.observe();
    const button = snapshot.page.nodes.find((node) => node.role === 'button');
    const textbox = snapshot.page.nodes.find((node) => node.role === 'textbox');
    await session.act([
      { op: 'mouse.move', to: [button.box[0] + button.box[2] / 2, button.box[1] + button.box[3] / 2], duration: 520 },
      { op: 'delay', ms: 90 },
      { op: 'mouse.down' },
      { op: 'delay', ms: 70 },
      { op: 'mouse.up' },
      { op: 'click', ref: textbox.ref },
      { op: 'key.text', text: 'abc', wpm: 60 },
    ]);
  }

  const probe = await session.eval('window.__probe()');
  const report = analyze(probe, { human: Boolean(humanSeconds) });

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    printReport(report, humanSeconds);
  }

  await mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, humanSeconds ? 'trace-report-human.json' : 'trace-report-t0.json');
  await writeJson(file, report);
  process.stdout.write(`\n原始数据: ${file}\n`);
} finally {
  await session.close();
}

/** 把一次探针的结果折叠成可判定的指标。 */
function analyze(probe, { human }) {
  const trace = probe.trace ?? [];
  const moves = trace.filter((event) => event.type === 'pointermove');
  const rawUpdates = trace.filter((event) => event.type === 'pointerrawupdate');
  const downs = trace.filter((event) => event.type === 'pointerdown');
  const keys = trace.filter((event) => event.type === 'keydown');

  const dts = [];
  for (let i = 1; i < moves.length; i += 1) {
    const dt = moves[i].timeStamp - moves[i - 1].timeStamp;
    if (Number.isFinite(dt) && dt >= 0) dts.push(round(dt));
  }

  const offsets = trace
    .filter((event) => Number.isFinite(event.timeStamp) && Number.isFinite(event.now))
    .map((event) => event.timeStamp - event.now);

  const pathLength = movePathLength(moves);
  const first = moves[0];
  const last = moves.at(-1);
  const travelled = first && last ? Math.hypot(last.clientX - first.clientX, last.clientY - first.clientY) : 0;
  const movementSum = moves.reduce((acc, event) => acc + (event.movementX ?? 0), 0);
  const clientDelta = first && last ? last.clientX - first.clientX : 0;
  const screenDelta = first && last && first.screenX !== null ? last.screenX - first.screenX : null;
  const coalescedTotal = moves.reduce((acc, event) => acc + (event.coalesced ?? 0), 0);
  const coalescedNonEmpty = moves.filter((event) => (event.coalesced ?? 0) > 0).length;
  const trustedCount = trace.filter((event) => event.isTrusted).length;

  const distinctDt = new Set(dts.map((value) => Math.round(value)));
  const distinctRatio = dts.length ? distinctDt.size / dts.length : 0;

  return {
    mode: human ? 'human' : 't0-cdp',
    capturedAt: new Date().toISOString(),
    viewport: probe.viewport,
    screen: probe.screen,
    environment: {
      hasFocus: probe.focus,
      visibility: probe.visibility,
      webdriver: probe.webdriver,
      automationFlag: automationFlagActive(),
      hasPointerRawUpdate: probe.hasPointerRawUpdate,
      hasCoalesced: probe.hasCoalesced,
    },
    counts: {
      events: trace.length,
      pointermove: moves.length,
      pointerrawupdate: rawUpdates.length,
      pointerdown: downs.length,
      keydown: keys.length,
      types: countTypes(trace),
    },
    metrics: {
      trustedRatio: trace.length ? round(trustedCount / trace.length) : null,
      moveDtMs: describeStats(dts),
      distinctDtCount: distinctDt.size,
      distinctDtRatio: round(distinctRatio),
      pathLengthPx: Math.round(pathLength),
      straightDistancePx: Math.round(travelled),
      movesPer100px: pathLength > 0 ? round((moves.length / pathLength) * 100) : null,
      movementXSum: round(movementSum),
      clientXDelta: round(clientDelta),
      screenXDelta: screenDelta === null ? null : round(screenDelta),
      coalescedTotal,
      coalescedNonEmpty,
      timestampOffsetMs: describeStats(offsets.map(round)),
    },
    checks: checks({
      trustedRatio: trace.length ? trustedCount / trace.length : 0,
      rawUpdates: rawUpdates.length,
      coalescedNonEmpty,
      distinctRatio,
      movementSum,
      clientDelta,
      screenDelta,
      offsets,
      webdriver: probe.webdriver,
      hasFocus: probe.focus,
      moveCount: moves.length,
    }),
  };
}

function checks(input) {
  const result = [];
  const add = (name, value, verdict, note) => result.push({ name, value, verdict, note });

  add('isTrusted 比例', pct(input.trustedRatio), input.trustedRatio === 1 ? 'pass' : 'fail', '合成事件是否被浏览器视为可信');
  add('pointerrawupdate 次数', String(input.rawUpdates), input.rawUpdates > 0 ? 'pass' : 'gap', '人类移动通常会产生原始指针更新');
  add('有 coalesced 事件的移动数', String(input.coalescedNonEmpty), input.coalescedNonEmpty > 0 ? 'pass' : 'gap', '真实高频移动会被合并成 coalesced 事件');
  add('dt 离散度（不同值/样本）', `${input.distinctRatio.toFixed(2)}`, input.distinctRatio > 0.5 ? 'pass' : 'note', '越均匀越像机器');
  add(
    'movementX 累计 vs 位移',
    `${round(input.movementSum)} / ${round(input.clientDelta)}`,
    Math.abs(input.movementSum - input.clientDelta) <= 2 ? 'pass' : 'fail',
    '浏览器自己算的增量应等于位移',
  );
  add(
    'screenX 增量 vs clientX 增量',
    input.screenDelta === null ? 'n/a' : `${round(input.screenDelta)} / ${round(input.clientDelta)}`,
    input.screenDelta === null || Math.abs(input.screenDelta - input.clientDelta) <= 2 ? 'pass' : 'fail',
    '屏幕坐标应随页面坐标同步变化',
  );
  const offsetSpread = input.offsets.length ? Math.max(...input.offsets) - Math.min(...input.offsets) : 0;
  add('timeStamp 与 performance.now 偏移抖动', `${round(offsetSpread)}ms`, offsetSpread < 3 ? 'pass' : 'note', '时间线是否自洽');
  add('navigator.webdriver', String(input.webdriver), input.webdriver === false ? 'pass' : 'fail', '自动化标志位（关掉 AutomationControlled 后应为 false）');
  add('document.hasFocus()', String(input.hasFocus), input.hasFocus ? 'pass' : 'note', '无头会话没有真实窗口焦点');
  add('pointermove 样本数', String(input.moveCount), input.moveCount >= 8 ? 'pass' : 'note', '样本太少则统计不可信');
  return result;
}

function printReport(report, humanSeconds) {
  const title = report.mode === 'human' ? '痕迹体检（人类录制）' : '痕迹体检（T0 / CDP 注入）';
  process.stdout.write(`\n=== ${title} ===\n`);
  process.stdout.write(
    `环境: hasFocus=${report.environment.hasFocus} visibility=${report.environment.visibility} ` +
      `webdriver=${report.environment.webdriver} automationFlag=${report.environment.automationFlag ? 'on' : 'off'}\n`,
  );
  process.stdout.write(
    `样本: ${report.counts.events} 事件 / ${report.counts.pointermove} 次 pointermove / ` +
      `${report.counts.pointerdown} 次 pointerdown / ${report.counts.keydown} 次 keydown\n\n`,
  );

  for (const check of report.checks) {
    const mark = check.verdict === 'pass' ? '✓' : check.verdict === 'fail' ? '✗' : '·';
    process.stdout.write(`${mark} ${check.name.padEnd(30)} ${String(check.value).padEnd(16)} ${check.note}\n`);
  }

  const dt = report.metrics.moveDtMs;
  process.stdout.write(
    `\n移动间隔 dt: p50=${dt.p50}ms p95=${dt.p95}ms max=${dt.max}ms；` +
      `路径 ${report.metrics.pathLengthPx}px / 直线 ${report.metrics.straightDistancePx}px；` +
      `密度 ${report.metrics.movesPer100px}/100px\n`,
  );
  if (!humanSeconds) {
    process.stdout.write('提示：加 --human 20 可以录一段真人操作做对照。\n');
  }
}

function movePathLength(moves) {
  let total = 0;
  for (let i = 1; i < moves.length; i += 1) {
    total += Math.hypot(moves[i].clientX - moves[i - 1].clientX, moves[i].clientY - moves[i - 1].clientY);
  }
  return total;
}

function countTypes(trace) {
  const types = {};
  for (const event of trace) types[event.type] = (types[event.type] ?? 0) + 1;
  return types;
}

function pct(value) {
  return `${round(value * 100)}%`;
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}
