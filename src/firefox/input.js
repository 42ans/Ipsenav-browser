/**
 * Firefox 输入后端：全部经 WebDriver BiDi input.performActions 进入浏览器输入管线，
 * 页面看到的是浏览器生成的可信事件。没有对应的 BiDi 能力时明确报 UNSUPPORTED，
 * 不用页面脚本伪造事件。
 */

import { IpsenavError, Codes } from '../errors.js';

const BUTTON = { left: 0, middle: 1, right: 2 };

const KEY_VALUES = {
  Enter: '\uE007',
  Return: '\uE006',
  Tab: '\uE004',
  Backspace: '\uE003',
  Delete: '\uE017',
  Escape: '\uE00C',
  Insert: '\uE016',
  ArrowLeft: '\uE012',
  ArrowUp: '\uE013',
  ArrowRight: '\uE014',
  ArrowDown: '\uE015',
  Home: '\uE011',
  End: '\uE010',
  PageUp: '\uE00E',
  PageDown: '\uE00F',
  Shift: '\uE008',
  Control: '\uE009',
  Alt: '\uE00A',
  Meta: '\uE03D',
  Space: ' ',
};

function keyValue(name) {
  if (KEY_VALUES[name]) return KEY_VALUES[name];
  if (/^Key[A-Z]$/.test(name)) return name.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(name)) return name.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(name)) return name;
  if (typeof name === 'string' && [...name].length === 1) return name;
  return null;
}

export class FirefoxInput {
  constructor(session) {
    this.session = session;
    this.pointer = { x: 0, y: 0 };
    this.pointerType = 'mouse';
    this.buttons = 0;
    this.pending = [];
    this.failure = null;
  }

  get caps() {
    return {
      preciseTiming: false,
      cursor: false,
      iframe: true,
      ime: false,
      dragHtml5: false,
      platform: 'bidi',
      pointerId: false,
      // 同一 BiDi 动作链已经真实验证可产生 dblclick；没有 Chrome 的逐事件 clickCount 控制。
      doubleClick: true,
    };
  }

