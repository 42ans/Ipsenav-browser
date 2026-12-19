/**
 * 录屏（v0.19）：把页面画面录成 .webm。
 *
 * 为什么不用 MediaRecorder：它产出的 WebM 没有 Duration（播放器把时长当 ∞、拖不动进度），
 * 而且隐藏标签里 MediaRecorder 根本不出数据。见 D33。
 *
 * 链路：
 *   1. 开一个离屏的后台窗口，页面是 file:// 的 recorder.html（file:// 是安全上下文，
 *      才拿得到 WebCodecs；后台标签的编码器起不来，所以必须是独立窗口）；
 *   2. 打开时先推一帧并 flush —— Chrome 里第一个 VideoEncoder 只排队不出块，flush 一次才
 *      真正开始工作（实测首次要等几秒，之后是实时的）；这一步叫预热；
 *   3. 主页面开 Page.startScreencast 出 JPEG 帧，按 fps 节流后逐帧推到那个窗口；
 *   4. 窗口里 WebCodecs(VP8) 编码，编码块通过 Runtime.addBinding 实时推回 Node；
 *   5. stop 时 Node 把分块封成带 Duration / Cues 的 WebM（src/webm.js）。
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { FIXTURES_DIR } from './paths.js';
import { Codes, IpsenavError } from './errors.js';
import { muxWebm } from './webm.js';
import { sleep } from './util.js';

const MIN_MS = 200;
const MAX_MS = 600_000;
const RECORDER_PAGE = pathToFileURL(path.join(FIXTURES_DIR, 'recorder.html')).href;
const WARMUP_TIMEOUT_MS = 20_000;
const DEBUG = Boolean(process.env.IPSENAV_RECORD_DEBUG);
const debug = (...args) => {
  if (DEBUG) process.stderr.write(`[record] ${args.join(' ')}\n`);
};

/** 离屏窗口里的编码器：懒配置（第一帧到达时才知道真实尺寸）。 */
const PAGE_SCRIPT = `(() => {
  if (window.__ipsenavRecord) return { ok: true, reused: true };
  if (typeof VideoEncoder !== 'function') {
    return { ok: false, reason: isSecureContext ? 'no-webcodecs' : 'insecure-context' };
  }
  const rec = {
    encoder: null, width: 0, height: 0, frames: 0, keyframes: 0, errors: [],
    busy: 0, flushes: 0, bitrate: 2500000, fps: 10, keyEveryFrames: 20,
  };
  rec.configure = (width, height) => {
    rec.width = width;
    rec.height = height;
    rec.encoder = new VideoEncoder({
      output: (chunk) => {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        let text = '';
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          text += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000));
        }
        try {
          __ipsenavChunk(JSON.stringify({ t: chunk.timestamp, k: chunk.type === 'key' ? 1 : 0, d: btoa(text) }));
        } catch (error) {
          rec.errors.push(String(error));
        }
      },
      error: (error) => { rec.errors.push(String(error)); },
    });
    rec.encoder.configure({
      codec: 'vp8', width, height, bitrate: rec.bitrate, framerate: rec.fps,
      // 软件编码是"立刻可用"的；走硬件/默认路径时，Chrome 里第一个编码器要等 ~5s 才出块。
      hardwareAcceleration: 'prefer-software',
      latencyMode: 'realtime',
    });
  };
  rec.push = async (b64, timestampUs) => {
    if (rec.encoder && rec.encoder.state !== 'configured') return { status: 'closed', queue: -1 };
    if (rec.encoder && rec.encoder.encodeQueueSize > 8) {
      rec.busy += 1;
      return { status: 'busy', queue: rec.encoder.encodeQueueSize };
    }
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    try {
      if (!rec.encoder) rec.configure(bitmap.width, bitmap.height);
      let source = bitmap;
      if (bitmap.width !== rec.width || bitmap.height !== rec.height) {
        const canvas = document.createElement('canvas');
        canvas.width = rec.width;
        canvas.height = rec.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0, rec.width, rec.height);
        source = canvas;
      }
      const keyFrame = rec.frames % rec.keyEveryFrames === 0;
      const frame = new VideoFrame(source, { timestamp: timestampUs, duration: Math.round(1000000 / rec.fps) });
      rec.encoder.encode(frame, { keyFrame });
      frame.close();
      if (keyFrame) rec.keyframes += 1;
      rec.frames += 1;
      return { status: 'ok', queue: rec.encoder.encodeQueueSize };
    } finally {
      bitmap.close();
    }
  };
  rec.flush = async () => {
    if (rec.encoder && rec.encoder.state === 'configured') {
      await rec.encoder.flush();
      rec.flushes += 1;
    }
    return { frames: rec.frames, chunks: null, flushes: rec.flushes };
  };
  rec.finish = async () => {
    if (rec.encoder && rec.encoder.state === 'configured') {
      await rec.encoder.flush();
      rec.encoder.close();
    }
    return {
      frames: rec.frames, keyframes: rec.keyframes, errors: rec.errors,
      busy: rec.busy, flushes: rec.flushes, width: rec.width, height: rec.height,
    };
  };
  rec.stats = () => ({
    frames: rec.frames, keyframes: rec.keyframes, errors: rec.errors, busy: rec.busy,
    flushes: rec.flushes, queue: rec.encoder ? rec.encoder.encodeQueueSize : -1,
    width: rec.width, height: rec.height, state: rec.encoder ? rec.encoder.state : 'none',
  });
  window.__ipsenavRecord = rec;
  return { ok: true };
})()`;

