/**
 * 动作序列执行器。
 *
 * 一条序列按时间轴跑完：每个事件有"计划时刻"，实际发送后记录偏差。
 * 这是 Ipsenav 与"一次调用一次往返"的工具集最本质的区别，也是可量化的验收点。
 */

import { IpsenavError, Codes, normalizeError } from './errors.js';
import { planMove, planType } from './human.js';
import { resolveTarget } from './targets.js';
import { getSecret } from './vault.js';
import { clamp, describeStats, nowUs, sleep, sleepUntilUs } from './util.js';

/**
 * @param {import('./session.js').Session} session
 * @param {object[]} steps
 * @param {{stopOnError?: boolean, seed?: number, checkpoint?: 'step'|'none'|number}} [options]
 */
export async function runSteps(session, steps, options = {}) {
  const { stopOnError = true, seed = 1, checkpoint = 'step' } = options;
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'steps 必须是非空数组');
  }

  // 原生对话框会阻塞页面：除非第一步就是处理对话框，否则直接给出结构化错误。
  if (session.pendingDialog && steps[0]?.op !== 'dialog') {
    return {
      ok: false,
      executed: 0,
      steps: [],
      error: {
        ok: false,
        code: Codes.DIALOG_BLOCKING,
        step: 0,
        message: `页面被 ${session.pendingDialog.type} 对话框阻塞：${session.pendingDialog.message}`,
        recoverable: true,
      },
      durationMs: 0,
      timing: { events: 0, deviationMs: describeStats([]) },
    };
  }

  const startedAt = nowUs();
  const results = [];
  const warnings = [];
  const timing = { planned: [], actual: [], deviation: [] };
  let executed = 0;

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    const stepSeed = (seed + index * 7919) >>> 0;
    const stepStartedAt = nowUs();

    try {
      const stepTiming = { planned: [], actual: [], deviation: [] };
      const detail = await runOne(session, step, stepSeed, stepTiming);
      timing.planned.push(...stepTiming.planned);
      timing.actual.push(...stepTiming.actual);
      timing.deviation.push(...stepTiming.deviation);
      results.push({
        index,
        op: step.op,
        ok: true,
        startedAt: stepStartedAt,
        endedAt: nowUs(),
        ...(stepTiming.deviation.length ? { timing: summarizeTiming(stepTiming) } : {}),
        ...detail,
      });
      executed += 1;
    } catch (error) {
      const normalized = normalizeError(mapError(session, error), index);
      results.push({ index, op: step.op, ok: false, error: normalized });
      if (stopOnError) {
        return {
          ok: false,
          executed,
          steps: results,
          error: normalized,
          durationMs: round3((nowUs() - startedAt) / 1000),
          timing: summarizeTiming(timing),
          ...(warnings.length ? { warnings } : {}),
        };
      }
    }

    if (checkpoint !== 'none' && shouldCheckpoint(checkpoint, index)) {
      const check = await session.checkpointSafe();
      results[results.length - 1].checkpoint = check;
      // 焦点丢了不一定是错误（headless 下也常见），但必须如实告诉调用方。
      if (check && check.focused === false && !warnings.includes(Codes.FOCUS_LOST)) {
        warnings.push(Codes.FOCUS_LOST);
      }
    }
  }

  return {
    ok: results.every((r) => r.ok),
    executed,
    steps: results,
    durationMs: round3((nowUs() - startedAt) / 1000),
    timing: summarizeTiming(timing),
    ...(warnings.length ? { warnings } : {}),
  };
}

/**
 * 把"执行期间页面正在导航"导致的求值异常升级成契约里的 NAVIGATION_INTERRUPTED，
 * 让调用方知道该等加载而不是修表达式。
 */
function mapError(session, error) {
  if (error instanceof IpsenavError && error.code === Codes.EVAL_ERROR && session.loading) {
    return new IpsenavError(Codes.NAVIGATION_INTERRUPTED, `导航打断了动作：${error.message}`);
  }
  return error;
}

function shouldCheckpoint(checkpoint, index) {
  if (checkpoint === 'step') return true;
  if (typeof checkpoint === 'number') return checkpoint > 0 && (index + 1) % checkpoint === 0;
  return false;
}

