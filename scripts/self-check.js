/**
 * 手动自检：一条命令跑过所有能力面，逐项 PASS/FAIL。
 * 不依赖网络（除本地 HTTP 服务），不依赖测试框架。
 *
 *   node scripts/self-check.js
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { Session } from '../src/session.js';
import { automationFlagActive } from '../src/chrome.js';
import { probeOcr } from '../src/ocr.js';
import { FIXTURES_DIR } from '../src/paths.js';

const url = (name) => pathToFileURL(path.join(FIXTURES_DIR, name)).href;
const results = [];

async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? '', ms: Date.now() - started });
  } catch (error) {
    results.push({ name, ok: false, detail: error.message, ms: Date.now() - started });
  }
}

const server = http.createServer((request, response) => {
  if (request.url === '/file') {
    response.writeHead(200, {
      'Content-Type': 'text/plain',
      'Content-Disposition': 'attachment; filename="ipsenav-download.txt"',
    });
    response.end('hello download');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><title>下载</title><a id="dl" href="/file">下载文件</a>');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const session = await Session.open();
const tmp = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-selfcheck-'));

try {
  await check('导航 + 语义快照', async () => {
    await session.navigate(url('hit-test.html'));
    const snapshot = await session.observe();
    const button = snapshot.page.nodes.find((node) => node.role === 'button');
    if (!button) throw new Error('找不到 button 节点');
    return `${snapshot.page.nodes.length} 节点 / ${JSON.stringify(snapshot).length}B`;
  });

  await check('拟人轨迹 + 点击 + 时序', async () => {
    await session.navigate(url('hit-test.html'));
    const result = await session.act([
      { op: 'mouse.move', to: [580, 330], duration: 400 },
      { op: 'mouse.down' },
      { op: 'mouse.up' },
    ]);
    const events = await session.eval('window.__events');
    const clicked = await session.eval('document.getElementById("target").dataset.clicked');
    if (!result.ok) throw new Error(`act 失败: ${result.error?.code}`);
    if (!events.every((e) => e.isTrusted)) throw new Error('存在 isTrusted=false 的事件');
    if (clicked !== '1') throw new Error('点击未命中');
    const p95 = result.timing.deviationMs.p95;
    if (p95 > 15) throw new Error(`时序 p95 ${p95}ms 超阈值`);
    return `${events.length} 事件，p95 ${p95}ms`;
  });

  await check('增量观察（base）', async () => {
    await session.navigate(url('form.html'));
    const first = await session.observe();
    const email = first.page.nodes.find((node) => node.role === 'textbox' && node.name.includes('邮箱'));
    if (!email) throw new Error('找不到邮箱输入框');
    await session.act([{ op: 'fill', ref: email.ref, text: 'self-check@example.com', wpm: 120 }]);
    const diff = await session.observe({ base: first.snapshotId });
    const changed = diff.page.changed.find((node) => node.name.includes('邮箱'));
    if (!changed?.changed?.includes('value')) throw new Error('增量未报告 value 变化');
    return `changed=${diff.page.changed.length}`;
  });

  await check('遮挡检测', async () => {
    await session.navigate(url('occlusion.html'));
    const snapshot = await session.observe({ occlusion: true });
    const under = snapshot.page.nodes.find((node) => node.name.includes('被遮住'));
    const free = snapshot.page.nodes.find((node) => node.name.includes('没被遮住'));
    if (!under?.covered) throw new Error('未标记被遮挡节点');
    if (free?.covered) throw new Error('误标自由节点');
    return '被遮住=covered，自由=ok';
  });

  await check('多标签', async () => {
    await session.navigate(url('hit-test.html'));
    const firstId = session.targetId;
    await session.act([{ op: 'tab.open', url: url('form.html') }]);
    const listed = await session.act([{ op: 'tab.list' }]);
    if (listed.steps[0].tabs.length !== 2) throw new Error(`标签数 ${listed.steps[0].tabs.length}`);
    await session.act([{ op: 'tab.switch', targetId: firstId }]);
    await session.act([{ op: 'tab.close', targetId: firstId }]);
    const after = await session.act([{ op: 'tab.list' }]);
    if (after.steps[0].tabs.length !== 1) throw new Error('关闭后标签数不对');
    return 'open/switch/close 正常';
  });

  await check('原生对话框', async () => {
    await session.navigate(url('dialog.html'));
    const snapshot = await session.observe();
    const button = snapshot.page.nodes.find((node) => node.role === 'button' && node.name === 'alert');
    await session.act([{ op: 'click', ref: button.ref, pause: 20 }]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const blocked = await session.act([{ op: 'delay', ms: 10 }]);
    if (blocked.ok || blocked.error?.code !== 'DIALOG_BLOCKING') throw new Error('未返回 DIALOG_BLOCKING');
    await session.act([{ op: 'dialog', accept: true }]);
    if ((await session.eval('window.__after')) !== true) throw new Error('对话框未真正关闭');
    return 'BLOCKING → accept → 继续执行';
  });

  await check('文件上传', async () => {
    await session.navigate(url('upload.html'));
    const file = path.join(tmp, 'upload.txt');
    await writeFile(file, 'self-check');
    await session.act([{ op: 'upload', selector: '#file', files: [file] }]);
    const name = await session.eval('window.__uploaded');
    if (name !== 'upload.txt') throw new Error(`文件名 ${name}`);
    return 'upload.txt 已注入';
  });

  await check('下载落盘', async () => {
    await session.enableDownloads(path.join(tmp, 'downloads'));
    await session.navigate(`${base}/`);
    const snapshot = await session.observe();
    const link = snapshot.page.nodes.find((node) => node.role === 'link');
    const result = await session.act([{ op: 'download', ref: link.ref, timeout: 15000 }]);
    if (!result.ok) throw new Error(result.error?.message);
    const info = result.steps[0].download;
    if (!existsSync(info.path)) throw new Error('文件未落盘');
    if (readFileSync(info.path, 'utf8') !== 'hello download') throw new Error('内容不符');
    return `${info.filename} (${info.bytes}B)`;
  });

  await check('截图', async () => {
    await session.navigate(url('hit-test.html'));
    const png = await session.screenshot();
    if (png.length < 1000 || png[0] !== 0x89) throw new Error('不是有效 PNG');
    return `${png.length}B PNG`;
  });

  await check('历史前进后退', async () => {
    await session.navigate(url('hit-test.html'));
    await session.navigate(url('form.html'));
    await session.act([{ op: 'back' }]);
    if (!/hit-test\.html$/.test(await session.eval('location.href'))) throw new Error('back 未回到上一页');
    await session.act([{ op: 'forward' }]);
    if (!/form\.html$/.test(await session.eval('location.href'))) throw new Error('forward 未前进到下一页');
    return 'back / forward 正确';
  });

  await check('拖拽', async () => {
    await session.navigate(url('drag.html'));
    const snapshot = await session.observe();
    const knob = snapshot.page.nodes.find((node) => node.name === '拖动圆点');
    if (!knob) throw new Error('找不到拖拽手柄');
    const result = await session.act([{ op: 'drag', fromRef: knob.ref, to: [358, 270], duration: 400 }]);
    if (!result.ok) throw new Error(result.error?.message);
    const drag = await session.eval('window.__drag');
    if (drag.up !== 1 || drag.moves < 5) throw new Error(`拖拽事件不完整: ${JSON.stringify(drag)}`);
    return `moves=${drag.moves} dx=${drag.dx}`;
  });

  await check('视觉层 L1/L2', async () => {
    await session.navigate(url('canvas.html'));
    const thumb = await session.observe({ level: 'thumb' });
    if (thumb.image.width !== 800) throw new Error(`缩略图宽度 ${thumb.image.width}`);
    const region = await session.observe({ level: 'region', region: [10, 10, 120, 80] });
    if (region.image.width !== 240) throw new Error(`局部宽度 ${region.image.width}`);
    return `thumb ${thumb.image.bytes}B / region ${region.image.bytes}B`;
  });

  await check('焦点观察（渐进式披露）', async () => {
    await session.navigate(url('dense.html'));
    const outline = await session.observe();
    if (outline.level !== 'outline') throw new Error(`默认级别: ${outline.level}`);
    if (outline.page.nodes.length > 20) throw new Error(`视口样本过多: ${outline.page.nodes.length}`);
    if (outline.page.total < 800) throw new Error(`total 不正确: ${outline.page.total}`);

    const found = await session.observe({ focus: { role: 'button', regex: '^b799(\\n|$)' } });
    if (found.page.total !== 1) throw new Error(`焦点命中数: ${found.page.total}`);
    const bytes = JSON.stringify(outline).length;
    if (bytes > 6000) throw new Error(`outline 超预算: ${bytes}B`);
    return `${outline.page.shown}/${outline.page.total} 节点，${bytes}B；focus b799 命中 1`;
  });

  await check('OCR 文字定位（canvas）', async () => {
    const probe = await probeOcr();
    if (!probe.available) return `跳过（${probe.error ?? '没有 OCR 引擎'}）`;
    await session.navigate(url('canvas.html'));
    const result = await session.observe({ focus: { text: '开始' }, ocr: true });
    if (!result.ocrMatches?.length) throw new Error('OCR 没有命中“开始”');
    const clicked = await session.act([{ op: 'click', ref: result.ocrMatches[0].ref, pause: 30 }]);
    if (!clicked.ok) throw new Error(`点击失败: ${clicked.error?.code}`);
    if ((await session.eval('window.__clicked')) !== '开始') throw new Error('画布点击未命中');
    return `${probe.engine} / ${result.ocrMatches[0].text} @${result.ocrMatches[0].point.join(',')}`;
  });

  await check('事件订阅', async () => {
    await session.navigate(url('form.html'));
    await session.eval('console.info("self-check-events")');
    const events = session.events({ topics: ['console'] });
    if (!events.events.some((event) => event.text.includes('self-check-events'))) throw new Error('缺少 console 事件');
    const nav = session.events({ topics: ['navigation'] });
    if (nav.events.length === 0) throw new Error('缺少 navigation 事件');
    return `seq=${events.seq}，console+nav 均有`;
  });

  await check('错误模型（未知动作）', async () => {
    await session.navigate(url('hit-test.html'));
    const result = await session.act([{ op: 'teleport' }]);
    if (result.ok || result.error?.code !== 'UNSUPPORTED') throw new Error('未返回 UNSUPPORTED');
    return '未知动作 → UNSUPPORTED';
  });

  await check('错误模型（TARGET_GONE）', async () => {
    await session.navigate(url('hit-test.html'));
    await session.observe();
    const result = await session.act([{ op: 'click', ref: 'e999' }]);
    if (result.ok || result.error?.code !== 'TARGET_GONE') throw new Error('未返回 TARGET_GONE');
    return 'ref 失效 → TARGET_GONE';
  });

  await check('指纹（webdriver）', async () => {
    if (!automationFlagActive()) return '跳过（IPSENAV_NO_AUTOMATION_FLAG=1）';
    await session.navigate(url('hit-test.html'));
    const webdriver = await session.eval('navigator.webdriver');
    if (webdriver !== false) throw new Error('navigator.webdriver 仍为 true');
    return 'navigator.webdriver=false';
  });

  await check('隔离显示（无可见窗口）', async () => {
    if (session.mode !== 'isolated') {
      throw new Error(`默认模式不是 isolated：${session.mode}${session.chrome.fallbackReason ? `（${session.chrome.fallbackReason}）` : ''}`);
    }
    if (process.platform === 'linux') {
      if (session.chrome.backend !== 'xvfb') throw new Error(`Linux 默认后端不是 Xvfb：${session.chrome.backend}`);
      const page = await session.eval(`({ ua: navigator.userAgent, outer: [outerWidth, outerHeight], visibility: document.visibilityState })`);
      if (/HeadlessChrome/.test(page.ua)) throw new Error('隔离显示里的 UA 仍带 HeadlessChrome');
      return `私有 ${session.chrome.desktop} / ${session.chrome.displayTransport === 'tcp' ? '带鉴权 TCP 回退' : 'Unix 套接字'} / ${page.visibility}`;
    }
    if (process.platform !== 'win32') return '跳过（此平台没有隔离显示）';
    const profile = session.chrome.profileDir.replace(/'/g, "''");
    const script = [
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${profile}*' } | ForEach-Object {`,
      '  $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue',
      "  'HWND=' + $(if ($p) { $p.MainWindowHandle } else { 'gone' })",
      '}',
    ].join('\n');
    const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const lines = String(result.stdout ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
    const visible = lines.filter((line) => line !== 'HWND=0' && line !== 'HWND=gone');
    if (lines.length === 0) throw new Error('找不到本会话的 chrome 进程');
    if (visible.length > 0) throw new Error(`${visible.length} 个窗口出现在你的桌面上（${visible[0]}）`);
    return `${lines.length} 个进程 / 0 个可见窗口 / 桌面 ${session.chrome.desktop}`;
  });

  await check('指纹（无 headless 字样）', async () => {
    if (session.mode === 'headless') return '跳过（headless 模式）';
    await session.navigate(url('hit-test.html'));
    const env = await session.eval(`({
      ua: navigator.userAgent,
      dpr: devicePixelRatio,
      screen: [screen.width, screen.height, screen.availWidth, screen.availHeight],
      win: [innerWidth, innerHeight, outerWidth, outerHeight],
    })`);
    const workerUa = await session.eval(
      `new Promise((resolve) => {
        try {
          const blob = new Blob(['postMessage(navigator.userAgent)'], { type: 'text/javascript' });
          const worker = new Worker(URL.createObjectURL(blob));
          const timer = setTimeout(() => { try { worker.terminate(); } catch {} resolve('TIMEOUT'); }, 2000);
          worker.onmessage = (event) => { clearTimeout(timer); resolve(event.data); worker.terminate(); };
          worker.onerror = () => { clearTimeout(timer); resolve('ERROR'); };
        } catch (error) { resolve('ERR ' + error.message); }
      })`,
      { awaitPromise: true },
    );
    if (/HeadlessChrome/.test(env.ua)) throw new Error(`页面 UA 仍带 HeadlessChrome: ${env.ua}`);
    if (/HeadlessChrome/.test(String(workerUa))) throw new Error(`Worker UA 仍带 HeadlessChrome: ${workerUa}`);
    if (env.dpr !== 1) throw new Error(`devicePixelRatio 不是 1: ${env.dpr}`);
    if (env.win[0] !== 1280 || env.win[1] !== 800) throw new Error(`视口不是 1280×800: ${env.win[0]}×${env.win[1]}`);
    // Linux 的 Chromium 可以没有横向窗口装饰（尤其 Xvfb 没有窗口管理器），
    // outerWidth 与 innerWidth 相等是真实的浏览器行为；工具栏仍让 outerHeight 更大。
    const framed = process.platform === 'linux'
      ? env.win[2] >= env.win[0] && env.win[3] > env.win[1]
      : env.win[2] > env.win[0] && env.win[3] > env.win[1];
    if (!framed) throw new Error(`outer 不大于 inner: ${env.win.join('×')}`);
    if (!(env.screen[0] > env.win[0] && env.screen[1] > env.win[1])) throw new Error(`screen 不大于视口: ${env.screen.join('×')}`);
    return `UA 干净 / Worker 干净 / dpr=1 / outer>inner / screen=${env.screen[0]}×${env.screen[1]}（avail ${env.screen[3]}）`;
  });

  await check('启动模式兜底（--headless）', async () => {
    const headless = await Session.open({ mode: 'headless' });
    try {
      if (headless.mode !== 'headless') throw new Error(`mode=${headless.mode}`);
      await headless.navigate(url('hit-test.html'));
      if ((await headless.eval('navigator.webdriver')) !== false) throw new Error('webdriver 不是 false');
      const ua = await headless.eval('navigator.userAgent');
      if (!/HeadlessChrome/.test(ua)) throw new Error(`无头模式的 UA 不含 HeadlessChrome（环境异常）: ${ua}`);
      return 'headless 仍可用，webdriver=false';
    } finally {
      await headless.close();
    }
  });

  await check('输入保真（键盘/IME）', async () => {
    await session.navigate(url('keyboard.html'));
    await session.act([{ op: 'click', selector: '#text', duration: 60 }]);
    await session.act([{ op: 'key.text', text: '你好', mode: 'ime' }]);
    const types = await session.eval('window.__events.map((event) => event.type)');
    for (const expected of ['compositionstart', 'compositionupdate', 'compositionend']) {
      if (!types.includes(expected)) throw new Error(`缺少 ${expected}`);
    }
    const value = await session.eval('document.getElementById("text").value');
    if (value !== '你好') throw new Error(`输入值不对: ${value}`);
    return 'composition 完整，值正确';
  });

  await check('HTML5 拖拽', async () => {
    await session.navigate(url('dnd.html'));
    const result = await session.act([
      { op: 'drag', fromSelector: '#source', toSelector: '#target', mode: 'html5', data: 'ipsenav-drag' },
    ]);
    if (!result.ok) throw new Error(result.error?.message);
    const state = await session.eval('window.__dnd');
    if (state.drop !== 1) throw new Error(`drop=${state.drop}`);
    if (state.data !== 'ipsenav-drag') throw new Error(`data=${state.data}`);
    return 'dragenter/dragover/drop + dataTransfer';
  });

  await check('iframe 内点击', async () => {
    await session.navigate(url('iframe.html'));
    const listed = await session.act([{ op: 'frame.list' }]);
    const inner = listed.steps[0].frames.find((frame) => frame.depth === 1);
    if (!inner) throw new Error('找不到 iframe');
    await session.act([{ op: 'frame.select', frameId: inner.frameId }]);
    const clicked = await session.act([{ op: 'click', selector: '#inner-button', duration: 60 }]);
    if (!clicked.ok) throw new Error(clicked.error?.message);
    const hit = await session.eval('document.getElementById("inner-button").dataset.clicked');
    await session.act([{ op: 'frame.select', frameId: 'top' }]);
    if (hit !== '1') throw new Error('iframe 内点击未命中');
    return 'frame.select + 坐标换算';
  });

  await check('按文本点击', async () => {
    await session.navigate(url('hit-test.html'));
    const result = await session.act([{ op: 'click', text: '点我', duration: 60 }]);
    if (!result.ok) throw new Error(result.error?.message);
    const clicked = await session.eval('document.getElementById("target").dataset.clicked');
    if (clicked !== '1') throw new Error('文本定位点击未命中');
    return '文本定位 → 曲线移动 → 点击';
  });

  await check('开发者脚本（预注入/隔离世界）', async () => {
    const added = await session.addInitScript('window.__ipsenavInit = "yes";');
    try {
      await session.navigate(url('hit-test.html'));
      if ((await session.eval('window.__ipsenavInit ?? null')) !== 'yes') throw new Error('预注入脚本未执行');
      await session.eval('window.__ipsenavIso = 42', { world: 'isolated' });
      if ((await session.eval('window.__ipsenavIso ?? null', { world: 'isolated' })) !== 42) throw new Error('隔离世界写入失败');
      if ((await session.eval('window.__ipsenavIso ?? null')) !== null) throw new Error('隔离世界泄漏到主世界');
      return 'init script + 隔离世界';
    } finally {
      await session.removeInitScript(added.identifier).catch(() => {});
    }
  });

  await check('扩展加载（本地 fixture）', async () => {
    const extDir = path.join(FIXTURES_DIR, 'extension-hello');
    const extSession = await Session.open({ mode: session.mode, extensions: [extDir] });
    try {
      await extSession.navigate(`${base}/`);
      const marker = await extSession.eval('document.documentElement.dataset.ipsenavExt ?? null');
      if (marker !== 'hello') throw new Error(`content script 未生效（${marker}）`);
      const list = await extSession.listExtensions();
      const hit = list.find((item) => item.name === 'Ipsenav Hello' && item.state === 'ENABLED');
      if (!hit) throw new Error('developerPrivate 清单里没有 fixture 扩展');
      return `id=${hit.id}`;
    } finally {
      await extSession.close();
    }
  });

  await check('崩溃恢复（杀进程→自动重启）', async () => {
    const { killChromeProcesses } = await import('../src/chrome.js');
    await session.navigate(url('hit-test.html'));
    const before = await session.eval('location.href');
    await killChromeProcesses(session.chrome.profileDir);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !session.health().lost) await new Promise((resolve) => setTimeout(resolve, 50));
    if (!session.health().lost) throw new Error('杀进程后没有观察到 CDP 断开');

    const startedAt = Date.now();
    const state = await session.state();
    const elapsed = Date.now() - startedAt;
    if (!state.alive) throw new Error('恢复后会话不健康');
    if (!state.recovered?.recovered) throw new Error('结果里没有 recovered 记录');
    if (state.url !== before) throw new Error(`恢复后 URL 不对：${state.url}`);
    return `${elapsed}ms 恢复（${session.mode}），动作未重放`;
  });

  await check('系统无残留（托盘/开始菜单）', async () => {
    if (process.platform !== 'win32') return '跳过（非 Windows）';
    const exe = session.chrome?.binary;
    if (!exe) return '跳过（未知浏览器路径）';
    const quoted = exe.replace(/'/g, "''");
    const script = [
      `$exe = '${quoted}'`,
      "$proxy = Join-Path (Split-Path -Parent $exe) 'chrome_proxy.exe'",
      "Get-ChildItem 'HKCU:\\Control Panel\\NotifyIconSettings' -ErrorAction SilentlyContinue | ForEach-Object {",
      "  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue",
      "  if ($p.ExecutablePath -and ($p.ExecutablePath -ieq $exe)) { 'TRAY:' + $_.PSChildName }",
      '}',
      "Get-ChildItem (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs') -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {",
      '  $sh = New-Object -ComObject WScript.Shell',
      '  $lnk = $sh.CreateShortcut($_.FullName)',
      "  if ($lnk.TargetPath -and ($lnk.TargetPath -ieq $proxy)) { 'LNK:' + $_.FullName }",
      '}',
    ].join('\n');
    const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const out = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    if (out.includes('TRAY:')) throw new Error(`通知区仍有本项目的图标（${out.trim().split('\n')[0]}）`);
    if (out.includes('LNK:')) throw new Error(`开始菜单仍有本项目的快捷方式（${out.trim().split('\n').find((line) => line.startsWith('LNK:'))}）`);
    return '通知区与开始菜单均无残留';
  });
} finally {
  await session.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(tmp, { recursive: true, force: true });
}

const passed = results.filter((item) => item.ok).length;
for (const item of results) {
  process.stdout.write(`${item.ok ? '✓' : '✗'} ${item.name.padEnd(18)} ${String(item.ms).padStart(5)}ms  ${item.detail}\n`);
}
process.stdout.write(`\n通过 ${passed}/${results.length}\n`);
process.exitCode = passed === results.length ? 0 : 1;
