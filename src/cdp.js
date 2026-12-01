/**
 * 极简 CDP 客户端：Node 24 自带 WebSocket，零依赖。
 * 支持 flat session（sessionId 随命令下发）。
 */

export class CDP {
  /** @param {string} url browser 或 page 的 webSocketDebuggerUrl */
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.closeReason = null;
    this.closeHandlers = new Set();
  }

  async connect(timeoutMs = 15000) {
    const ws = new WebSocket(this.url);
    this.ws = ws;

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP 连接超时: ${this.url}`)), timeoutMs);
      const done = (fn) => {
        clearTimeout(timer);
        fn();
      };
      ws.addEventListener('open', () => done(resolve), { once: true });
      ws.addEventListener('error', () => done(() => reject(new Error(`CDP 连接失败: ${this.url}`))), { once: true });
    });

    ws.addEventListener('message', (event) => this.#onMessage(event.data));
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) {
        reject(new Error(this.closeReason ?? 'CDP 连接已关闭'));
      }
      this.pending.clear();
      for (const handler of this.closeHandlers) {
        try {
          handler(this.closeReason);
        } catch {
          // 关闭回调异常不应影响其他订阅者
        }
      }
    });

    return this;
  }

  /** 订阅"连接关闭"（进程崩溃、端口断开都会走到这里）。返回取消函数。 */
  onClose(handler) {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  #onMessage(raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
    } catch {
      return;
    }

    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message ?? 'CDP 调用失败');
        error.code = message.error.code;
        error.data = message.error.data;
        entry.reject(error);
      } else {
        entry.resolve(message.result ?? {});
      }
      return;
    }

    if (message.method) {
      const handlers = this.listeners.get(message.method);
      if (handlers) {
        for (const handler of handlers) {
          try {
            handler(message.params ?? {}, message.sessionId);
          } catch {
            // 监听器异常不应影响 CDP 主循环
          }
        }
      }
    }
  }

  /**
   * 发送一条 CDP 命令。
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId] flat session
   */
  send(method, params = {}, sessionId) {
    if (!this.ws || this.closed) {
      return Promise.reject(new Error(this.closeReason ?? 'CDP 未连接'));
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时: ${method}`));
      }, 30000);

      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });

      try {
        this.ws.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /**
   * 不等回应地发送一条命令（用于高频输入事件）。
   * 失败不会抛给调用方——需要确认顺序时用 flush()。
   */
  sendFast(method, params = {}, sessionId) {
    if (!this.ws || this.closed) return;
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // 连接已断，交给 flush/后续命令暴露
    }
  }

  /** 订阅 CDP 事件，返回取消函数。 */
  on(method, handler) {
    const set = this.listeners.get(method) ?? new Set();
    set.add(handler);
    this.listeners.set(method, set);
    return () => set.delete(handler);
  }

  async close(reason = '主动关闭') {
    this.closeReason = reason;
    if (!this.ws) return;
    try {
      this.ws.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.closed = true;
  }
}