async function runOne(session, step, seed, timing) {
  switch (step.op) {
    case 'mouse.move':
      return mouseMove(session, step, seed, timing);
    case 'mouse.down':
      session.input.mouseDownFast(step.button ?? 'left');
      await flushGuarded(session);
      return {};
    case 'mouse.up':
      session.input.mouseUpFast(step.button ?? 'left');
      await flushGuarded(session);
      return {};
    case 'mouse.wheel':
      return wheel(session, step);
    case 'key.text':
      return typeText(session, step, seed, timing);
    case 'key.down':
      await session.input.keyDown(step.code ?? step.key);
      return {};
    case 'key.up':
      await session.input.keyUp(step.code ?? step.key);
      return {};
    case 'navigate':
      await session.navigate(step.url, { waitUntil: step.waitUntil, timeout: step.timeout });
      return { url: step.url };
    case 'reload':
      return { url: (await session.reload({ waitUntil: step.waitUntil, timeout: step.timeout })).url };
    case 'back':
      return { history: await session.goBack({ waitUntil: step.waitUntil, timeout: step.timeout }) };
    case 'forward':
      return { history: await session.goForward({ waitUntil: step.waitUntil, timeout: step.timeout }) };
    case 'viewport.set':
      return { viewport: await session.setViewport(step) };
    case 'waitFor':
      return { waited: await session.waitFor(step) };
    case 'delay':
      await sleep(step.ms ?? 0);
      return {};
    case 'eval':
      return {
        value: await session.eval(step.expression, {
          awaitPromise: step.awaitPromise ?? false,
          world: step.world ?? 'main',
          frameId: step.frameId,
          timeoutMs: step.timeoutMs,
        }),
      };
    case 'dialog':
      return { dialog: await session.handleDialog({ accept: step.accept ?? true, promptText: step.promptText }) };
    case 'upload':
      return { upload: await session.uploadFiles({ ref: step.ref, selector: step.selector }, step.files ?? [step.file]) };
    case 'tab.list':
      return { tabs: await session.listTabs() };
    case 'tab.open':
      return { tab: await session.openTab(step.url) };
    case 'tab.switch':
      return { tab: await session.switchTab(step.targetId) };
    case 'tab.close':
      return { tab: await session.closeTab(step.targetId) };
    case 'frame.list': {
      const frames = await session.listFrames();
      const result = { frames };
      // Page.getFrameTree 只给当前 target 能看到的 frame；OOPIF 不会出现，
      // 只留下一个 about:blank 探针。明确告诉调用方，别在原地反复 frame.select。
      const domFrames = await session.eval('document.querySelectorAll("iframe").length').catch(() => 0);
      const real = frames.filter((frame) => !frame.main && frame.url && frame.url !== 'about:blank');
      if (domFrames > 0 && real.length === 0) {
        result.hint = `DOM 里有 ${domFrames} 个 iframe，但 frame.list 没有可用的跨域 frame（可能只有 about:blank 探针）：组件在 OOPIF/封闭 shadow root 里；用 ipsenav_screenshot 量视口坐标，再 act {op:"click",point:[x,y]}`;
      }
      return result;
    }
    case 'frame.select':
      return { frame: await session.selectFrame(step.frameId) };
    case 'script.add':
      return { script: await session.addInitScript(step.source, { worldName: step.worldName, runImmediately: step.runImmediately }) };
    case 'script.remove':
      return { script: await session.removeInitScript(step.identifier) };
    case 'script.list':
      return { scripts: session.listInitScripts() };
    case 'locate':
      return locate(session, step);
    case 'assert':
      return assertStep(session, step);
    case 'devtools':
      return session.devtools(step);
    case 'moveTo':
      return moveTo(session, step, seed, timing);
    case 'clickAndWait':
      return clickAndWait(session, step, seed, timing);
    case 'runUntil':
      return runUntil(session, step, seed);
    case 'waitForStable':
      return waitForStable(session, step);
    case 'download': {
      if (step.ref || step.point) {
        await click(session, { ...step, op: 'click' }, seed, timing);
      }
      return { download: await session.waitForDownload({ timeout: step.timeout ?? 20000 }) };
    }
    case 'click':
      return click(session, step, seed, timing);
    case 'fill':
      return fill(session, step, seed, timing);
    case 'hover':
      return hover(session, step, seed, timing);
    case 'drag':
      return drag(session, step, seed, timing);
    case 'scrollTo':
      return scrollTo(session, step);
    default:
      throw new IpsenavError(
        Codes.UNSUPPORTED,
        `不支持的动作: ${step.op}`,
      );
  }
}

