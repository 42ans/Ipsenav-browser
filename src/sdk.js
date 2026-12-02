/**
 * 参考 SDK：证明"宿主可以是任意语言"——这里只是把 NDJSON 包成一个类。
 * 其它语言照这个写 30 行即可。
 */

import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAME } from './identity.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.js');

export class IpsenavClient {
  constructor({ command = process.execPath, args = [CLI, 'serve'], cwd } = {}) {
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async start() {
    this.proc = spawn(this.command, this.args, {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    });

    const rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message);
        error.code = message.error.data?.code ?? 'INTERNAL';
        error.data = message.error.data;
        entry.reject(error);
      } else {
        entry.resolve(message.result);
      }
    });

    this.proc.once('exit', (code) => {
      for (const { reject } of this.pending.values()) reject(new Error(`${NAME} serve 退出（code ${code}）`));
      this.pending.clear();
    });

    return this;
  }

  call(method, params = {}) {
    if (!this.proc?.stdin.writable) return Promise.reject(new Error('未启动'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  version() {
    return this.call('protocol/version');
  }

  open(params = {}) {
    return this.call('session.open', params);
  }

  /** 列出持久 profile（名字、路径、最后使用、占用状态）。 */
  profileList() {
    return this.call('profile.list');
  }

  /** 删除一个持久 profile；被占用时会报 PROFILE_BUSY。 */
  profileRemove(name) {
    return this.call('profile.remove', { name });
  }

  /**
   * 把浏览器扩展导出的登录态写入一个持久 profile（不需要密码）。
   * text 是扩展导出的 JSON；返回统计，不含任何 cookie 值。
   */
  profileImportCookies(profile, text, options = {}) {
    return this.call('profile.importCookies', { profile, text, ...options });
  }

  /**
   * 内置登录窗口（v0.17）：打开一个可见的临时浏览器，让用户在里面登录。
   * 登录完成后调用 `loginCommit(loginId)` 把 cookie 写进 profile；放弃用 `loginCancel`。
   */
  loginBegin(params = {}) {
    return this.call('login.begin', params);
  }

  loginCommit(loginId, options = {}) {
    return this.call('login.commit', { loginId, ...options });
  }

  loginCancel(loginId) {
    return this.call('login.cancel', { loginId });
  }

  /**
   * 远程视图（v0.18）：把登录窗口的一帧截图读出来给宿主显示（D31）。
   * 返回 `{data(JPEG base64), w, h, dpr, title, url}`；宿主自己决定画在哪。
   */
  loginView(loginId) {
    return this.call('login.view', { loginId });
  }

  /** 把宿主页面采集的输入事件转发给登录窗口（鼠标/键盘/文本）。 */
  loginInput(loginId, events) {
    return this.call('login.input', { loginId, events });
  }

  /** 登录窗口的地址栏。 */
  loginNavigate(loginId, url) {
    return this.call('login.navigate', { loginId, url });
  }

  /** 显式恢复：浏览器崩溃后重建会话并回到中断前 URL（不重放动作）。 */
  recover(sessionId, options = {}) {
    return this.call('session.recover', { sessionId, ...options });
  }

  /** 凭据库：list/set/remove（值只进管道，不落日志）。 */
  vaultList() {
    return this.call('vault.list');
  }

  vaultSet(name, value) {
    return this.call('vault.set', { name, value });
  }

  vaultRemove(name) {
    return this.call('vault.remove', { name });
  }

  act(sessionId, steps, options = {}) {
    return this.call('act', { sessionId, steps, ...options });
  }

  observe(sessionId, options = {}) {
    return this.call('observe', { sessionId, ...options });
  }

  /** 结构化抽取（选择器 / label / 表格 / 链接 / 正文），不经过模型。 */
  extract(sessionId, spec = {}) {
    return this.call('extract', { sessionId, ...spec });
  }

  /** 取事件增量：传上次结果里的 seq 就是 only-new。 */
  events(sessionId, options = {}) {
    return this.call('events', { sessionId, ...options });
  }

  eventsSubscribe(sessionId, topics = ['network']) {
    return this.call('events.subscribe', { sessionId, topics });
  }

  state(sessionId) {
    return this.call('state', { sessionId });
  }

  screenshot(sessionId, options = {}) {
    return this.call('screenshot', { sessionId, ...options });
  }

  async close(sessionId) {
    return this.call('session.close', { sessionId });
  }

  async stop() {
    if (!this.proc) return;

    // 先请服务端收尾（关会话），再关 stdin；否则子进程被强杀会留下孤儿浏览器。
    try {
      await Promise.race([this.call('shutdown'), new Promise((resolve) => setTimeout(resolve, 800))]);
    } catch {
      // 服务端可能已经退出
    }

    try {
      this.proc.stdin.end();
    } catch {
      // ignore
    }

    if (this.proc.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            this.proc.kill();
          } catch {
            // ignore
          }
          resolve();
        }, 15000);
        this.proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    this.proc = null;
  }
}