  #context() {
    return this.session.inputContext ?? this.session.frameId ?? this.session.activeContext;
  }

  #track(promise) {
    const guarded = promise.catch((error) => {
      this.failure ??= error;
      throw error;
    });
    guarded.catch(() => {});
    this.pending.push(guarded);
    if (this.pending.length > 400) this.pending.splice(0, this.pending.length - 400);
    return guarded;
  }

  async #perform(actions, context = null) {
    const ctx = context ?? this.#context();
    return this.session.bidi.send('input.performActions', { context: ctx, actions });
  }

  #pointerAction(action, options = {}) {
    return {
      type: 'pointer',
      id: options.pointerType === 'touch' ? 'finger' : 'mouse',
      parameters: { pointerType: options.pointerType ?? this.pointerType },
      actions: [action],
    };
  }

  async mouseMove(x, y, options = {}) {
    this.pointer = { x, y };
    await this.#perform([
      this.#pointerAction({ type: 'pointerMove', x, y, duration: 0, origin: 'viewport' }, options),
    ], options.context);
  }

  mouseMoveFast(x, y, options = {}) {
    this.pointer = { x, y };
    this.#track(this.mouseMove(x, y, options));
  }

  async mouseDown(button = 'left', options = {}) {
    await this.#perform([
      this.#pointerAction({ type: 'pointerDown', button: BUTTON[button] ?? 0, width: 1, height: 1, pressure: 0 }, options),
    ], options.context);
  }

  async mouseUp(button = 'left', options = {}) {
    await this.#perform([
      this.#pointerAction({ type: 'pointerUp', button: BUTTON[button] ?? 0 }, options),
    ], options.context);
  }

  /**
   * 在一个 BiDi 动作链里完成全部按下/抬起。
   *
   * Firefox 在每次 input.performActions 请求结束时重置双击计数；把 down/up 拆成
   * 多次请求时，`clicks: 2` 永远只会得到两次 detail=1 的单击。同一条链里保留
   * 短暂按压与间隔，浏览器才会生成 detail 递增的 click 与 dblclick。
   */
  async multiClick(button = 'left', clicks = 1, options = {}) {
    const count = Math.max(1, Math.min(3, Math.trunc(Number(clicks) || 1)));
    const downMs = Math.max(10, Math.trunc(Number(options.downMs ?? 35)));
    const gapMs = Math.max(10, Math.trunc(Number(options.gapMs ?? 70)));
    const actions = [];
    if (Number.isFinite(options.x) && Number.isFinite(options.y)) {
      actions.push({ type: 'pointerMove', x: options.x, y: options.y, duration: 0, origin: 'viewport' });
      this.pointer = { x: options.x, y: options.y };
    }
    for (let i = 0; i < count; i += 1) {
      const code = BUTTON[button] ?? 0;
      actions.push({ type: 'pointerDown', button: code, width: 1, height: 1, pressure: 0 });
      actions.push({ type: 'pause', duration: downMs });
      actions.push({ type: 'pointerUp', button: code });
      if (i < count - 1) actions.push({ type: 'pause', duration: gapMs });
    }
    const source = this.#pointerAction(actions[0], options);
    source.actions = actions;
    await this.#perform([source], options.context);
    return { clicks: count, atomic: true, downMs, gapMs };
  }

  mouseDownFast(button = 'left', options = {}) {
    this.#track(this.mouseDown(button, options));
  }

  mouseUpFast(button = 'left', options = {}) {
    this.#track(this.mouseUp(button, options));
  }

  async wheel(dx = 0, dy = 0, options = {}) {
    const x = Math.round(this.pointer.x);
    const y = Math.round(this.pointer.y);
    await this.#perform([
      {
        type: 'wheel',
        id: 'wheel',
        actions: [{ type: 'scroll', x, y, deltaX: dx, deltaY: dy, duration: 0, origin: 'viewport' }],
      },
    ], options.context);
  }

  #keyAction(type, value) {
    return { type: 'key', id: 'keyboard', actions: [{ type, value }] };
  }

  async char(ch, { modifiers = 0 } = {}) {
    const value = ch === '\n' ? '\uE007' : ch;
    if ([...value].length !== 1) {
      throw new IpsenavError(Codes.UNSUPPORTED, 'Firefox 输入法一次只能输入一个 Unicode 码点');
    }
    await this.#perform([
      {
        type: 'key',
        id: 'keyboard',
        actions: [
          { type: 'keyDown', value },
          { type: 'keyUp', value },
        ],
      },
    ]);
  }

  charFast(ch, { modifiers = 0 } = {}) {
    this.#track(this.char(ch, { modifiers }));
  }

  async insertText(text) {
    for (const ch of String(text)) {
      const value = ch === '\n' ? '\uE007' : ch;
      if ([...value].length !== 1) throw new IpsenavError(Codes.UNSUPPORTED, 'Firefox 输入法一次只能输入一个 Unicode 码点');
      await this.#perform([
        {
          type: 'key',
          id: 'keyboard',
          actions: [
            { type: 'keyDown', value },
            { type: 'keyUp', value },
          ],
        },
      ]);
    }
  }

  async imeSetComposition() {
    throw new IpsenavError(
      Codes.UNSUPPORTED,
      'Firefox BiDi 没有显式输入法组合命令，也不能在固定版本 Firefox 中合成 isComposing=true 的可信组合事件；请用默认 mode:"commit" 或 mode:"fast" 输入最终文本，需要真实组合事件时由用户在可见窗口用系统输入法操作，或改用 Chromium 后端',
      { fallback: 'chromium', alternatives: ['commit', 'fast', 'visible-system-ime'] },
    );
  }

  async keyDown(name, modifiers = 0, options = {}) {
    const value = keyValue(name);
    if (!value) throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的按键名: ${name}`);
    await this.#perform([
      { type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }] },
    ]);
  }

  async keyUp(name, modifiers = 0, options = {}) {
    const value = keyValue(name);
    if (!value) throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的按键名: ${name}`);
    await this.#perform([
      { type: 'key', id: 'keyboard', actions: [{ type: 'keyUp', value }] },
    ]);
  }

  async combo(names) {
    const actions = [];
    const values = [];
    for (const name of names) {
      const value = keyValue(name);
      if (!value) throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的组合键: ${name}`);
      values.push({ name, value });
    }
    const main = values[values.length - 1];
    const modifierNames = values.slice(0, -1);
    for (const item of modifierNames) actions.push({ type: 'keyDown', value: item.value });
    const shortcut = modifierNames.some((item) => ['Control', 'Alt', 'Meta'].includes(item.name));
    const shift = modifierNames.some((item) => item.name === 'Shift');
    let mainValue = main.value;
    if (!shortcut && shift && main.name.startsWith('Key')) mainValue = mainValue.toUpperCase();
    actions.push({ type: 'keyDown', value: mainValue });
    actions.push({ type: 'keyUp', value: mainValue });
    for (const item of [...modifierNames].reverse()) actions.push({ type: 'keyUp', value: item.value });
    await this.#perform([{ type: 'key', id: 'keyboard', actions }]);
  }

  async setInterceptDrags() {
    throw new IpsenavError(Codes.UNSUPPORTED, 'Firefox BiDi 不支持 HTML5 拖拽拦截；画布、滑块等指针式拖拽可用 drag 默认模式', { fallback: 'chromium' });
  }

  async dispatchDrag() {
    throw new IpsenavError(
      Codes.UNSUPPORTED,
      '固定版本 Firefox 162 的 BiDi 与 classic WebDriver 均不能在可信输入管线中完成 HTML5 dragstart→drop；画布/滑块请用默认指针式 drag，必须验证 HTML5 放置事件时改用支持该动作的 Chromium 后端',
      { fallback: 'chromium', alternatives: ['pointer-drag', 'chromium'] },
    );
  }

  async flush() {
    if (this.pending.length === 0) {
      if (this.failure) throw this.failure;
      return;
    }
    const pending = this.pending.splice(0);
    const results = await Promise.allSettled(pending);
    const failed = results.find((item) => item.status === 'rejected');
    if (failed) throw failed.reason;
    if (this.failure) throw this.failure;
  }

  async release() {
    if (!this.session.activeContext || !this.session.alive) return;
    await this.session.bidi.send('input.releaseActions', { context: this.session.activeContext }).catch(() => {});
  }
}