async function mouseMove(session, step, seed, timing) {
  const from = [session.input.pointer.x, session.input.pointer.y];
  const explicitPoints = Array.isArray(step.points) && step.points.length > 0;
  const pointer = pickPointer(step);

  let points;
  let durationMs;
  let intervalsMs;
  if (explicitPoints) {
    points = step.points.map((p) => {
      if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        throw new IpsenavError(Codes.INVALID_ARGUMENT, `坐标不合法: ${JSON.stringify(p)}`);
      }
      return [p[0], p[1]];
    });
    durationMs = step.duration ?? clamp(points.length * 16.7, 16, 3000);
  } else {
    if (!Array.isArray(step.to) || step.to.length !== 2) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'mouse.move 需要 points 或 to');
    }
    const plan = planMove({
      from,
      to: step.to,
      seed,
      durationMs: step.duration,
      curve: step.curve ?? 'human',
      bounds: viewportBounds(session),
    });
    points = plan.points;
    durationMs = plan.durationMs;
    intervalsMs = plan.intervalsMs;
  }

  await pumpMoves(session, points, durationMs, timing, pointer, intervalsMs);

  session.input.pointer = { x: points[points.length - 1][0], y: points[points.length - 1][1] };
  return { points: points.length, durationMs };
}

/** 视口边界；过冲点用它夹住，避免把坐标发到页面外。 */
function viewportBounds(session) {
  const vp = session.viewport;
  return vp && vp.w > 0 && vp.h > 0 ? [vp.w, vp.h] : undefined;
}

/**
 * 按时间轴把一条轨迹发完（高频、不等回执），最后 flush 一次。
 * 优先用 plan 给出的非均匀时间轴；显式 points 没有计划时退回均匀步进。
 */
async function pumpMoves(session, points, durationMs, timing, pointer = {}, intervalsMs) {
  const offsets = moveOffsets(points.length, durationMs, intervalsMs);
  const startUs = nowUs();
  for (let i = 0; i < points.length; i += 1) {
    const target = startUs + offsets[i];
    await sleepUntilUs(target);
    session.input.mouseMoveFast(points[i][0], points[i][1], pointer);
    recordTiming(timing, target, nowUs());
  }
  await flushGuarded(session);
}

/** 第 i 个点的发送时刻（相对起点，微秒）。 */
function moveOffsets(count, durationMs, intervalsMs) {
  const offsets = new Array(count).fill(0);
  if (Array.isArray(intervalsMs) && intervalsMs.length === count) {
    let runningUs = 0;
    for (let i = 1; i < count; i += 1) {
      runningUs += (intervalsMs[i] ?? 0) * 1000;
      offsets[i] = runningUs;
    }
    return offsets;
  }
  const intervalUs = count > 1 ? (durationMs * 1000) / (count - 1) : 0;
  for (let i = 1; i < count; i += 1) offsets[i] = i * intervalUs;
  return offsets;
}

async function wheel(session, step) {
  const dy = step.dy ?? 0;
  const dx = step.dx ?? 0;
  if (!step.inertia) {
    await session.input.wheel(dx, dy);
    return { steps: 1 };
  }

  const segments = 8;
  let remainingY = dy;
  let remainingX = dx;
  for (let i = 0; i < segments; i += 1) {
    const ratio = i === segments - 1 ? 1 : 0.72;
    const stepY = remainingY * ratio;
    const stepX = remainingX * ratio;
    remainingY -= stepY;
    remainingX -= stepX;
    await session.input.wheel(stepX, stepY);
    await sleep(12 + i * 4);
  }
  return { steps: segments };
}

async function typeText(session, step, seed, timing) {
  // 文本到这里已经是解码后的明文（JSON / RPC 层处理过转义），本层不再解析反斜杠：
  // `C:\temp` 就是反斜杠 + temp，不是制表符。多解一层会把路径、正则、代码片段改坏。
  // 唯一要翻译的是真换行——它在人手里就是按一次回车。
  const text = String(step.text ?? '');
  if (!text) return { chars: 0 };

  const lines = text.split(/\r\n|\r|\n/);
  const mode = step.mode ?? 'commit';
  let chars = 0;

  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) {
      // 用完整按键序列（rawKeyDown → char → keyUp）：只发 keyDown 时表单不会提交、
      // contenteditable 也不会换段，页面等的是 char 事件。
      await session.input.char('\n');
      await sleep(36 + ((seed + i) % 28));
    }
    const line = lines[i];
    if (!line) continue;

    if (mode === 'ime') {
      chars += await typeImeLine(session, line);
    } else if (mode === 'fast') {
      await session.input.insertText(line);
      chars += [...line].length;
    } else {
      chars += await typeCommitLine(session, line, seed + i, timing, step.wpm ?? 45);
    }
  }

  if (mode !== 'fast' && mode !== 'ime') await flushGuarded(session);
  return {
    chars,
    ...(lines.length > 1 ? { lines: lines.length, enters: lines.length - 1 } : {}),
    mode,
  };
}

