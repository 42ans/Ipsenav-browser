import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { IpsenavClient } from '../src/sdk.js';
import { FIXTURES_DIR } from '../src/paths.js';
import { imageSize } from '../src/image.js';
import { listenSafe } from '../test-support/listen.js';

const LONG = pathToFileURL(path.join(FIXTURES_DIR, 'long.html')).href;
const CANVAS = pathToFileURL(path.join(FIXTURES_DIR, 'canvas.html')).href;
const OUT_DIR = path.join(os.tmpdir(), `ipsenav-media-test-${process.pid}`);

let client;
let sessionId;

test.before(async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  client = await new IpsenavClient().start();
  const opened = await client.open({ headless: true, width: 1280, height: 800, url: LONG });
  sessionId = opened.sessionId;
});

test.after(async () => {
  await client?.stop();
  rmSync(OUT_DIR, { recursive: true, force: true });
});

/* ------------------------------ 截图 ------------------------------ */

test('screenshot：默认截视口，落盘并回尺寸', async () => {
  const target = path.join(OUT_DIR, 'viewport.png');
  const result = await client.screenshot(sessionId, { saveTo: target });

  assert.equal(result.format, 'png');
  assert.equal(result.mimeType, 'image/png');
  assert.ok(result.bytes > 1000, `bytes=${result.bytes}`);
  assert.deepEqual([result.width, result.height], [1280, 800]);
  assert.deepEqual(imageSize(readFileSync(target)), { format: 'png', width: 1280, height: 800 });
  assert.equal(result.path, target);
  assert.ok(!result.base64, '指定 saveTo 时不回 base64');
  assert.match(result.page.url, /long\.html$/);
});

test('screenshot：fullPage 截整个文档（比视口高）', async () => {
  const target = path.join(OUT_DIR, 'full.png');
  const result = await client.screenshot(sessionId, { saveTo: target, fullPage: true });

  // 有滚动条时文档宽度会比视口窄几个像素（1265 ≈ 1280 - 滚动条）。
  assert.ok(result.width >= 1200, `width=${result.width}`);
  assert.ok(result.height > 800, `fullPage 高度应超过视口: ${result.height}`);
  assert.ok(!result.clamped, '这个页面不该触发截断');
  const size = imageSize(readFileSync(target));
  assert.equal(size.format, 'png');
  assert.equal(size.width, result.width);
  assert.equal(size.height, result.height);
});

test('screenshot：selector 截单个元素', async () => {
  const target = path.join(OUT_DIR, 'element.png');
  const result = await client.screenshot(sessionId, { saveTo: target, selector: '#section-3' });

  // .band 固定 320px 高、占满宽度
  assert.equal(result.width, 1280);
  assert.equal(result.height, 320);
  assert.ok(result.clip, '应回报裁切框');
  assert.ok(result.clip.y >= 320 * 2, `元素在下方，y=${result.clip.y}`);
});

test('screenshot：clip 精确裁剪 + jpeg 质量', async () => {
  const target = path.join(OUT_DIR, 'clip.jpg');
  const result = await client.screenshot(sessionId, {
    saveTo: target,
    format: 'jpeg',
    quality: 70,
    clip: { x: 10, y: 20, width: 300, height: 120 },
  });

  assert.equal(result.format, 'jpeg');
  assert.deepEqual([result.width, result.height], [300, 120]);
  const size = imageSize(readFileSync(target));
  assert.equal(size.format, 'jpeg');
  assert.deepEqual([size.width, size.height], [300, 120]);
});

test('screenshot：clip 数组 [x, y, w, h] 是对象写法的语法糖', async () => {
  const target = path.join(OUT_DIR, 'clip-array.png');
  const result = await client.screenshot(sessionId, {
    saveTo: target,
    clip: [10, 20, 300, 120],
  });

  assert.deepEqual([result.width, result.height], [300, 120]);
  assert.deepEqual(
    { x: result.clip.x, y: result.clip.y, width: result.clip.width, height: result.clip.height },
    { x: 10, y: 20, width: 300, height: 120 },
  );
  const size = imageSize(readFileSync(target));
  assert.deepEqual([size.width, size.height], [300, 120]);
});

test('screenshot：未知选择器报 TARGET_NOT_FOUND，坏 clip 报 INVALID_ARGUMENT', async () => {
  await assert.rejects(
    () => client.screenshot(sessionId, { selector: '#does-not-exist' }),
    (error) => error.code === 'TARGET_NOT_FOUND',
  );
  await assert.rejects(
    () => client.screenshot(sessionId, { clip: { x: 0, y: 0, width: 0, height: 10 } }),
    (error) => error.code === 'INVALID_ARGUMENT',
  );
});

/* ------------------------------ 录屏 ------------------------------ */

/** 带 Range 的静态文件服务：Chrome 拖动进度条要靠它。 */
function serveVideo(file) {
  const size = statSync(file).size;
  return http.createServer((request, response) => {
    if (request.url === '/movie.webm') {
      const range = request.headers.range;
      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range);
        const start = Number(match[1]);
        const end = match[2] ? Number(match[2]) : size - 1;
        response.writeHead(206, {
          'Content-Type': 'video/webm',
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
        });
        createReadStream(file, { start, end }).pipe(response);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': size, 'Accept-Ranges': 'bytes' });
      createReadStream(file).pipe(response);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><meta charset=utf-8><video id="movie" muted playsinline preload="auto" src="/movie.webm"></video>');
  });
}

