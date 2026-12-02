/**
 * 登录窗口的"远程视图"：把同一个无痕浏览器渲染成截图帧，并把宿主的输入转发回去。
 *
 * 为什么要有这一层（D31）：登录窗口原先是一个真实的可见 OS 窗口——必须弹到用户桌面上，
 * 用户才能登录。但 DSH 本身是个 Web 应用，用户本来就看着它；把窗口内容以帧的形式送进
 * DSH 页面、再把页面里的鼠标/键盘转发给 CDP，就能"在 DSH 里登录"，不弹窗、不打扰。
 *
 * 边界：
 * - 帧是 `Page.captureScreenshot` 的 JPEG 快照（当前 ~5fps 轮询），不是视频流；滚动/动画
 *   会稀疏，够登录用，不够"看着像本地浏览器"。
 * - 文本用 `Input.insertText` 直插，控制键（Enter/Tab/退格/方向/ESC）用真实按键事件；
 *   IME 组字不支持（中文输入走粘贴或地址栏）。
 * - 输入事件不落盘、不打印；但必须说明：走这条路时，密码的按键会经过 DSH Host 进程。
 *   这是与"真实窗口"相比的信任边界变化，选择权在用户。
 */

import { IpsenavError, Codes } from './errors.js';

/** 一次最多转发多少条输入事件，防止一个坏客户端把队列撑爆。 */
export const MAX_INPUT_EVENTS = 200;

/** 单条文本上限（粘贴场景）。 */
export const MAX_INPUT_TEXT = 4096;

/** 截图格式与画质。JPEG 60 在 1100×780 下约 40–70KB，本地轮询足够。 */
export const VIEW_FORMAT = 'jpeg';
export const VIEW_QUALITY = 60;

/** CDP 的鼠标键是字符串枚举，`buttons` 才是位掩码。 */
const MOUSE_BUTTON_NAMES = new Set(['none', 'left', 'middle', 'right', 'back', 'forward']);
const MOUSE_BUTTON_MASK = { left: 1, right: 2, middle: 4, back: 8, forward: 16 };

/** 控制键：key 名 → Windows 虚拟键码（CDP 要求 windowsVirtualKeyCode）。 */
const KEY_CODES = {
  Enter: 13,
  Tab: 9,
  Backspace: 8,
  Delete: 46,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Meta: 91,
};

/**
 * 读一帧：截图 + 视口/标题/URL。
 * @param {import('./session.js').Session} session
 */
export async function captureLoginView(session, { quality = VIEW_QUALITY } = {}) {
  let shot;
  try {
    shot = await session.send('Page.captureScreenshot', {
      format: VIEW_FORMAT,
      quality,
      fromSurface: true,
      captureBeyondViewport: false,
    });
  } catch (error) {
    throw new IpsenavError(Codes.SESSION_LOST, `截取登录窗口失败（窗口可能已关闭）：${error.message}`);
  }
  const info = await session
    .eval('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, title: document.title, url: location.href })')
    .catch(() => ({}));
  return {
    data: shot.data,
    w: info.w ?? null,
    h: info.h ?? null,
    dpr: info.dpr ?? 1,
    title: info.title ?? null,
    url: info.url ?? null,
  };
}

function modifiersOf(ev) {
  let modifiers = 0;
  if (ev.alt) modifiers |= 1;
  if (ev.ctrl) modifiers |= 2;
  if (ev.meta) modifiers |= 4;
  if (ev.shift) modifiers |= 8;
  return modifiers;
}