async function typeImeLine(session, text) {
  // 组合 → 更新 → 提交：页面会看到 compositionstart/update/end 与 isComposing=true。
  const preedit = text.length > 2 ? text.slice(0, 2) : text;
  await session.input.imeSetComposition(preedit, preedit.length, preedit.length);
  await sleep(30);
  if (preedit !== text) {
    await session.input.imeSetComposition(text, text.length, text.length);
    await sleep(30);
  }
  await session.input.insertText(text);
  await sleep(20);
  return [...text].length;
}

/** 拟人逐字输入一行；flush 由调用方在整段结束后做一次。 */
async function typeCommitLine(session, text, seed, timing, wpm) {
  const plan = planType({ text, seed, wpm });
  let target = nowUs();
  for (const item of plan) {
    target += item.delayMs * 1000;
    await sleepUntilUs(target);
    session.input.charFast(item.char);
    recordTiming(timing, target, nowUs());
  }
  return plan.length;
}

async function click(session, step, seed, timing) {
  const point = await resolveTarget(session, step);
  const pointer = pickPointer(step);
  const plan = planMove({
    from: [session.input.pointer.x, session.input.pointer.y],
    to: [point.x, point.y],
    seed,
    durationMs: step.duration,
    curve: step.curve ?? 'human',
    bounds: viewportBounds(session),
  });

  await pumpMoves(session, plan.points, plan.durationMs, timing, pointer, plan.intervalsMs);

  session.input.pointer = { x: point.x, y: point.y };
  const pause = step.pause ?? 45 + (seed % 90);
  await sleep(pause);

  const button = step.button ?? 'left';
  const clicks = clamp(Number(step.clicks ?? 1), 1, 3);
  if (session.input.multiClick && clicks > 1) {
    // Firefox：一次 BiDi 请求完成整串 down/up；拆开请求会重置浏览器连击计数。
    await session.input.multiClick(button, clicks, {
      ...pointer,
      x: point.x,
      y: point.y,
      downMs: 30 + (seed % 50),
      gapMs: 80 + (seed % 60),
    });
  } else {
    for (let i = 1; i <= clicks; i += 1) {
      session.input.mouseDownFast(button, { ...pointer, clickCount: i });
      await sleep(30 + (seed % 50));
      session.input.mouseUpFast(button, { ...pointer, clickCount: i });
      if (i < clicks) await sleep(80 + (seed % 60));
    }
  }
  await flushGuarded(session);

  const hint = clickHint(step, point);
  return {
    target: point.ref ?? step.selector ?? (step.name ? `${step.role ?? '*'}:${step.name}` : step.text ? `text:${step.text}` : 'point'),
    box: point.box,
    clicks,
    pauseMs: pause,
    ...(point.covered ? { covered: true } : {}),
    ...(point.matches > 1 ? { matches: point.matches } : {}),
    ...(point.candidates ? { candidates: point.candidates } : {}),
    ...(hint ? { hint } : {}),
  };
}

/**
 * 点完才解释"为什么可能没反应"：文本/角色/selector 都是启发式定位，
 * 点到包裹层/被遮挡时如实提示下一步（用 observe compact + ref），而不是让调用方去猜。
 */
function clickHint(step, point) {
  const hints = [];
  const byText = typeof step.text === 'string' && !step.ref && !step.selector && !step.role && !step.name;
  const byRole = Boolean(step.role || step.name) && !step.ref && !step.selector;
  if (byText && point.interactive === false) {
    hints.push('文本命中的不是可交互控件（可能是标题/包裹层），点击通常不会触发控件；请 observe({level:"compact"}) 按 ref 点');
  }
  if (point.covered) {
    hints.push('点击位置被其它元素覆盖，可能没点中目标；先 observe({level:"compact"}) 看遮挡，或按 ref 重试');
  }
  if ((byText || byRole) && point.matches > 1) {
    hints.push(
      `按${byText ? '文本' : '角色'}匹配到 ${point.matches} 个不同目标，点了第一个；`
      + '点不中时用 observe({level:"compact"}) 的 ref，或按 candidates 里的 path 用 selector 点',
    );
  } else if (step.selector && point.matches > 1) {
    hints.push(`选择器匹配到 ${point.matches} 个元素，只点了第一个；用更具体的选择器或 observe({level:"compact"}) 的 ref`);
  }
  return hints.join('；');
}

