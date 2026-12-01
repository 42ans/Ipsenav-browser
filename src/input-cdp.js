/**
 * CDP 输入后端（T0 档）。
 *
 * 这是"通用档"的真实通路：事件进入 Chromium 的输入管线，页面看到 isTrusted。
 * 它不移动系统光标——那是平台层才能提供的东西，所以这里如实标注 caps.cursor = false。
 *
 * v0.8 起补齐页面能看见的细节：
 * - 键盘：rawKeyDown → char → keyUp 的真实次序，location / autoRepeat / isKeypad；
 * - IME：Input.imeSetComposition 组合过程 + 提交；
 * - 指针：pointerType / force / tiltX / tiltY / twist，双击/三击的 clickCount；
 * - HTML5 拖拽：Input.setInterceptDrags + Input.dispatchDragEvent。
 */

const BUTTON_MASK = { left: 1, right: 2, middle: 4 };

const MODIFIER = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

/** 修饰键：左/右位置要如实上报（DOM 的 location）。 */
const MODIFIER_KEYS = {
  Alt: { key: 'Alt', code: 'AltLeft', vk: 18, location: 1 },
  AltLeft: { key: 'Alt', code: 'AltLeft', vk: 18, location: 1 },
  AltRight: { key: 'Alt', code: 'AltRight', vk: 18, location: 2 },
  Control: { key: 'Control', code: 'ControlLeft', vk: 17, location: 1 },
  ControlLeft: { key: 'Control', code: 'ControlLeft', vk: 17, location: 1 },
  ControlRight: { key: 'Control', code: 'ControlRight', vk: 17, location: 2 },
  Shift: { key: 'Shift', code: 'ShiftLeft', vk: 16, location: 1 },
  ShiftLeft: { key: 'Shift', code: 'ShiftLeft', vk: 16, location: 1 },
  ShiftRight: { key: 'Shift', code: 'ShiftRight', vk: 16, location: 2 },
  Meta: { key: 'Meta', code: 'MetaLeft', vk: 91, location: 1 },
  MetaLeft: { key: 'Meta', code: 'MetaLeft', vk: 91, location: 1 },
  MetaRight: { key: 'Meta', code: 'MetaRight', vk: 92, location: 2 },
};

/** 特殊键 → CDP 需要的最小描述。 */
const SPECIAL_KEYS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r', location: 0 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9, location: 0 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8, location: 0 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27, location: 0 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46, location: 0 },
  Insert: { key: 'Insert', code: 'Insert', vk: 45, location: 0 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37, location: 0 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38, location: 0 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39, location: 0 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40, location: 0 },
  Home: { key: 'Home', code: 'Home', vk: 36, location: 0 },
  End: { key: 'End', code: 'End', vk: 35, location: 0 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33, location: 0 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34, location: 0 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ', location: 0 },
};

