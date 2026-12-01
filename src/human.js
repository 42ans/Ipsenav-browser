/**
 * 拟人轨迹与时序模型。
 *
 * 这里只负责"生成计划"（纯函数，可复现），真正按时刻发送在 actions.js。
 * 所有随机都走种子，保证同一 seed 得到同一条轨迹——调试与回放依赖这一点。
 */

import { clamp, lerp } from './util.js';

/** mulberry32：小巧、够用的可复现 PRNG。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 标准正态（Box–Muller）。 */
function gaussian(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * Fitts 近似：距离越远越慢，目标越宽越快。
 * 参数是经验值，不追求论文精度，只要求"像人"且稳定。
 */
export function fittsDuration(distance, targetWidth = 24) {
  const index = Math.log2(1 + Math.max(distance, 1) / Math.max(targetWidth, 1));
  return clamp(90 + 110 * index, 140, 720);
}

/**
 * 规划一段鼠标轨迹。
 *
 * 人是"先冲后修"的：长距离移动常会越过目标，再用一两次小修正落点；
 * 每一步的间隔也不是均匀的，有加速/减速与偶发停顿。这两点都会被页面侧
 * 的 `mousemove` 时间差看见，所以在这一层生成，而不是发送时拍平。
 *
 * @param {object} options
 * @param {[number, number]} options.from 起点（CSS 像素）
 * @param {[number, number]} options.to 终点
 * @param {number} [options.seed] 随机种子
 * @param {number} [options.durationMs] 总时长；缺省按 Fitts 估算（含修正段）
 * @param {'human'|'linear'} [options.curve] 轨迹形状
 * @param {boolean} [options.overshoot] 是否允许过冲修正（默认允许；仅 human 曲线）
 * @param {[number, number]} [options.bounds] 视口宽高，用于把过冲点夹在页面内
 * @returns {{points: [number, number][], durationMs: number, intervalsMs: number[], seed: number, overshoot?: {amplitude: number, correctionPoints: number}}}
 *   `intervalsMs[i]` 是第 i-1 → i 个点的间隔（`intervalsMs[0] = 0`），总和等于 `durationMs`。
 */
export function planMove({ from, to, seed = 1, durationMs, curve = 'human', overshoot = true, bounds }) {
  const rng = mulberry32(seed);
  const [x0, y0] = from;
  const [x1, y1] = to;
  const distance = Math.hypot(x1 - x0, y1 - y0);

  const base = durationMs ?? fittsDuration(distance);
  const duration = clamp(base * (0.9 + rng() * 0.2), 60, 2000);

  const count = clamp(Math.round(duration / 16.7), 6, 240);

  // 过冲只发生在"够不着"的距离上：短距离人类基本一次到位。
  const wantOvershoot =
    overshoot !== false && curve === 'human' && distance >= 90 && rng() < (distance >= 200 ? 0.45 : 0.25);

  let points;
  let info = null;

  if (wantOvershoot) {
    const amp = clamp(1 + rng() * 4.5, 0.8, 6);
    const lateral = (rng() * 2 - 1) * 1.2;
    const ux = (x1 - x0) / distance;
    const uy = (y1 - y0) / distance;
    let overX = x1 + ux * amp - uy * lateral;
    let overY = y1 + uy * amp + ux * lateral;
    if (Array.isArray(bounds) && bounds.length === 2) {
      // 过冲点不出视口，否则 CDP 会发出边界外的坐标。
      overX = clamp(overX, 1, Math.max(1, bounds[0] - 1));
      overY = clamp(overY, 1, Math.max(1, bounds[1] - 1));
    }

    const mainCount = clamp(Math.round(count * 0.82), 4, 220);
    const correction = buildPath({ from: [overX, overY], to: [x1, y1], rng, count: clamp(count - mainCount + 1, 3, 5), curve: 'linear' });
    points = buildPath({ from: [x0, y0], to: [overX, overY], rng, count: mainCount, curve }).concat(correction.slice(1));
    info = { amplitude: round2(amp), correctionPoints: correction.length - 1 };
  } else {
    points = buildPath({ from: [x0, y0], to: [x1, y1], rng, count, curve });
  }

  points[0] = [round2(x0), round2(y0)];
  points[points.length - 1] = [round2(x1), round2(y1)];

  const intervalsMs = distributeIntervals(rng, points.length, duration);
  return { points, durationMs: round2(duration), intervalsMs, seed, ...(info ? { overshoot: info } : {}) };
}

/** 三次贝塞尔 + 端点归零抖动；首尾点精确落在 from / to。 */
function buildPath({ from, to, rng, count, curve }) {
  const [x0, y0] = from;
  const [x1, y1] = to;

  // 垂直方向上的轻微弧度：人类不会走完美直线，但也不会夸张地拱起。
  const nx = -(y1 - y0);
  const ny = x1 - x0;
  const norm = Math.hypot(nx, ny) || 1;
  const bow = (rng() * 2 - 1) * Math.hypot(x1 - x0, y1 - y0) * 0.12;
  const bow2 = (rng() * 2 - 1) * Math.hypot(x1 - x0, y1 - y0) * 0.06;

  const c1x = lerp(x0, x1, 0.3) + (nx / norm) * bow;
  const c1y = lerp(y0, y1, 0.3) + (ny / norm) * bow;
  const c2x = lerp(x0, x1, 0.7) + (nx / norm) * bow2;
  const c2y = lerp(y0, y1, 0.7) + (ny / norm) * bow2;

  const jitterSigma = 0.45;
  const points = [];
  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 1 : i / (count - 1);
    const e = curve === 'linear' ? t : easeInOutCubic(t);
    const u = 1 - e;

    const bx = u * u * u * x0 + 3 * u * u * e * c1x + 3 * u * e * e * c2x + e * e * e * x1;
    const by = u * u * u * y0 + 3 * u * u * e * c1y + 3 * u * e * e * c2y + e * e * e * y1;

    // 端点抖动归零，保证"点得准"；中段允许亚像素漂移。
    const envelope = Math.sin(Math.PI * t);
    const jx = i === count - 1 ? 0 : gaussian(rng) * jitterSigma * envelope;
    const jy = i === count - 1 ? 0 : gaussian(rng) * jitterSigma * envelope;

    points.push([round2(bx + jx), round2(by + jy)]);
  }

  points[0] = [round2(x0), round2(y0)];
  points[points.length - 1] = [round2(x1), round2(y1)];
  return points;
}