async function fill(session, step, seed, timing) {
  // 兼容两种写法：契约里是 text，Playwright 惯例是 value；LLM 常写错，别让它静默变空操作。
  // secret 优先：凭据只在这一刻从系统凭据库解出来，不进 act 的返回结果。
  let text = String(step.text ?? step.value ?? '');
  if (step.secret) text = await getSecret(step.secret);
  const clicked = await click(session, { ...step, op: 'click' }, seed, timing);
  if (step.clear !== false) {
    await session.input.combo(['Control', 'KeyA']);
    await session.input.keyDown('Backspace');
    await session.input.keyUp('Backspace');
  }
  const typed = await typeText(session, {
    op: 'key.text',
    text,
    mode: step.mode ?? 'commit',
    wpm: step.wpm,
  }, (seed + 13) >>> 0, timing);
  return {
    ...typed,
    target: step.ref ?? step.selector ?? clicked.target,
    ...(clicked.covered ? { covered: true } : {}),
    ...(clicked.matches ? { matches: clicked.matches } : {}),
    ...(clicked.hint ? { hint: clicked.hint } : {}),
  };
}

async function hover(session, step, seed, timing) {
  const point = await resolveTarget(session, step);
  const plan = planMove({
    from: [session.input.pointer.x, session.input.pointer.y],
    to: [point.x, point.y],
    seed,
    curve: step.curve ?? 'human',
    bounds: viewportBounds(session),
  });
  await pumpMoves(session, plan.points, plan.durationMs, timing, pickPointer(step), plan.intervalsMs);
  session.input.pointer = { x: point.x, y: point.y };
  await sleep(step.dwell ?? 300);
  return { target: point.ref ?? step.selector ?? 'point', box: point.box };
}

/**
 * 拖拽。
 * - 默认：指针式（mousedown → 轨迹 → mouseup），适合画布/滑块/自定义拖拽；
 * - `mode:'html5'`：Chrome 的合成鼠标不会启动原生 drag 循环（headless 与隔离桌面都实测过），
 *   所以直接构造 DragData 并向目标发 dragEnter/dragOver/drop；`dragstart/dragend` 无法合成。
 */
async function drag(session, step, seed, timing) {
  const hasFrom = Boolean(step.fromRef || step.fromSelector || step.fromRole || step.fromText || (Array.isArray(step.from) && step.from.length === 2));
  const hasTo = Boolean(step.toRef || step.toSelector || step.toRole || step.toText || (Array.isArray(step.to) && step.to.length === 2));
  if (!hasFrom || !hasTo) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'drag 需要 from* 与 to*（ref / selector / role+name / text / point）');
  }

  const fromSpec = step.fromRef
    ? { ref: step.fromRef }
    : step.fromSelector
      ? { selector: step.fromSelector }
      : step.fromRole || step.fromName
        ? { role: step.fromRole, name: step.fromName }
        : step.fromText
          ? { text: step.fromText }
          : { point: step.from };
  const toSpec = step.toRef
    ? { ref: step.toRef }
    : step.toSelector
      ? { selector: step.toSelector }
      : step.toRole || step.toName
        ? { role: step.toRole, name: step.toName }
        : step.toText
          ? { text: step.toText }
          : { point: step.to };

  const from = await resolveTarget(session, fromSpec);
  const to = await resolveTarget(session, toSpec);

  if (step.mode === 'html5') {
    const mimeType = step.mimeType ?? 'text/plain';
    const text = String(step.data ?? step.text ?? '');
    const data = {
      items: text ? [{ mimeType, data: text }] : [],
      files: Array.isArray(step.files) ? step.files : [],
      dragOperationsMask: step.dragOperationsMask ?? 1,
    };
    const dispatched = [];
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await session.input.dispatchDrag(type, to.x, to.y, data);
      dispatched.push(type);
      await sleep(20);
    }
    await flushGuarded(session);
    return { mode: 'html5', from: [from.x, from.y], to: [to.x, to.y], dispatched, data: text, files: data.files };
  }

  const pointer = pickPointer(step);
  const approach = planMove({
    from: [session.input.pointer.x, session.input.pointer.y],
    to: [from.x, from.y],
    seed,
    durationMs: step.duration ? Math.min(step.duration, 400) : undefined,
    curve: 'human',
    bounds: viewportBounds(session),
  });
  await pumpMoves(session, approach.points, approach.durationMs, timing, pointer, approach.intervalsMs);
  session.input.pointer = { x: from.x, y: from.y };

  await sleep(step.holdMs ?? 60);
  session.input.mouseDownFast(step.button ?? 'left', pointer);
  await flushGuarded(session);

  const trail = planMove({
    from: [from.x, from.y],
    to: [to.x, to.y],
    seed: (seed + 31) >>> 0,
    durationMs: step.duration ?? 600,
    curve: step.curve ?? 'human',
    bounds: viewportBounds(session),
  });
  await pumpMoves(session, trail.points, trail.durationMs, timing, pointer, trail.intervalsMs);
  await sleep(step.releaseDelayMs ?? 50);

  session.input.mouseUpFast(step.button ?? 'left', pointer);
  await flushGuarded(session);
  session.input.pointer = { x: to.x, y: to.y };

  return {
    from: [from.x, from.y],
    to: [to.x, to.y],
    points: approach.points.length + trail.points.length,
    durationMs: trail.durationMs,
    target: step.toRef ?? step.toSelector ?? 'point',
  };
}

