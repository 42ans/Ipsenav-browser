/**
 * DSH 内嵌登录视图（v0.2，D31）。
 *
 * 背景：登录窗口原来是一个真实 OS 窗口，必须弹到用户桌面。DSH 本身是 Web 应用，
 * 所以改成"帧 + 输入"：本服务把 Ipsenav 登录窗口的 JPEG 帧给 DSH 页面，页面里的
 * 鼠标/键盘再经 Ipsenav RPC 转发回 Chrome。窗口因此不再需要可见（isolated 桌面即可）。
 *
 * 边界与安全：
 * - 只监听 127.0.0.1，端口默认 18321（IPSENAV_VIEWER_PORT 可改）；页面地址带一次性 token。
 * - 跨域只允许配置的 DSH origin（默认 http://127.0.0.1:2026），CLI 自己打开页面不受影响。
 * - 帧与输入不落盘、不打印；但密码按键会经过本进程内存——这是与"真实窗口"相比的
 *   信任边界变化，已写进文档，由用户决定用不用。
 * - 只有存在待登录窗口（login.begin 之后）时才有帧；commit / cancel 后 /active 立即变 false。
 */

import http from 'node:http';
import crypto from 'node:crypto';

export const DEFAULT_VIEWER_PORT = 18321;
export const DEFAULT_ALLOW_ORIGIN = 'http://127.0.0.1:2026';

const MAX_BODY_BYTES = 512 * 1024;

/** 一帧最多缓存 500ms，避免同一瞬间多个轮询打穿到 RPC。 */
const FRAME_CACHE_MS = 500;