/**
 * 非均匀步进：对数正态抖动 + 偶发微停顿，总和精确等于 durationMs。
 * 均匀的 16.7ms 是机器特征——页面侧的 `mousemove` 时间差一眼就能看出来。
 */
function distributeIntervals(rng, pointCount, totalMs) {
  if (pointCount <= 1) return [0];

  const n = pointCount - 1;
  const weights = [];
  for (let i = 0; i < n; i += 1) {
    weights.push(clamp(Math.exp(gaussian(rng) * 0.28), 0.55, 1.9));
  }

  // 一条轨迹里最多一次犹豫：权重压到 1.8 倍，避免出现"卡住"的假象。
  if (rng() < 0.3) {
    const at = 1 + Math.floor(rng() * Math.max(1, n - 2));
    weights[Math.min(at, n - 1)] *= 1.8;
  }

  const sum = weights.reduce((acc, w) => acc + w, 0);
  const scale = totalMs / sum;
  const intervals = [0];
  let running = 0;
  for (let i = 0; i < n; i += 1) {
    const delta = i === n - 1 ? round2(totalMs - running) : round2(weights[i] * scale);
    running = round2(running + delta);
    intervals.push(delta);
  }
  return intervals;
}

/**
 * 规划逐字输入节奏。
 * 默认 45 WPM 左右，带 lognormal 抖动，长文本里偶尔插入思考停顿。
 */
export function planType({ text, seed = 1, wpm = 45 }) {
  const rng = mulberry32(seed);
  const chars = [...text];
  const baseMs = 60000 / (Math.max(wpm, 5) * 5); // 5 字符 ≈ 1 词
  const plan = [];
  for (let i = 0; i < chars.length; i += 1) {
    const noise = Math.exp(gaussian(rng) * 0.28);
    let delay = clamp(baseMs * noise, 35, 600);
    if (i > 0 && i % 17 === 0 && rng() < 0.6) delay += 120 + rng() * 380;
    plan.push({ char: chars[i], delayMs: round2(delay) });
  }
  return plan;
}

/** 点击前的短停——人不会移到位置后立刻按下。 */
export function clickPause(seed = 1) {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  return round2(45 + rng() * 95);
}

/** 两次点击之间的间隔。 */
export function betweenClicks(seed = 1) {
  const rng = mulberry32(seed ^ 0x85ebca6b);
  return round2(140 + rng() * 260);
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
