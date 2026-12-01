/**
 * 小工具：单调时钟、精确睡眠、统计、ID。
 * 刻意零依赖——Node 24 自带 fetch / WebSocket。
 */

/** 单调微秒时钟（不受系统时间调整影响）。 */
export function nowUs() {
  return Number(process.hrtime.bigint() / 1000n);
}

/** 毫秒级 sleep（粗调度）。 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * 睡到指定的单调微秒时刻。
 * 先粗睡，最后 1.2ms 忙等——Node 定时器在 Windows 上仍有抖动，
 * 忙等能把最后一段压到亚毫秒级。仅用于我们自己的动作排程。
 */
export async function sleepUntilUs(targetUs) {
  let remainingUs = targetUs - nowUs();
  while (remainingUs > 1200) {
    await sleep(Math.min(remainingUs / 1000 - 1, 20));
    remainingUs = targetUs - nowUs();
  }
  while (nowUs() < targetUs) {
    // 自旋收尾
  }
}

export function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** 生成短 ID，如 s_3f9c2a。 */
export function shortId(prefix = '') {
  const hex = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
  return prefix ? `${prefix}_${hex}` : hex;
}

/** 描述性统计；空数组返回 null 字段。 */
export function describeStats(values) {
  if (!values.length) return { count: 0, mean: null, p50: null, p95: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q) => sorted[clamp(Math.round((sorted.length - 1) * q), 0, sorted.length - 1)];
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    mean: round(sum / sorted.length),
    p50: round(pick(0.5)),
    p95: round(pick(0.95)),
    max: round(pick(1)),
  };
}

function round(v) {
  return Math.round(v * 1000) / 1000;
}

/** 读取 JSON 文件；不存在返回 fallback。 */
export async function readJson(path, fallback = undefined) {
  const { readFile } = await import('node:fs/promises');
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

export async function writeJson(path, value) {
  const { writeFile, mkdir } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