test('record：录一段 → 写 webm → Chrome 能解码、能拖动', async () => {
  await client.act(sessionId, [{ op: 'navigate', url: CANVAS }]);
  await client.act(sessionId, [
    {
      op: 'eval',
      expression: `(() => {
        const canvas = document.getElementById('canvas');
        const ctx = canvas.getContext('2d');
        let step = 0;
        setInterval(() => {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, 800, 500);
          ctx.fillStyle = '#1a73e8';
          ctx.fillRect(40, 40, 120, 52);
          ctx.fillStyle = '#d93025';
          ctx.fillRect((step = (step + 17) % 700), 320, 60, 60);
        }, 30);
        return true;
      })()`,
    },
  ]);

  const target = path.join(OUT_DIR, 'recording.webm');
  const started = await client.recordStart(sessionId, { fps: 10, maxMs: 20000 });
  assert.equal(started.recording, true);
  assert.equal(started.fps, 10);
  assert.deepEqual([started.width, started.height], [1280, 800]);

  await new Promise((resolve) => setTimeout(resolve, 1600));
  const status = await client.recordStatus(sessionId);
  assert.equal(status.recording, true);
  assert.ok(status.frames >= 5, `frames=${status.frames}`);

  const result = await client.recordStop(sessionId, target);
  assert.equal(result.format, 'webm');
  assert.equal(result.path, target);
  assert.ok(result.bytes > 4000, `bytes=${result.bytes}`);
  assert.ok(result.frames >= 8, `frames=${result.frames}`);
  assert.ok(result.keyframes >= 1);
  assert.ok(result.durationMs >= 1400, `durationMs=${result.durationMs}`);
  assert.deepEqual([result.width, result.height], [1280, 800]);

  const buffer = readFileSync(target);
  assert.equal(buffer.subarray(0, 4).toString('hex'), '1a45dfa3', 'EBML magic');
  assert.ok(existsSync(target));

  // 让 Chrome 自己解码：时长、尺寸、拖动、两帧内容不同。
  const server = serveVideo(target);
  const base = `http://127.0.0.1:${await listenSafe(server)}`;
  try {
    await client.act(sessionId, [{ op: 'navigate', url: `${base}/page` }]);

    const video = await client.call('eval', {
      sessionId,
      awaitPromise: true,
      expression: `(async () => {
        const movie = document.getElementById('movie');
        await new Promise((resolve, reject) => {
          if (movie.readyState >= 1) return resolve();
          movie.onloadedmetadata = resolve;
          movie.onerror = () => reject(new Error('video error ' + (movie.error && movie.error.code)));
          setTimeout(() => reject(new Error('metadata timeout')), 8000);
        });
        const sample = async (time) => {
          movie.currentTime = time;
          await new Promise((resolve) => {
            movie.addEventListener('seeked', resolve, { once: true });
            setTimeout(resolve, 3000);
          });
          const canvas = document.createElement('canvas');
          canvas.width = movie.videoWidth;
          canvas.height = movie.videoHeight;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(movie, 0, 0);
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let sum = 0;
          for (let index = 0; index < data.length; index += 997) sum = (sum + data[index]) % 1000000007;
          return sum;
        };
        const first = await sample(0.2);
        const later = await sample(Math.min(1.2, movie.duration - 0.2));
        return {
          duration: movie.duration,
          width: movie.videoWidth,
          height: movie.videoHeight,
          seekable: movie.seekable.length,
          currentTime: movie.currentTime,
          error: movie.error ? movie.error.code : null,
          first,
          later,
        };
      })()`,
      awaitPromise: true,
    });
    const info = video.value;
    assert.equal(info.error, null);
    assert.deepEqual([info.width, info.height], [1280, 800]);
    assert.ok(Math.abs(info.duration - result.durationMs / 1000) < 0.35, `duration=${info.duration}`);
    assert.ok(info.seekable >= 1, 'seekable 应至少有一段');
    assert.ok(info.currentTime > 0.1, `currentTime=${info.currentTime}`);
    assert.notEqual(info.first, info.later, '两个时间点的画面应该不同（确实在动）');
  } finally {
    // video 元素会保持 keep-alive 连接，先断开再 close，否则 close 要等它自己超时。
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('record：没在录时 stop 报 INVALID_ARGUMENT；重复 start 也报错', async () => {
  const fresh = await client.open({ headless: true, width: 900, height: 600, url: CANVAS });
  try {
    await assert.rejects(
      () => client.recordStop(fresh.sessionId, path.join(OUT_DIR, 'never.webm')),
      (error) => error.code === 'INVALID_ARGUMENT',
    );

    const started = await client.recordStart(fresh.sessionId, { fps: 5, maxMs: 600000 });
    assert.equal(started.recording, true);
    await assert.rejects(() => client.recordStart(fresh.sessionId, { fps: 5 }), (error) => error.code === 'INVALID_ARGUMENT');
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stopped = await client.recordStop(fresh.sessionId, path.join(OUT_DIR, 'second.webm'));
    assert.ok(stopped.frames >= 2, `frames=${stopped.frames}`);
  } finally {
    await client.close(fresh.sessionId);
  }
});