export function createViewer({ rpc, port = DEFAULT_VIEWER_PORT, allowOrigin = DEFAULT_ALLOW_ORIGIN, onClosed = () => {} } = {}) {
  let server = null;
  let active = null;
  let cachedFrame = null;
  let cachedAt = 0;
  let closing = false;

  const listener = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const origin = req.headers.origin;
    if (origin && origin === allowOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'content-type');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }

    const deny = () => reply(res, 403, { error: 'forbidden' });

    const token = url.searchParams.get('token');
    const authed = Boolean(active && token && token === active.token);

    if (url.pathname === '/active' && req.method === 'GET') {
      const body = active
        ? { active: true, loginId: active.loginId, profile: active.profile, url: viewerUrl(active.token), startedAt: active.startedAt }
        : { active: false };
      reply(res, 200, body);
      return;
    }

    if (url.pathname === '/view' && req.method === 'GET') {
      if (!authed) return deny();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(PAGE_HTML.replace('__TOKEN__', active.token));
      return;
    }

    if (url.pathname === '/frame' && req.method === 'GET') {
      if (!authed) return deny();
      handleFrame(res).catch((error) => reply(res, 502, { error: error.message }));
      return;
    }

    if (url.pathname === '/input' && req.method === 'POST') {
      if (!authed) return deny();
      readJson(req)
        .then((body) => rpc.call('login.input', { loginId: active.loginId, events: body.events }))
        .then((result) => reply(res, 200, result))
        .catch((error) => reply(res, 400, { error: error.message }));
      return;
    }

    if (url.pathname === '/navigate' && req.method === 'POST') {
      if (!authed) return deny();
      readJson(req)
        .then((body) => rpc.call('login.navigate', { loginId: active.loginId, url: body.url }))
        .then((result) => reply(res, 200, result))
        .catch((error) => reply(res, 400, { error: error.message }));
      return;
    }

    if (url.pathname === '/commit' && req.method === 'POST') {
      if (!authed) return deny();
      const loginId = active.loginId;
      rpc
        .call('login.commit', { loginId })
        .then((result) => {
          close();
          onClosed('commit', result);
          reply(res, 200, {
            profile: result.profile,
            imported: result.imported,
            verified: result.verified,
            domains: result.domains,
            sessionConverted: result.sessionConverted,
          });
        })
        .catch((error) => reply(res, 400, { error: error.message }));
      return;
    }

    if (url.pathname === '/cancel' && req.method === 'POST') {
      if (!authed) return deny();
      const loginId = active.loginId;
      rpc
        .call('login.cancel', { loginId })
        .then(() => {
          close();
          onClosed('cancel', { loginId });
          reply(res, 200, { cancelled: true });
        })
        .catch((error) => reply(res, 400, { error: error.message }));
      return;
    }

    reply(res, 404, { error: 'not found' });
  };

  async function handleFrame(res) {
    if (Date.now() - cachedAt < FRAME_CACHE_MS && cachedFrame) {
      reply(res, 200, cachedFrame);
      return;
    }
    const frame = await rpc.call('login.view', { loginId: active.loginId });
    if (active) {
      cachedFrame = frame;
      cachedAt = Date.now();
    }
    reply(res, 200, frame);
  }

  function reply(res, status, body) {
    if (res.headersSent) return;
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  }

  function viewerUrl(token) {
    return `http://127.0.0.1:${port}/view?token=${encodeURIComponent(token)}`;
  }

  return {
    get enabled() {
      return Boolean(server);
    },
    get active() {
      return active ? { loginId: active.loginId, profile: active.profile, url: viewerUrl(active.token) } : null;
    },
    get port() {
      return server?.address()?.port ?? null;
    },
    async start() {
      if (server) return this.port;
      server = http.createServer(listener);
      server.on('error', (error) => {
        server = null;
        throw error;
      });
      await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
        server.listen(port, '127.0.0.1');
      });
      return this.port;
    },
    /** 标记一个待登录窗口；返回 DSH 页面应该打开的地址。 */
    open({ loginId, profile }) {
      active = {
        loginId,
        profile: profile ?? null,
        token: crypto.randomBytes(24).toString('hex'),
        startedAt: new Date().toISOString(),
      };
      cachedFrame = null;
      cachedAt = 0;
      return viewerUrl(active.token);
    },
    close,
    stop() {
      close();
      const current = server;
      server = null;
      if (!current) return Promise.resolve();
      return new Promise((resolve) => current.close(() => resolve())).then(() => undefined);
    },
  };

  function close() {
    if (closing) return;
    closing = true;
    active = null;
    cachedFrame = null;
    cachedAt = 0;
    closing = false;
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(new Error(`JSON 解析失败：${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

/** 页面是自足的：canvas 画帧，事件经 fetch 回传；不依赖任何外部资源。 */
const PAGE_HTML = String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ipsenav 登录</title>
<style>
  :root { color-scheme: dark; }
  html, body { margin: 0; height: 100%; background: #0e0f12; color: #e6e7ea;
    font: 13px/1.45 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
  #bar { display: flex; gap: 8px; align-items: center; padding: 8px 10px;
    background: #17181c; border-bottom: 1px solid #26282e; }
  #url { flex: 1; min-width: 0; background: #0e0f12; border: 1px solid #2a2d34; color: #e6e7ea;
    border-radius: 6px; padding: 6px 8px; font: 12px ui-monospace, Consolas, monospace; }
  button { background: #2b2f38; border: 1px solid #3a3f4a; color: #e6e7ea; border-radius: 6px;
    padding: 6px 10px; cursor: pointer; font: inherit; white-space: nowrap; }
  button:hover { background: #343944; }
  button.primary { background: #2f6fed; border-color: #2f6fed; }
  button.primary:hover { background: #3b7bf5; }
  #stage { position: absolute; inset: 45px 0 27px 0; display: flex; align-items: center;
    justify-content: center; background: #0b0c0f; overflow: hidden; }
  #cv { max-width: 100%; max-height: 100%; background: #fff; box-shadow: 0 0 0 1px #26282e;
    outline: none; cursor: default; }
  #status { position: absolute; left: 0; right: 0; bottom: 0; height: 27px; display: flex;
    align-items: center; gap: 14px; padding: 0 10px; color: #8b909b; font-size: 12px;
    background: #17181c; border-top: 1px solid #26282e; }
  #msg { color: #ffb020; }
</style></head>
<body>
  <div id="bar">
    <input id="url" spellcheck="false" placeholder="输入网址，例如 https://example.com">
    <button id="go">打开</button>
    <button id="reload">刷新</button>
    <button id="commit" class="primary">完成登录</button>
    <button id="cancel">取消</button>
  </div>
  <div id="stage"><canvas id="cv" tabindex="0"></canvas></div>
  <div id="status"><span id="st">连接中…</span><span id="msg"></span></div>
<script>
(() => {
  const TOKEN = '__TOKEN__';
  const cv = document.getElementById('cv');
  const ctx = cv.getContext('2d');
  const urlInput = document.getElementById('url');
  const st = document.getElementById('st');
  const msg = document.getElementById('msg');
  let meta = { w: 1280, h: 800 };
  let running = true;
  let dragging = null;
  let lastFrameAt = 0;
  let frameCount = 0;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const auth = () => 'token=' + encodeURIComponent(TOKEN);

  function setMsg(text) { msg.textContent = text || ''; }

  async function post(path, body) {
    const res = await fetch(path + '?' + auth(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
    return json;
  }

  function pageXY(ev) {
    const r = cv.getBoundingClientRect();
    return {
      x: ((ev.clientX - r.left) * meta.w) / r.width,
      y: ((ev.clientY - r.top) * meta.h) / r.height,
    };
  }

  function mods(ev) {
    return { alt: ev.altKey, ctrl: ev.ctrlKey, meta: ev.metaKey, shift: ev.shiftKey };
  }

  async function loop() {
    while (running) {
      try {
        const res = await fetch('/frame?' + auth() + '&_=' + Date.now());
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const frame = await res.json();
        if (frame.data) {
          const img = new Image();
          img.src = 'data:image/jpeg;base64,' + frame.data;
          await img.decode();
          meta = { w: frame.w || img.naturalWidth, h: frame.h || img.naturalHeight };
          cv.width = meta.w; cv.height = meta.h;
          ctx.drawImage(img, 0, 0);
          frameCount += 1;
          lastFrameAt = Date.now();
          st.textContent = (frame.title || '登录窗口') + ' · ' + meta.w + 'x' + meta.h;
          if (document.activeElement !== urlInput && frame.url) urlInput.value = frame.url;
          setMsg('');
        }
      } catch (error) {
        setMsg('连接断开：' + error.message);
      }
      await sleep(90);
    }
  }

  cv.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    cv.focus();
    const p = pageXY(ev);
    dragging = { button: ev.button === 2 ? 'right' : 'left' };
    post('/input', { events: [
      { type: 'mouse', event: 'move', x: p.x, y: p.y, button: 'none', ...mods(ev) },
      { type: 'mouse', event: 'down', x: p.x, y: p.y, button: dragging.button, clickCount: 1, ...mods(ev) },
    ] }).catch((e) => setMsg(e.message));
  });

  window.addEventListener('mouseup', (ev) => {
    if (!dragging) return;
    const p = pageXY(ev);
    const button = dragging.button;
    dragging = null;
    post('/input', { events: [
      { type: 'mouse', event: 'up', x: p.x, y: p.y, button, clickCount: 1, ...mods(ev) },
    ] }).catch((e) => setMsg(e.message));
  });

  cv.addEventListener('mousemove', (ev) => {
    if (!dragging) return;
    const p = pageXY(ev);
    post('/input', { events: [
      { type: 'mouse', event: 'move', x: p.x, y: p.y, button: dragging.button, buttons: 1, ...mods(ev) },
    ] }).catch(() => {});
  });

  cv.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const p = pageXY(ev);
    post('/input', { events: [
      { type: 'mouse', event: 'wheel', x: p.x, y: p.y, deltaX: ev.deltaX, deltaY: ev.deltaY },
    ] }).catch((e) => setMsg(e.message));
  }, { passive: false });

  cv.addEventListener('contextmenu', (ev) => ev.preventDefault());

  const CONTROL_KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape',
    'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

  cv.addEventListener('keydown', (ev) => {
    if (ev.key === 'F5') { ev.preventDefault(); location.reload(); return; }
    if (CONTROL_KEYS.has(ev.key)) {
      ev.preventDefault();
      post('/input', { events: [
        { type: 'key', event: 'down', key: ev.key, code: ev.code, ...mods(ev) },
      ] }).catch((e) => setMsg(e.message));
      return;
    }
    if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      post('/input', { events: [{ type: 'text', text: ev.key }] }).catch((e) => setMsg(e.message));
    }
  });

  cv.addEventListener('keyup', (ev) => {
    if (!CONTROL_KEYS.has(ev.key)) return;
    ev.preventDefault();
    post('/input', { events: [
      { type: 'key', event: 'up', key: ev.key, code: ev.code, ...mods(ev) },
    ] }).catch(() => {});
  });

  cv.addEventListener('paste', (ev) => {
    const text = ev.clipboardData && ev.clipboardData.getData('text');
    if (!text) return;
    ev.preventDefault();
    post('/input', { events: [{ type: 'text', text }] }).catch((e) => setMsg(e.message));
  });

  document.getElementById('go').addEventListener('click', async () => {
    try { await post('/navigate', { url: urlInput.value.trim() }); }
    catch (e) { setMsg(e.message); }
  });
  urlInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') document.getElementById('go').click();
  });
  document.getElementById('reload').addEventListener('click', () => location.reload());

  document.getElementById('commit').addEventListener('click', async () => {
    setMsg('导入中…');
    try {
      const result = await post('/commit', {});
      running = false;
      st.textContent = '已导入 ' + result.verified + '/' + result.imported + ' 条 cookie';
      setMsg('');
      document.getElementById('commit').disabled = true;
      document.getElementById('cancel').disabled = true;
      await sleep(1200);
      setStatusDone('登录态已复制到 profile "' + result.profile + '"');
    } catch (e) { setMsg('导入失败：' + e.message); }
  });

  document.getElementById('cancel').addEventListener('click', async () => {
    try {
      await post('/cancel', {});
      running = false;
      setStatusDone('已取消，未写入任何 cookie');
    } catch (e) { setMsg(e.message); }
  });

  function setStatusDone(text) {
    st.textContent = text;
    cv.style.opacity = '0.35';
  }

  window.addEventListener('beforeunload', () => { running = false; });
  loop();
})();
</script>
</body></html>`;