async function locate(session, step) {
  const point = await resolveTarget(session, step);
  return {
    target: point.ref ?? 'point',
    x: point.x,
    y: point.y,
    box: point.box,
    matches: point.matches,
    covered: point.covered,
    ...(point.candidates ? { candidates: point.candidates } : {}),
  };
}

async function moveTo(session, step, seed, timing) {
  const point = await resolveTarget(session, step);
  const plan = planMove({
    from: [session.input.pointer.x, session.input.pointer.y],
    to: [point.x, point.y],
    seed,
    durationMs: step.duration,
    curve: step.curve ?? 'human',
    bounds: viewportBounds(session),
  });
  await pumpMoves(session, plan.points, plan.durationMs, timing, pickPointer(step), plan.intervalsMs);
  session.input.pointer = { x: point.x, y: point.y };
  if (step.dwell) await sleep(step.dwell);
  return { target: point.ref ?? step.selector ?? 'point', box: point.box, points: plan.points.length, durationMs: plan.durationMs };
}

/** 点击并等待后续条件；超时时要明确告诉调用方"点击已经发生了"。 */
async function clickAndWait(session, step, seed, timing) {
  const until = step.until ?? (step.waitFor ? step.waitFor : null);
  if (!until) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'clickAndWait 需要 until（selector/text/url/expression/networkIdle）');
  const clicked = await click(session, step, seed, timing);
  try {
    const waited = await session.waitFor({ ...until, timeout: step.timeout ?? 10000 });
    return { ...clicked, waited };
  } catch (error) {
    if (error instanceof IpsenavError) {
      throw new IpsenavError(error.code, `点击已执行，但等待条件失败：${error.message}`, { clicked: true, target: clicked.target });
    }
    throw error;
  }
}

/** 跑一段序列直到条件成立；失败按 retries 重试整段（最多 5 次）。 */
async function runUntil(session, step, seed) {
  const steps = step.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'runUntil 需要 steps 数组');
  }
  const until = step.until;
  if (!until) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'runUntil 需要 until');
  const retries = clamp(Number(step.retries ?? 0), 0, 5);
  const timeout = step.timeout ?? 10000;
  const attempts = [];

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const run = await runSteps(session, steps, {
      stopOnError: true,
      seed: (seed + attempt * 7919) >>> 0,
      checkpoint: 'none',
    });
    if (!run.ok) {
      attempts.push({ attempt: attempt + 1, ok: false, error: run.error });
    } else {
      try {
        const waited = await session.waitFor({ ...until, timeout });
        return { attempts: attempt + 1, waited, detail: attempts };
      } catch (error) {
        attempts.push({ attempt: attempt + 1, ok: true, waited: false, error: error.message });
      }
    }
    if (attempt < retries) await sleep(step.backoffMs ?? 250 * (attempt + 1));
  }

  throw new IpsenavError(Codes.TIMEOUT, `runUntil 重试 ${retries + 1} 次仍未满足条件`, { attempts });
}

/** 等页面安静：网络空闲 + DOM 在 quietMs 内无变更。 */
async function waitForStable(session, step) {
  const quietMs = step.quietMs ?? 300;
  const timeout = step.timeout ?? 5000;
  await session.subscribe(['network']).catch(() => {});
  await session.waitFor({ networkIdle: true, timeout, idleMs: quietMs });
  const stable = await session.eval(
    `new Promise((resolve) => {
      let timer = null;
      let finished = false;
      const finish = (value) => {
        if (finished) return;
        finished = true;
        try { observer.disconnect(); } catch {}
        clearTimeout(timer);
        clearTimeout(deadline);
        resolve(value);
      };
      const observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(true), ${quietMs});
      });
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
      timer = setTimeout(() => finish(true), ${quietMs});
      const deadline = setTimeout(() => finish(false), ${timeout});
    })`,
    { awaitPromise: true, timeoutMs: timeout + 1000 },
  );
  return { stable, quietMs };
}

/** 只挑指针附加参数，避免把 step 里的其它字段透传给 CDP。 */
function pickPointer(step = {}) {
  const pointer = {};
  if (step.pointerType) pointer.pointerType = step.pointerType;
  for (const key of ['force', 'tangentialPressure', 'tiltX', 'tiltY', 'twist']) {
    if (Number.isFinite(step[key])) pointer[key] = step[key];
  }
  return pointer;
}

