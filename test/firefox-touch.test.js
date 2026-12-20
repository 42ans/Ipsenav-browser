/**
 * Firefox 触摸主设备：启动偏好一次生效，媒体查询、maxTouchPoints、触摸事件与
 * 移动视口必须一致。普通会话不能中途切换，错误里给出重启与 Chromium 回退路径。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { listenSafe } from '../test-support/listen.js';

const firefoxPath = process.env.IPSENAV_FIREFOX;
const driverPath = process.env.IPSENAV_GECKODRIVER;
const supported = process.platform === 'linux' && process.arch === 'x64';
const available = supported && Boolean(firefoxPath && driverPath && existsSync(firefoxPath) && existsSync(driverPath));
const skip = available ? false : supported ? '需要设置 IPSENAV_FIREFOX 与 IPSENAV_GECKODRIVER 指向真实 Firefox 与 geckodriver' : 'Firefox 后端当前仅支持 Linux x64';

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-firefox-touch-'));
process.env.IPSENAV_HOME = HOME;
process.env.IPSENAV_BROWSER_MODE = 'firefox';
delete process.env.IPSENAV_FIREFOX_TOUCH;

const { Session } = available ? await import('../src/session.js') : {};

let server;
let origin;
test.before(async () => {
  if (!available) return;
  server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Touch</title>
      <button id="touch" style="width:180px;height:80px">touch me</button>
      <script>
        window.__touchEvents = [];
        for (const type of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'click']) {
          addEventListener(type, (event) => window.__touchEvents.push(type + ':' + (event.pointerType || event.type)), true);
        }
      </script>`);
  });
  origin = `http://127.0.0.1:${await listenSafe(server)}`;
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(HOME, { recursive: true, force: true }).catch(() => {});
});

test('Firefox：touch:true 会话的触摸特征、事件与设备视口一致，普通会话明确拒绝', { skip }, async () => {
  const normal = await Session.open({ mode: 'headless' });
  try {
    await assert.rejects(
      normal.setViewport({ device: 'iphone-13' }),
      (error) => error.code === 'UNSUPPORTED' && /IPSENAV_FIREFOX_TOUCH=1/.test(error.message) && /Chromium/.test(error.message),
    );
  } finally {
    await normal.close().catch(() => {});
  }

  const session = await Session.open({ mode: 'headless', touch: true });
  try {
    const features = await session.eval(`({
      touchStart: 'ontouchstart' in window,
      maxTouchPoints: navigator.maxTouchPoints,
      coarse: matchMedia('(pointer: coarse)').matches,
      fine: matchMedia('(pointer: fine)').matches,
      hoverNone: matchMedia('(hover: none)').matches,
      anyCoarse: matchMedia('(any-pointer: coarse)').matches,
      touchEvent: typeof TouchEvent,
    })`);
    assert.deepEqual(features, {
      touchStart: true,
      maxTouchPoints: 5,
      coarse: true,
      fine: false,
      hoverNone: true,
      anyCoarse: true,
      touchEvent: 'function',
    });

    const viewport = await session.setViewport({ device: 'iphone-13' });
    assert.equal(viewport.touch, true);
    assert.equal(viewport.mobile, true);
    assert.equal(viewport.maxTouchPoints, 5);
    assert.equal(viewport.w, 390);
    assert.equal(viewport.h, 844);
    assert.equal(viewport.dpr, 3);
    assert.equal(viewport.device, 'iphone-13');

    await session.navigate(origin + '/');
    const measured = await session.eval('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, coarse: matchMedia("(pointer: coarse)").matches })');
    assert.equal(measured.w, 390);
    assert.equal(measured.h, 844);
    assert.equal(measured.dpr, 3);
    assert.equal(measured.coarse, true);

    await session.bidi.send('input.performActions', {
      context: session.activeContext,
      actions: [{
        type: 'pointer',
        id: 'finger',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', x: 80, y: 40, duration: 0, origin: 'viewport' },
          { type: 'pointerDown', button: 0, width: 1, height: 1, pressure: 0.5 },
          { type: 'pause', duration: 50 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    const events = await session.eval('window.__touchEvents');
    assert.ok(events.includes('touchstart:touchstart'));
    assert.ok(events.includes('touchend:touchend'));
    assert.ok(events.some((event) => event.startsWith('pointerdown:touch')));
    assert.ok(events.some((event) => event.startsWith('click:touch')));

    await assert.rejects(
      session.setViewport({ width: 390, height: 844, touch: true, maxTouchPoints: 2 }),
      (error) => error.code === 'UNSUPPORTED' && /固定为 5/.test(error.message),
    );
    const reset = await session.setViewport({ reset: true });
    assert.equal(reset.reset, true);
    assert.equal(reset.touch, true);
    assert.equal(reset.w, session.baseViewport.w);
    assert.notEqual(reset.w, 390);
  } finally {
    await session.close().catch(() => {});
  }
});
