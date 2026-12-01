import test from 'node:test';
import assert from 'node:assert/strict';
import { planMove, planType, fittsDuration, mulberry32 } from '../src/human.js';

test('planMove：同一 seed 完全可复现', () => {
  const a = planMove({ from: [10, 10], to: [500, 300], seed: 42 });
  const b = planMove({ from: [10, 10], to: [500, 300], seed: 42 });
  assert.deepEqual(a.points, b.points);
  assert.equal(a.durationMs, b.durationMs);
});

test('planMove：端点精确、点数与时长相符', () => {
  const plan = planMove({ from: [10, 10], to: [500, 300], seed: 7 });
  assert.deepEqual(plan.points[0], [10, 10]);
  assert.deepEqual(plan.points.at(-1), [500, 300]);
  assert.ok(plan.points.length >= 6 && plan.points.length <= 240);
  assert.ok(plan.durationMs >= 60 && plan.durationMs <= 2000);
  assert.equal(plan.intervalsMs.length, plan.points.length);
});

test('planMove：不同 seed 产生不同轨迹（但不是乱飞）', () => {
  const a = planMove({ from: [0, 0], to: [400, 0], seed: 1 });
  const b = planMove({ from: [0, 0], to: [400, 0], seed: 2 });
  assert.notDeepEqual(a.points, b.points);
  for (const point of [...a.points, ...b.points]) {
    assert.ok(point[1] > -200 && point[1] < 200, '轨迹不应远离端点');
  }
});

test('linear 曲线单调推进', () => {
  const plan = planMove({ from: [0, 0], to: [100, 0], seed: 3, curve: 'linear', durationMs: 200 });
  for (let i = 1; i < plan.points.length; i += 1) {
    assert.ok(plan.points[i][0] >= plan.points[i - 1][0] - 1, 'linear 不应回落');
  }
});

test('planMove：间隔非均匀，总和等于时长', () => {
  const plan = planMove({ from: [10, 10], to: [600, 400], seed: 11 });
  const deltas = plan.intervalsMs.slice(1);
  assert.equal(plan.intervalsMs[0], 0);
  assert.ok(deltas.every((d) => d > 0));
  const distinct = new Set(deltas.map((d) => d.toFixed(2))).size / deltas.length;
  assert.ok(distinct > 0.6, `dt 应明显不均匀，实际不同值占比 ${distinct.toFixed(2)}`);
  const sum = plan.intervalsMs.reduce((acc, d) => acc + d, 0);
  assert.ok(Math.abs(sum - plan.durationMs) < 0.05);
});

test('planMove：长距离过冲后再修正，落点仍精确', () => {
  const plan = planMove({ from: [100, 100], to: [700, 500], seed: 1, bounds: [1280, 800] });
  assert.ok(plan.overshoot, '该 seed 应在长距离上过冲');
  assert.ok(plan.overshoot.amplitude > 0 && plan.overshoot.amplitude <= 6);
  assert.ok(plan.overshoot.correctionPoints >= 2);
  assert.deepEqual(plan.points.at(-1), [700, 500]);
  assert.ok(plan.points.some((p) => p[0] > 700.01 && p[1] > 500.01), '轨迹应越过终点');
});

test('planMove：overshoot:false / linear 不过冲，过冲点不出视口', () => {
  const plain = planMove({ from: [0, 0], to: [800, 0], seed: 1, overshoot: false });
  const linear = planMove({ from: [0, 0], to: [800, 0], seed: 1, curve: 'linear' });
  assert.equal(plain.overshoot, undefined);
  assert.equal(linear.overshoot, undefined);

  const edge = planMove({ from: [600, 400], to: [1275, 400], seed: 1, bounds: [1280, 800] });
  assert.ok(edge.overshoot, '靠近右边缘也应过冲');
  for (const [x, y] of edge.points) {
    assert.ok(x >= 0 && x <= 1280 && y >= 0 && y <= 800, `坐标越界: ${x},${y}`);
  }
});

test('fittsDuration：距离越远越慢、有上下界', () => {
  assert.ok(fittsDuration(500) > fittsDuration(50));
  assert.ok(fittsDuration(0) >= 140);
  assert.ok(fittsDuration(10000) <= 720);
});

test('planType：可复现、延迟在界内、字符数一致', () => {
  const a = planType({ text: 'hello world', seed: 9 });
  const b = planType({ text: 'hello world', seed: 9 });
  assert.deepEqual(a, b);
  assert.equal(a.length, 'hello world'.length);
  for (const item of a) {
    assert.ok(item.delayMs >= 35 && item.delayMs <= 1000);
  }
});

test('mulberry32：同 seed 同序列、值域 [0,1)', () => {
  const r1 = mulberry32(123);
  const r2 = mulberry32(123);
  for (let i = 0; i < 100; i += 1) {
    const value = r1();
    assert.equal(value, r2());
    assert.ok(value >= 0 && value < 1);
  }
});