async function scrollTo(session, step) {
  let target = 'pointer';
  if (step.ref) {
    const point = await session.resolvePoint(step);
    await session.input.mouseMove(point.x, point.y);
    target = step.ref;
  }

  const before = await session.eval('[scrollX, scrollY]');
  await session.input.wheel(0, step.dy ?? 600);
  await flushGuarded(session, 30, 500);
  // 滚轮是异步的（合成器线程）：轮询到位置真的变了再返回，否则调用方会以为没滚动。
  const after = await waitForScroll(session, before, step.expectMs ?? 600);
  return {
    target,
    before,
    after,
    scrolled: after[0] !== before[0] || after[1] !== before[1],
  };
}

async function waitForScroll(session, before, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let current = before;
  while (Date.now() < deadline) {
    current = (await session.eval('[scrollX, scrollY]').catch(() => null)) ?? current;
    if (current[0] !== before[0] || current[1] !== before[1]) return current;
    await sleep(30);
  }
  return current;
}

function recordTiming(timing, plannedUs, actualUs) {
  timing.planned.push(round3(plannedUs / 1000));
  timing.actual.push(round3(actualUs / 1000));
  timing.deviation.push(round3(Math.abs(actualUs - plannedUs) / 1000));
}

/**
 * 断言：把"页面应该是什么样"写成一步，不成立就抛 ASSERTION_FAILED。
 *
 * 这是给 agent 与 CI 共用的判定层：act 在 CLI 下失败就非零退出，DSH 里则把
 * expected/actual 直接回给模型。计数类条件读会话计数器（console / 异常 / CSP / 网络），
 * 默认是"不超过 N"；`timeout` 给了就轮询到成立，适合等异步渲染。
 */
async function assertStep(session, step) {
  const spec = buildAssertChecks(step);
  if (!spec.domChecks.length && !spec.counterChecks.length && !spec.expressionCheck) {
    throw new IpsenavError(
      Codes.INVALID_ARGUMENT,
      'assert 需要至少一个条件：text / absent / selector / count / url / urlRegex / title / expression / consoleErrors / pageErrors / cspViolations / networkFailures',
    );
  }

  const timeout = Math.max(0, Number(step.timeout ?? 0));
  const interval = Math.max(50, Number(step.interval ?? 150));
  const deadline = Date.now() + timeout;
  const startedAt = Date.now();

  for (;;) {
    const checks = await runAssertChecks(session, spec, step.frameId);
    const failed = checks.filter((check) => !check.ok);
    if (failed.length === 0) {
      return { ok: true, checks, ...(timeout ? { waitedMs: Date.now() - startedAt } : {}) };
    }
    if (Date.now() >= deadline) {
      throw new IpsenavError(
        Codes.ASSERTION_FAILED,
        `断言失败：${failed.map((check) => `${check.name} 期望${check.expected}，实际 ${check.actual}`).join('；')}`,
        { checks, failed },
      );
    }
    await sleep(interval);
  }
}

/** 把一步 assert 拆成"页面里求值"与"读计数器"两摞检查。 */
function buildAssertChecks(step) {
  const domChecks = [];
  const counterChecks = [];
  let expressionCheck = null;
  const add = (check) => domChecks.push({ id: `check${domChecks.length}`, ...check });

  if (typeof step.text === 'string' && step.text) {
    add({ name: 'text', kind: 'text', value: step.text, expected: `包含「${step.text}」` });
  }
  const absent = Array.isArray(step.absent) ? step.absent : typeof step.absent === 'string' ? [step.absent] : [];
  for (const value of absent) {
    if (!value) continue;
    add({ name: 'absent', kind: 'absent', value, expected: `不包含「${value}」` });
  }
  if (typeof step.selector === 'string' && step.selector) {
    add({ name: 'selector', kind: 'selector', value: step.selector, expected: `存在 ${step.selector}` });
  }
  if (step.count) {
    const count = typeof step.count === 'number'
      ? { selector: step.selector, eq: step.count }
      : step.count;
    if (!count.selector) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'assert.count 需要 selector（例如 {selector:".item", min:1}）');
    }
    if (count.eq === undefined && count.min === undefined && count.max === undefined) {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, 'assert.count 需要 eq / min / max 之一');
    }
    add({ name: 'count', kind: 'count', selector: count.selector, rules: count });
  }
  if (typeof step.url === 'string' && step.url) {
    add({ name: 'url', kind: 'url', value: step.url, expected: `包含 ${step.url}` });
  }
  if (typeof step.urlRegex === 'string' && step.urlRegex) {
    add({ name: 'urlRegex', kind: 'urlRegex', value: step.urlRegex, expected: `匹配 /${step.urlRegex}/` });
  }
  if (typeof step.title === 'string' && step.title) {
    add({ name: 'title', kind: 'title', value: step.title, expected: `包含「${step.title}」` });
  }
  if (typeof step.expression === 'string' && step.expression) {
    expressionCheck = { name: 'expression', source: step.expression, awaitPromise: step.awaitPromise === true };
  }

  for (const [name, code] of [
    ['consoleErrors', 'consoleErrors'],
    ['pageErrors', 'pageErrors'],
    ['cspViolations', 'cspViolations'],
    ['networkFailures', 'networkFailures'],
  ]) {
    const max = Number(step[name]);
    if (Number.isFinite(max)) {
      counterChecks.push({ id: name, name, kind: 'counter', counter: code, max: Math.max(0, max), expected: `不超过 ${Math.max(0, max)}` });
    }
  }

  return { domChecks, counterChecks, expressionCheck };
}