for (let i = 1; i <= 12; i += 1) {
  SPECIAL_KEYS[`F${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i, location: 0 };
}

const PUNCTUATION = {
  ' ': { code: 'Space', key: ' ', vk: 32 },
  '-': { code: 'Minus', key: '-', vk: 189 },
  '=': { code: 'Equal', key: '=', vk: 187 },
  '[': { code: 'BracketLeft', key: '[', vk: 219 },
  ']': { code: 'BracketRight', key: ']', vk: 221 },
  '\\': { code: 'Backslash', key: '\\', vk: 220 },
  ';': { code: 'Semicolon', key: ';', vk: 186 },
  "'": { code: 'Quote', key: "'", vk: 222 },
  ',': { code: 'Comma', key: ',', vk: 188 },
  '.': { code: 'Period', key: '.', vk: 190 },
  '/': { code: 'Slash', key: '/', vk: 191 },
  '`': { code: 'Backquote', key: '`', vk: 192 },
};

/** 把一个可打印字符映射成 CDP 键描述。 */
export function describeChar(ch) {
  if (ch === '\n') return SPECIAL_KEYS.Enter;
  if (SPECIAL_KEYS[ch]) return SPECIAL_KEYS[ch];
  if (PUNCTUATION[ch]) return { ...PUNCTUATION[ch], text: ch, location: 0 };

  if (/^[a-zA-Z]$/.test(ch)) {
    return {
      key: ch,
      code: `Key${ch.toUpperCase()}`,
      vk: ch.toUpperCase().charCodeAt(0),
      text: ch,
      location: 0,
    };
  }
  if (/^[0-9]$/.test(ch)) {
    return { key: ch, code: `Digit${ch}`, vk: ch.charCodeAt(0), text: ch, location: 0 };
  }
  return null;
}

/** 按名字解析一个按键（特殊键优先，其次修饰键，最后字符）。 */
export function describeKey(name) {
  if (SPECIAL_KEYS[name]) return SPECIAL_KEYS[name];
  if (MODIFIER_KEYS[name]) return MODIFIER_KEYS[name];
  return describeChar(name) ?? null;
}

/** 只取 CDP 认的指针附加字段；undefined 不传，避免协议报错。 */
function pointerExtras(options = {}) {
  const extras = {};
  if (options.pointerType) extras.pointerType = options.pointerType;
  for (const key of ['force', 'tangentialPressure', 'tiltX', 'tiltY', 'twist']) {
    if (Number.isFinite(options[key])) extras[key] = options[key];
  }
  return extras;
}

export class CDPInput {
  constructor(session) {
    this.session = session;
    this.buttons = 0;
    this.pointer = { x: 0, y: 0 };
    this.pointerType = 'mouse';
  }

  get caps() {
    return {
      preciseTiming: false,
      cursor: false,
      iframe: true,
      ime: true,
      dragHtml5: true,
      platform: 'cdp',
      pointerId: false,
    };
  }

  #send(method, params) {
    return this.session.cdp.send(method, params, this.session.pageSession);
  }

  #pointerBase(x, y, options = {}) {
    return {
      x,
      y,
      button: 'none',
      buttons: this.buttons,
      modifiers: options.modifiers ?? 0,
      pointerType: options.pointerType ?? this.pointerType,
      ...pointerExtras(options),
    };
  }

  async mouseMove(x, y, options = {}) {
    this.pointer = { x, y };
    const { buttons = this.buttons } = options;
    await this.#send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      ...this.#pointerBase(x, y, options),
      buttons,
    });
  }

  /** 不等回应的移动：高频轨迹用，避免每条命令的往返把时序拖垮。 */
  mouseMoveFast(x, y, options = {}) {
    this.pointer = { x, y };
    const { buttons = this.buttons } = options;
    this.session.cdp.sendFast(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', ...this.#pointerBase(x, y, options), buttons },
      this.session.pageSession,
    );
  }

  async mouseDown(button = 'left', options = {}) {
    const mask = BUTTON_MASK[button];
    if (!mask) throw new Error(`不支持的按键: ${button}`);
    this.buttons |= mask;
    await this.#send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...this.#pointerBase(this.pointer.x, this.pointer.y, options),
      button,
      clickCount: options.clickCount ?? 1,
    });
  }

  async mouseUp(button = 'left', options = {}) {
    const mask = BUTTON_MASK[button];
    if (!mask) throw new Error(`不支持的按键: ${button}`);
    this.buttons &= ~mask;
    await this.#send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...this.#pointerBase(this.pointer.x, this.pointer.y, options),
      button,
      clickCount: options.clickCount ?? 1,
    });
  }

  /** 不等回应的按下/抬起：点击触发原生对话框时，回执可能被阻塞。 */
  mouseDownFast(button = 'left', options = {}) {
    const mask = BUTTON_MASK[button];
    if (!mask) throw new Error(`不支持的按键: ${button}`);
    this.buttons |= mask;
    this.#fast({
      type: 'mousePressed',
      ...this.#pointerBase(this.pointer.x, this.pointer.y, options),
      button,
      clickCount: options.clickCount ?? 1,
    });
  }

  mouseUpFast(button = 'left', options = {}) {
    const mask = BUTTON_MASK[button];
    if (!mask) throw new Error(`不支持的按键: ${button}`);
    this.buttons &= ~mask;
    this.#fast({
      type: 'mouseReleased',
      ...this.#pointerBase(this.pointer.x, this.pointer.y, options),
      button,
      clickCount: options.clickCount ?? 1,
    });
  }

  #fast(params) {
    this.session.cdp.sendFast('Input.dispatchMouseEvent', params, this.session.pageSession);
  }

  async wheel(dx = 0, dy = 0, options = {}) {
    await this.#send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: this.pointer.x,
      y: this.pointer.y,
      deltaX: dx,
      deltaY: dy,
      pointerType: options.pointerType ?? this.pointerType,
      ...pointerExtras(options),
    });
  }

  #keyBase(desc, modifiers) {
    return {
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.vk,
      nativeVirtualKeyCode: desc.vk,
      ...(desc.location ? { location: desc.location } : {}),
      modifiers,
    };
  }

  /**
   * 发送一个字符的真实按键序列：rawKeyDown → char（带文本）→ keyUp。
   * 这一条次序是页面最容易观察的东西，不要退回"keyDown 带 text"。
   */
  async char(ch, { modifiers = 0 } = {}) {
    const desc = describeChar(ch);
    if (!desc) {
      await this.insertText(ch);
      return;
    }
    await this.#send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      ...this.#keyBase(desc, modifiers),
    });
    await this.#send('Input.dispatchKeyEvent', {
      type: 'char',
      text: desc.text ?? ch,
      unmodifiedText: desc.text ?? ch,
      ...this.#keyBase(desc, modifiers),
    });
    await this.#send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      ...this.#keyBase(desc, modifiers),
    });
  }

  async insertText(text) {
    await this.#send('Input.insertText', { text });
  }

  /** 不等回应的单字符输入，供拟人打字使用；顺序由 WS 保证。 */
  charFast(ch, { modifiers = 0 } = {}) {
    const desc = describeChar(ch);
    const send = (params) => this.session.cdp.sendFast('Input.dispatchKeyEvent', params, this.session.pageSession);
    if (!desc) {
      this.session.cdp.sendFast('Input.insertText', { text: ch }, this.session.pageSession);
      return;
    }
    send({ type: 'rawKeyDown', ...this.#keyBase(desc, modifiers) });
    send({
      type: 'char',
      text: desc.text ?? ch,
      unmodifiedText: desc.text ?? ch,
      ...this.#keyBase(desc, modifiers),
    });
    send({ type: 'keyUp', ...this.#keyBase(desc, modifiers) });
  }

  /** IME 组合：先 setComposition，再由调用方用 insertText 提交。 */
  async imeSetComposition(text, selectionStart = text.length, selectionEnd = selectionStart) {
    await this.#send('Input.imeSetComposition', { text, selectionStart, selectionEnd });
  }

  async keyDown(name, modifiers = 0, options = {}) {
    const desc = describeKey(name);
    if (!desc) throw new Error(`不支持的按键名: ${name}`);
    const params = {
      type: 'rawKeyDown',
      ...this.#keyBase(desc, modifiers),
      ...(desc.text && desc.text !== '\r' ? { text: desc.text, unmodifiedText: desc.text } : {}),
      ...(options.autoRepeat ? { autoRepeat: true } : {}),
      ...(options.isKeypad ? { isKeypad: true } : {}),
      ...(options.commands ? { commands: options.commands } : {}),
    };
    await this.#send('Input.dispatchKeyEvent', params);
  }

  async keyUp(name, modifiers = 0, options = {}) {
    const desc = describeKey(name);
    if (!desc) throw new Error(`不支持的按键名: ${name}`);
    await this.#send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      ...this.#keyBase(desc, modifiers),
      ...(options.isKeypad ? { isKeypad: true } : {}),
    });
  }

  /**
   * 组合键，如 ['Control', 'KeyA']：修饰键逐级按下，主键在最后；
   * Ctrl/Alt/Meta 组合不产生字符（真实键盘如此），Shift 组合按大写字符走。
   */
  async combo(names) {
    const chord = names.map((name) => ({ name, bit: MODIFIER[name] ?? MODIFIER[name.replace(/Left|Right$/, '')] }));
    let mask = 0;
    const pressed = [];
    for (const item of chord) {
      if (!item.bit) continue;
      mask |= item.bit;
      pressed.push(item);
      await this.keyDown(item.name, mask);
    }

    const main = chord.find((item) => !item.bit);
    if (main) {
      const keyName = main.name.startsWith('Key') ? main.name.slice(3).toLowerCase() : main.name;
      const isShortcut = (mask & (MODIFIER.Control | MODIFIER.Alt | MODIFIER.Meta)) !== 0;
      if (isShortcut) {
        await this.keyDown(keyName, mask);
        await this.keyUp(keyName, mask);
      } else {
        const ch = (mask & MODIFIER.Shift) ? keyName.toUpperCase() : keyName;
        await this.char(ch, { modifiers: mask });
      }
    }

    for (const item of [...pressed].reverse()) {
      mask &= ~item.bit;
      await this.keyUp(item.name, mask);
    }
  }

  /** HTML5 拖拽拦截：开启后，真实 drag 会被 Input.dragIntercepted 接管。 */
  async setInterceptDrags(enabled) {
    await this.#send('Input.setInterceptDrags', { enabled });
  }

  /** 把拦截到的拖拽数据投放到目标坐标。 */
  async dispatchDrag(type, x, y, data, modifiers = 0) {
    await this.#send('Input.dispatchDragEvent', { type, x, y, data, modifiers });
  }
}