/** 鼠标事件 → CDP `Input.dispatchMouseEvent` 参数。 */
export function mouseParams(ev) {
  const x = Number(ev.x);
  const y = Number(ev.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -1 || y < -1) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `鼠标坐标非法：${ev.x},${ev.y}`);
  }
  const button = ev.button ?? (ev.event === 'move' ? 'none' : 'left');
  if (!MOUSE_BUTTON_NAMES.has(button)) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知鼠标键：${button}`);
  }
  const mask = MOUSE_BUTTON_MASK[button] ?? 0;
  const buttons = Number.isInteger(ev.buttons) ? ev.buttons : ev.event === 'down' ? mask : 0;
  const clickCount = Number.isInteger(ev.clickCount) && ev.clickCount > 0 ? ev.clickCount : 1;
  const modifiers = modifiersOf(ev);
  const common = { x, y, modifiers, button, buttons, clickCount };
  switch (ev.event) {
    case 'move':
      return { ...common, type: 'mouseMoved' };
    case 'down':
      return { ...common, type: 'mousePressed', buttons: mask };
    case 'up':
      return { ...common, type: 'mouseReleased', buttons: Number.isInteger(ev.buttons) ? ev.buttons : 0 };
    case 'wheel':
      return {
        ...common,
        type: 'mouseWheel',
        deltaX: Number(ev.deltaX) || 0,
        deltaY: Number(ev.deltaY) || 0,
      };
    default:
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `未知鼠标事件：${ev.event}`);
  }
}

/** 控制键事件 → CDP `Input.dispatchKeyEvent` 参数。 */
export function keyParams(ev) {
  const key = typeof ev.key === 'string' ? ev.key : '';
  if (!key) throw new IpsenavError(Codes.INVALID_ARGUMENT, '按键事件缺少 key');
  const code = KEY_CODES[key];
  if (!code) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的按键：${key}（文本请走 type:"text"）`);
  }
  const type = ev.event === 'up' ? 'keyUp' : 'rawKeyDown';
  return {
    type,
    key,
    code: ev.code ?? key,
    windowsVirtualKeyCode: code,
    nativeVirtualKeyCode: code,
    modifiers: modifiersOf(ev),
  };
}

/**
 * 把一批宿主输入事件转发给浏览器。
 * 事件是"回放"语义：按数组顺序执行，任一事件非法则整体拒绝（先校验再执行）。
 * @returns {Promise<{applied: number}>}
 */
export async function dispatchInput(session, events) {
  if (!Array.isArray(events) || events.length === 0) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'events 必须是非空数组');
  }
  if (events.length > MAX_INPUT_EVENTS) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `一次最多转发 ${MAX_INPUT_EVENTS} 条事件，收到 ${events.length}`);
  }

  // 先全部校验，避免"前一半已经敲进去、后一半报错"的半截状态。
  const plan = events.map((ev, index) => {
    if (!ev || typeof ev !== 'object') {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, `events[${index}] 不是对象`);
    }
    if (ev.type === 'text') {
      const text = typeof ev.text === 'string' ? ev.text : '';
      if (!text) throw new IpsenavError(Codes.INVALID_ARGUMENT, `events[${index}].text 为空`);
      if (text.length > MAX_INPUT_TEXT) {
        throw new IpsenavError(Codes.INVALID_ARGUMENT, `events[${index}].text 超过 ${MAX_INPUT_TEXT} 字符`);
      }
      return { kind: 'text', text };
    }
    if (ev.type === 'mouse') return { kind: 'mouse', params: mouseParams(ev) };
    if (ev.type === 'key') return { kind: 'key', params: keyParams(ev) };
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `events[${index}].type 未知：${ev.type}`);
  });

  for (const step of plan) {
    if (step.kind === 'text') {
      await session.send('Input.insertText', { text: step.text });
    } else {
      const method = step.kind === 'mouse' ? 'Input.dispatchMouseEvent' : 'Input.dispatchKeyEvent';
      await session.send(method, step.params);
    }
  }
  return { applied: plan.length };
}

/** 在登录窗口里导航（地址栏）。只允许 http(s) 与 about:blank。 */
export async function navigateLoginView(session, url) {
  if (typeof url !== 'string' || !url) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'url 不能为空');
  }
  if (!/^(https?:|about:blank$)/i.test(url)) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `登录窗口只允许 http(s) 地址：${url}`);
  }
  await session.navigate(url);
  return { url };
}