async function runAssertChecks(session, spec, frameId) {
  const raw = spec.domChecks.length > 0
    ? await session.eval(buildAssertExpression(spec.domChecks), { frameId })
    : {};
  const checks = [];

  for (const check of spec.domChecks) {
    const value = raw[check.id];
    if (check.kind === 'count') {
      const actual = Number(value) || 0;
      const { eq, min, max } = check.rules;
      const ok = (eq === undefined || actual === eq)
        && (min === undefined || actual >= min)
        && (max === undefined || actual <= max);
      checks.push({ name: check.name, expected: describeCount(check.rules), actual, ok });
      continue;
    }
    const ok = value === true;
    checks.push({
      name: check.name,
      expected: check.expected,
      actual: ok ? '成立' : '不成立',
      ok,
    });
  }

  if (spec.expressionCheck) {
    const value = await session.eval(spec.expressionCheck.source, {
      awaitPromise: spec.expressionCheck.awaitPromise,
      frameId,
    }).catch((error) => ({ __error: error.message }));
    const errored = value !== null && typeof value === 'object' && '__error' in value;
    const ok = !errored && Boolean(value);
    checks.push({
      name: 'expression',
      expected: '为真',
      actual: errored ? `求值失败：${value.__error}` : ok ? '为真' : '为假',
      ok,
    });
  }

  for (const check of spec.counterChecks) {
    const actual = Number(session.counters?.[check.counter] ?? 0);
    checks.push({ name: check.name, expected: check.expected, actual, ok: actual <= check.max });
  }

  return checks;
}

function buildAssertExpression(checks) {
  const lines = [
    'const body = document.body;',
    'const text = body ? body.innerText : "";',
    'const out = {};',
  ];
  for (const check of checks) {
    const key = JSON.stringify(check.id);
    if (check.kind === 'text') lines.push(`out[${key}] = text.includes(${JSON.stringify(check.value)});`);
    else if (check.kind === 'absent') lines.push(`out[${key}] = !text.includes(${JSON.stringify(check.value)});`);
    else if (check.kind === 'selector') lines.push(`out[${key}] = Boolean(document.querySelector(${JSON.stringify(check.value)}));`);
    else if (check.kind === 'count') lines.push(`out[${key}] = document.querySelectorAll(${JSON.stringify(check.selector)}).length;`);
    else if (check.kind === 'url') lines.push(`out[${key}] = location.href.includes(${JSON.stringify(check.value)});`);
    else if (check.kind === 'urlRegex') lines.push(`out[${key}] = new RegExp(${JSON.stringify(check.value)}).test(location.href);`);
    else if (check.kind === 'title') lines.push(`out[${key}] = document.title.includes(${JSON.stringify(check.value)});`);
  }
  lines.push('return out;');
  return `(() => {\n${lines.join('\n')}\n})()`;
}

function describeCount({ eq, min, max }) {
  if (eq !== undefined) return `= ${eq}`;
  if (min !== undefined && max !== undefined) return `${min}..${max}`;
  if (min !== undefined) return `>= ${min}`;
  return `<= ${max}`;
}

/**
 * 确认之前发出的事件已被处理；但页面弹了原生对话框时不要等——
 * 那时 Runtime.evaluate 会被阻塞，等到超时反而更糟。
 */
async function flushGuarded(session, settleMs = 40, capMs = 800) {
  await sleep(settleMs);
  if (session.pendingDialog) return;
  const flush = session.flush().catch(() => {});
  await Promise.race([flush, sleep(capMs)]);
}

function summarizeTiming(timing) {
  return {
    events: timing.deviation.length,
    deviationMs: describeStats(timing.deviation),
  };
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}