function clampInteger(value, min, max, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `${label} 超出范围：${value}（${min}–${max}）`);
  }
  return Math.round(number);
}

export class Recorder {
  /** @param {import('./session.js').Session} session */
  constructor(session) {
    this.session = session;
    this.state = 'idle';
    this.targetId = null;
    this.recSession = null;
    this.chunks = [];
    this.dropped = 0;
    this.chunkErrors = 0;
    this.startedAt = 0;
    this.width = 0;
    this.height = 0;
    this.fps = 10;
    this.quality = 60;
    this.maxMs = 120_000;
    this.autoStopped = false;
    this.timer = null;
    this.pumping = false;
    this.latest = null;
    this.lastPushAt = 0;
    this.offFrame = null;
    this.offBinding = null;
    this.result = null;
    this.finalizing = null;
    this.warmupMs = null;
    this.kicks = 0;
  }

  get recording() {
    return this.state === 'recording' || this.state === 'starting';
  }

  /** @param {{fps?: number, quality?: number, bitrate?: number, maxMs?: number}} [options] */
  async start(options = {}) {
    if (this.state !== 'idle' && this.state !== 'stopped') {
      throw new IpsenavError(Codes.INVALID_ARGUMENT, '已经在录屏：先 record.stop');
    }

    this.fps = clampInteger(options.fps ?? 10, 1, 30, 'fps');
    this.quality = clampInteger(options.quality ?? 60, 1, 100, 'quality');
    const bitrate = clampInteger(options.bitrate ?? 2_500_000, 200_000, 20_000_000, 'bitrate');
    this.maxMs = clampInteger(options.maxMs ?? 120_000, MIN_MS, MAX_MS, 'maxMs');

    this.state = 'starting';
    this.chunks = [];
    this.dropped = 0;
    this.chunkErrors = 0;
    this.kicks = 0;
    this.warmupMs = null;
    this.autoStopped = false;
    this.result = null;
    this.latest = null;
    this.lastPushAt = 0;

    try {
      await this.session.ensureAlive();
      const viewport = this.session.viewport ?? { w: 1280, h: 800 };
      this.width = Math.max(1, Math.round(viewport.w));
      this.height = Math.max(1, Math.round(viewport.h));

      const created = await this.session.cdp.send('Target.createTarget', {
        url: RECORDER_PAGE,
        newWindow: true,
        // 后台窗口：不抢被录页面的焦点；独立窗口的渲染器才会实时跑编码器。
        background: true,
      });
      this.targetId = created.targetId;
      this.session.recorderTargetId = this.targetId;
      const attached = await this.session.cdp.send('Target.attachToTarget', { targetId: this.targetId, flatten: true });
      this.recSession = attached.sessionId;
      await this.session.cdp.send('Runtime.enable', {}, this.recSession);
      await this.session.cdp.send('Runtime.addBinding', { name: '__ipsenavChunk' }, this.recSession);
      // createTarget 带 URL 时，attach 先于新文档提交完成的情况确实存在。若这时求值，
      // 会落在初始 about:blank（不是安全上下文）并误报 WebCodecs 不可用。等 recorder.html
      // 真正成为当前文档后才注入脚本。
      await this.#waitForRecorderPage(20_000);

      // 窗口挪到屏幕外：仍然"可见"（编码器照跑），但不挡页面、不打扰操作者。
      await this.#moveOffscreen();
      // 新建窗口可能改了焦点：把被录页面拿回前台（不影响录屏窗口继续编码）。
      await this.session.send('Page.bringToFront').catch(() => {});

      const setup = await this.#evaluate(PAGE_SCRIPT, 10_000);
      if (!setup?.ok) {
        throw new IpsenavError(
          Codes.UNSUPPORTED,
          setup?.reason === 'insecure-context'
            ? '录屏页不是安全上下文，WebCodecs 不可用'
            : '当前浏览器不支持 WebCodecs 视频编码（需要 Chrome 94+）',
        );
      }

      this.offBinding = this.session.cdp.on('Runtime.bindingCalled', (params, sessionId) => {
        if (sessionId !== this.recSession) return;
        this.#onChunk(params.payload);
      });

      const encoderConfig = await this.#evaluate(
        `(() => { window.__ipsenavRecord.bitrate = ${bitrate}; window.__ipsenavRecord.fps = ${this.fps}; window.__ipsenavRecord.keyEveryFrames = Math.max(2, ${this.fps} * 2); return true; })()`,
        5_000,
      );
      if (encoderConfig !== true) throw new IpsenavError(Codes.CONTAINER_ERROR, '录屏页配置失败');

      await this.#warmup();

      this.offFrame = this.session.cdp.on('Page.screencastFrame', (params, sessionId) => {
        if (sessionId !== this.session.pageSession) return;
        void this.session.cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }, this.session.pageSession).catch(() => {});
        this.#onFrame(params.data);
      });

      await this.session.send('Page.startScreencast', {
        format: 'jpeg',
        quality: this.quality,
        everyNthFrame: 1,
        maxWidth: this.width,
        maxHeight: this.height,
      });

      this.state = 'recording';
      this.timer = setTimeout(() => {
        this.autoStopped = true;
        this.finalizing = this.#finalize().catch((error) => {
          this.finalizeError = error;
        });
      }, this.maxMs);
      this.timer.unref?.();

      return this.status();
    } catch (error) {
      this.state = 'idle';
      await this.#cleanupTarget();
      throw error;
    }
  }

  async stop() {
    if (this.state === 'idle') throw new IpsenavError(Codes.INVALID_ARGUMENT, '没有在录屏（先 record.start）');
    if (this.state === 'stopped') return this.result;
    if (this.finalizing) return this.finalizing;
    this.finalizing = this.#finalize();
    return this.finalizing;
  }

  status() {
    const running = this.state === 'recording' || this.state === 'starting';
    return {
      recording: running,
      state: this.state,
      startedAt: this.startedAt ? new Date(this.startedAt).toISOString() : null,
      frames: this.chunks.length,
      dropped: this.dropped,
      durationMs: running ? Date.now() - this.startedAt : this.result?.durationMs ?? 0,
      width: this.width,
      height: this.height,
      fps: this.fps,
      maxMs: this.maxMs,
      ...(this.warmupMs === null ? {} : { warmupMs: this.warmupMs }),
      ...(this.kicks > 0 ? { encoderKicks: this.kicks } : {}),
      ...(this.result
        ? { finished: { bytes: this.result.bytes, frames: this.result.frames, durationMs: this.result.durationMs } }
        : {}),
    };
  }

  /** 会话关闭前调用：能停就停，然后清掉录屏窗口。 */
  async dispose() {
    if (this.state === 'recording' || this.state === 'starting') {
      this.autoStopped = false;
      await this.#finalize().catch(() => {});
    } else if (this.state === 'stopping' && this.finalizing) {
      await this.finalizing.catch(() => {});
    }
    await this.#cleanupTarget();
  }

  /**
   * 预热：Chrome 里第一个 VideoEncoder 只排队、不出块，一次 flush 才把它踢起来。
   * 先推一帧（时间戳 0），等它真正吐出一个编码块；失败也不致命，后面还会踢。
   */
  async #warmup() {
    const started = Date.now();
    try {
      const first = await this.session.screenshot({ format: 'jpeg', quality: this.quality });
      const pushed = await this.#evaluate(
        `window.__ipsenavRecord.push(${JSON.stringify(first.toString('base64'))}, 0)`,
        20_000,
      );
      if (pushed?.status !== 'ok') throw new Error(`预热推帧失败: ${pushed?.status ?? 'unknown'}`);
      await this.#evaluate('window.__ipsenavRecord.flush()', WARMUP_TIMEOUT_MS);
    } catch (error) {
      this.warmupError = error.message;
    }
    this.warmupMs = Date.now() - started;
    this.startedAt = Date.now();
    debug('warmup', this.warmupMs, 'ms', this.warmupError ? `(${this.warmupError})` : '');
  }

  #onChunk(payload) {
    try {
      const parsed = JSON.parse(payload ?? '');
      const data = Buffer.from(parsed?.d ?? '', 'base64');
      if (data.length === 0) return;
      this.chunks.push({
        timestampMs: Math.max(0, Math.round((Number(parsed.t) || 0) / 1000)),
        keyframe: parsed.k === 1,
        data,
      });
    } catch {
      this.chunkErrors += 1;
    }
  }

  #onFrame(data) {
    if (this.state !== 'recording') return;
    const now = Date.now();
    if (now - this.lastPushAt < 1000 / this.fps) {
      this.dropped += 1;
      return;
    }
    this.lastPushAt = now;
    if (this.latest) this.dropped += 1;
    this.latest = data;
    void this.#pump();
  }

  async #pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.latest && this.state === 'recording') {
        const data = this.latest;
        this.latest = null;
        const timestampUs = Math.max(0, (Date.now() - this.startedAt) * 1000);
        try {
          const pushed = await this.#evaluate(
            `window.__ipsenavRecord.push(${JSON.stringify(data)}, ${timestampUs})`,
            15_000,
          );
          debug('push', pushed?.status, 'queue', pushed?.queue, 'at', Date.now() - this.startedAt, 'ms');
          if (pushed?.status !== 'ok') this.dropped += 1;
          if ((pushed?.queue ?? 0) > 6) await this.#kick();
        } catch (error) {
          this.pushError = error;
          this.dropped += 1;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  /** 队列积压时手动 flush 一次：把编码器推着走，避免无限排队。 */
  async #kick() {
    this.kicks += 1;
    try {
      await this.#evaluate('window.__ipsenavRecord.flush()', 20_000);
    } catch (error) {
      this.kickError = error.message;
    }
  }

  async #finalize() {
    if (this.state === 'stopped') return this.result;
    this.state = 'stopping';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;

    try {
      await this.session.send('Page.stopScreencast');
    } catch {
      // 页面没了：帧已经收下的照样能封
    }
    this.offFrame?.();
    this.offFrame = null;

    while (this.pumping) await sleep(20);

    let stats = null;
    try {
      stats = await this.#evaluate('window.__ipsenavRecord.finish()', 30_000);
    } catch (error) {
      this.finishError = error;
    }
    this.offBinding?.();
    this.offBinding = null;

    const chunks = this.chunks;
    if (chunks.length === 0) {
      await this.#cleanupTarget();
      this.state = 'stopped';
      throw this.finishError ?? new IpsenavError(
        Codes.UNSUPPORTED,
        '没有录到画面：页面在录屏期间没有重绘，或浏览器不支持 WebCodecs',
      );
    }

    const width = stats?.width || this.width;
    const height = stats?.height || this.height;
    const durationMs = chunks[chunks.length - 1].timestampMs + Math.round(1000 / this.fps);
    const buffer = muxWebm({ width, height, chunks, durationMs, fps: this.fps });

    this.result = {
      buffer,
      format: 'webm',
      bytes: buffer.length,
      frames: chunks.length,
      keyframes: chunks.filter((chunk) => chunk.keyframe).length,
      dropped: this.dropped,
      durationMs,
      elapsedMs: Math.max(0, Date.now() - this.startedAt),
      width,
      height,
      fps: this.fps,
      warmupMs: this.warmupMs,
      autoStopped: this.autoStopped,
      ...(this.kicks > 0 ? { encoderKicks: this.kicks } : {}),
      ...(Array.isArray(stats?.errors) && stats.errors.length > 0 ? { encoderErrors: stats.errors.slice(0, 5) } : {}),
      ...(this.chunkErrors > 0 ? { chunkErrors: this.chunkErrors } : {}),
    };

    await this.#cleanupTarget();
    this.state = 'stopped';
    return this.result;
  }

  async #moveOffscreen() {
    try {
      const { windowId } = await this.session.cdp.send('Browser.getWindowForTarget', { targetId: this.targetId });
      await this.session.cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left: -2400, top: -2400 },
      });
    } catch {
      // 有些平台不支持窗口定位：录屏不依赖窗口位置。
    }
  }

  async #cleanupTarget() {
    if (this.targetId === null) return;
    const targetId = this.targetId;
    this.targetId = null;
    this.recSession = null;
    try {
      await this.session.cdp?.send('Target.closeTarget', { targetId });
    } catch {
      // 浏览器已经没了
    }
    if (this.session.recorderTargetId === targetId) this.session.recorderTargetId = null;
  }

  async #evaluate(expression, timeoutMs = 10_000) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new IpsenavError(Codes.TIMEOUT, `录屏页求值超时（${timeoutMs}ms）`)), timeoutMs);
    });
    try {
      const result = await Promise.race([
        this.session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, this.recSession),
        timeout,
      ]);
      if (result.exceptionDetails) {
        const text = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? '录屏页脚本异常';
        throw new IpsenavError(Codes.EVAL_ERROR, text.split('\n')[0]);
      }
      return result.result?.value;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #waitForRecorderPage(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const result = await this.session.send('Runtime.evaluate', {
          expression: `({
            ready: document.readyState,
            recorder: location.protocol === 'file:' && location.pathname.endsWith('/recorder.html'),
          })`,
          returnByValue: true,
        }, this.recSession);
        const value = result.result?.value;
        if (value?.recorder && value.ready !== 'loading') return;
      } catch {
        // 文档切换时默认执行上下文会短暂不可用，重试到目标页提交。
      }
      await sleep(50);
    }
    throw new IpsenavError(Codes.TIMEOUT, '录屏页没有在限定时间内加载完成');
  }
}
