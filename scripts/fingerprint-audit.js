/**
 * 残余指纹审计：把 T0（headless + CDP）在页面这一侧留下的信号分成三类，
 * 并逐项标注"改它需要什么"——这是"要不要投入真·OS 级输入"的判据。
 *
 *   A 环境  ：headless / 窗口 / 屏幕 / 字体 / WebGL / 通知权限……  → 需要"有头"，OS 输入改不了
 *   B 输入层：事件序列、isTrusted、coalesced、screenX……         → OS 输入理论上能改
 *   C CDP  ：Runtime/Debugger 附着的副作用                        → 输入层完全改不了
 *
 *   node scripts/fingerprint-audit.js                     # 默认在隔离桌面上审计
 *   node scripts/fingerprint-audit.js --mode headless     # 旧的无头基线（对照用）
 *   node scripts/fingerprint-audit.js --sites             # 额外跑公开检测页（需要网络）
 *   node scripts/fingerprint-audit.js --json              # 只输出 JSON
 *
 * 结论写进 docs/08-fingerprint.md；本脚本只负责测量与分类，不预设结论。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { Session } from '../src/session.js';
import { FIXTURES_DIR, OUT_DIR } from '../src/paths.js';
import { writeJson, sleep } from '../src/util.js';

const PROBE = pathToFileURL(path.join(FIXTURES_DIR, 'fingerprint-probe.html')).href;
const SITES = [
  { name: 'sannysoft', url: 'https://bot.sannysoft.com/', waitMs: 4000 },
  { name: 'creepjs', url: 'https://abrahamjuliot.github.io/creepjs/', waitMs: 12000 },
];

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const withSites = args.includes('--sites');
const withFixes = args.includes('--fix');
const modeIndex = args.indexOf('--mode');
const requestedMode = modeIndex >= 0 ? args[modeIndex + 1] : undefined;

let session = await Session.open({ mode: requestedMode });
const report = {
  capturedAt: new Date().toISOString(),
  mode: `t0-${session.mode}`,
  requestedMode: requestedMode ?? null,
  desktop: session.chrome.desktop ?? null,
};

if (withFixes && session.mode !== 'headless') {
  process.emitWarning('--fix 只对无头基线有意义；隔离桌面上环境已经是真的，跳过修补', 'IpsenavAuditWarning');
}

try {
  await session.navigate(PROBE);

  const environment = await session.eval('window.__env()');
  const cdp = await session.eval('window.__cdp()', { awaitPromise: true });

  // 做一遍最短的"人的动作"，让 B 类有样本。
  await session.act([
    { op: 'mouse.move', to: [220, 160], duration: 120 },
    { op: 'delay', ms: 60 },
    { op: 'mouse.move', to: [620, 420], duration: 420 },
    { op: 'mouse.down' },
    { op: 'mouse.up' },
  ]);
  const input = await session.eval('window.__input()');

  report.environment = environment;
  report.cdp = cdp;
  report.input = input;
  report.checks = [...classifyEnvironment(environment), ...classifyInput(input), ...classifyCdp(cdp)];

  // --fix：换一个"窗口比视口大"的无头会话，钉住视口后再补屏幕与 UA，
  // 用来回答"这些环境痕迹能不能不靠有头/OS 输入就关掉"（只对无头基线有意义）。
  if (withFixes && session.mode === 'headless') {
    await session.close();
    session = await Session.open({ headless: true, width: 1400, height: 1000 });
    await session.setViewport({ width: 1280, height: 800, dpr: 1 });
    await session.navigate(PROBE);
    report.fixes = await applyFixes(session);
    await session.navigate(PROBE);
    report.environmentFixed = await session.eval('window.__env()');
    report.checksFixed = classifyEnvironment(report.environmentFixed);
  }

  if (withSites) {
    report.sites = [];
    for (const site of SITES) {
      const entry = { name: site.name, url: site.url };
      try {
        await session.navigate(site.url, { timeout: 30000 });
        await sleep(site.waitMs);
        entry.text = String(await session.eval('document.body.innerText')).slice(0, 6000);
        entry.title = await session.eval('document.title');
        entry.url = await session.eval('location.href');
        entry.screenshot = path.join(
          OUT_DIR,
          `fingerprint-${site.name}-${session.mode}${withFixes && session.mode === 'headless' ? '-fixed' : ''}.png`,
        );
        await mkdir(OUT_DIR, { recursive: true });
        const png = await session.screenshot({ fullPage: true });
        const { writeFile } = await import('node:fs/promises');
        await writeFile(entry.screenshot, png);
        entry.bytes = png.length;
      } catch (error) {
        entry.error = error.message;
      }
      report.sites.push(entry);
    }
  }

  await mkdir(OUT_DIR, { recursive: true });
  const slug = String(report.mode).replace(/^t0-/, '');
  const file = path.join(OUT_DIR, `fingerprint-audit-${slug}.json`);
  await writeJson(file, report);

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    printReport(report, file);
  }
} finally {
  await session.close();
}

/**
 * 三项"无需有头、无需 OS 输入"的环境修补：
 *   1) 屏幕尺寸/窗口位置 → Emulation.setDeviceMetricsOverride 的 screen* / position*
 *   2) 窗口装饰 → 启动时窗口比视口大，再把视口钉回 1280×800（outer 1400×1000）
 *   3) UA/Client Hints 的 Headless + Chromium 品牌 → Network.setUserAgentOverride
 *      （版本、平台、platformVersion 全部沿用浏览器自己的高熵值，只去掉 headless 字样）
 */
async function applyFixes(session) {
  const hints = await session.eval(
    "navigator.userAgentData.getHighEntropyValues(['platformVersion','architecture','bitness','model','platform','uaFullVersion','fullVersionList'])",
    { awaitPromise: true },
  );
  const rawUa = await session.eval('navigator.userAgent');
  const version = /Chrome\/([\d.]+)/.exec(rawUa)?.[1] ?? '0.0.0.0';
  const major = version.split('.')[0];
  const full = hints.fullVersionList?.find((brand) => /Chromium|Chrome/.test(brand.brand))?.version ?? version;
  const brands = [
    { brand: 'Google Chrome', version: major },
    { brand: 'Chromium', version: major },
    { brand: 'Not_A Brand', version: '24' },
  ];
  const ua = rawUa.replace('HeadlessChrome', 'Chrome');

  await session.send('Network.setUserAgentOverride', {
    userAgent: ua,
    acceptLanguage: await session.eval('navigator.languages.join(",")'),
    platform: await session.eval('navigator.platform'),
    userAgentMetadata: {
      brands,
      fullVersionList: brands.map((brand) => ({ brand: brand.brand, version: full })),
      fullVersion: full,
      platform: hints.platform,
      platformVersion: hints.platformVersion,
      architecture: hints.architecture,
      model: hints.model ?? '',
      mobile: false,
      bitness: hints.bitness,
      wow64: false,
    },
  });

  await session.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1920,
    screenHeight: 1080,
    positionX: 320,
    positionY: 140,
  });

  return {
    ua,
    brands,
    platformVersion: hints.platformVersion,
    screen: '1920×1080 @320,140',
    window: '外层 1400×1000 / 视口 1280×800',
  };
}

function classifyEnvironment(env) {
  const result = [];
  const add = (name, value, verdict, fix, note) => result.push({ klass: 'A', name, value, verdict, fix, note });

  const headlessUa = /HeadlessChrome/.test(env.ua);
  add('userAgent', trim(env.ua), headlessUa ? 'tell' : 'pass', 'headed', headlessUa ? 'UA 里直接写着 HeadlessChrome' : '不含 HeadlessChrome');

  const brands = env.brands ? env.brands.map((brand) => brand.brand).join(',') : 'n/a';
  add('userAgentData.brands', brands, /Headless/.test(brands) ? 'tell' : 'pass', 'headed', 'Client Hints 与 UA 是否自洽');

  const plugins = env.plugins?.length ?? 0;
  add('navigator.plugins', `${plugins} 个${plugins ? `（${env.plugins.join(' / ')}）` : ''}`, plugins === 0 ? 'tell' : 'pass', 'headed', '正常 Chrome 至少有 PDF 相关插件');

  const renderer = env.webgl?.renderer ?? (env.webgl?.ok ? 'unknown' : '无 WebGL');
  const softwareGl = /SwiftShader|llvmpipe|Software|ANGLE \(Microsoft Basic Render/i.test(String(renderer));
  add('WebGL renderer', trim(String(renderer)), env.webgl?.ok === false || softwareGl ? 'tell' : 'pass', 'headed', '软件渲染通常意味着 headless 或没有 GPU 环境');

  const bare = env.window.ow === env.window.iw && env.window.oh === env.window.ih;
  add(
    '窗口外框 vs 视口',
    `outer ${env.window.ow}×${env.window.oh} / inner ${env.window.iw}×${env.window.ih}`,
    bare ? 'tell' : 'pass',
    'headed',
    bare ? '没有窗口装饰（真实窗口 outer 通常大于 inner）' : '有窗口装饰',
  );

  const screenEqualsViewport = env.screen.w <= env.window.iw && env.screen.h <= env.window.ih;
  add(
    '屏幕尺寸',
    `${env.screen.w}×${env.screen.h}（avail ${env.screen.aw}×${env.screen.ah}）`,
    screenEqualsViewport ? 'tell' : 'note',
    'headed',
    screenEqualsViewport ? 'screen 不大于视口，说明是虚拟显示或 headless 默认值' : '屏幕大于视口，属正常形态',
  );

  add(
    '窗口位置',
    `${env.window.sx},${env.window.sy}`,
    env.window.sx === 0 && env.window.sy === 0 ? 'note' : 'pass',
    'headed',
    '左上角(0,0)是启动参数写死的，真实用户窗口位置通常是随机的',
  );

  const missingFonts = Object.entries(env.fonts ?? {}).filter(([, ok]) => ok === false).map(([font]) => font);
  add(
    '常见字体',
    missingFonts.length ? `缺少 ${missingFonts.join(' / ')}` : `全部存在（${Object.keys(env.fonts ?? {}).length} 项）`,
    missingFonts.length ? 'note' : 'pass',
    'headed',
    '字体集合跟着宿主系统走，headless 与有头是一致的',
  );

  add(
    'Notification.permission',
    String(env.notification),
    env.notification === 'default' ? 'pass' : 'tell',
    'headed',
    'headless 的默认值经常不是 default',
  );

  add('navigator.webdriver', String(env.webdriver), env.webdriver === false ? 'pass' : 'fail', 'flag', 'v0.6 起由启动开关关闭');
  add('document.hasFocus()', String(env.focus), env.focus ? 'pass' : 'note', 'headed', '有头窗口更容易拿到真焦点');
  add('visibilityState', String(env.visibility), env.visibility === 'visible' ? 'pass' : 'tell', 'headed', 'headless 默认 visible；被最小化或后台才是 hidden');

  add('chrome 全局对象', env.chromeKeys === null ? '不存在' : env.chromeKeys.join(',') || '空对象', 'note', 'none', '只记录原始值');
  add(
    '硬件倾向',
    `cores=${env.hardwareConcurrency} memory=${env.deviceMemory ?? 'n/a'} touch=${env.maxTouchPoints}`,
    'note',
    'none',
    '这些来自宿主机器，headless 与有头一致',
  );
  add(
    '网络信息',
    env.connection ? `rtt=${env.connection.rtt} downlink=${env.connection.downlink} type=${env.connection.effectiveType}` : 'n/a',
    'note',
    'none',
    '由真实网络决定，与输入层无关',
  );
  return result;
}

function classifyInput(input) {
  const result = [];
  const add = (name, value, verdict, fix, note) => result.push({ klass: 'B', name, value, verdict, fix, note });

  add('事件 isTrusted 比例', `${input.trusted}/${input.count}`, input.trusted === input.count && input.count > 0 ? 'pass' : 'fail', 'os', 'CDP 输入走的是浏览器输入管线；OS 输入也是');
  add('pointerrawupdate', String(input.rawUpdates), input.rawUpdates > 0 ? 'pass' : 'gap', 'os', '高频原始更新');
  add(
    '带 coalesced 的移动',
    `${input.movesWithCoalesced}/${input.moves}（max ${input.coalescedMax}）`,
    input.movesWithCoalesced > 0 ? 'pass' : 'gap',
    'os',
    '真实输入由合成器合并；CDP 也已经产生合并事件',
  );
  add(
    'screenX 增量 vs clientX 增量',
    `${input.screenDelta} / ${input.clientDelta}`,
    input.screenDelta !== null && Math.abs(input.screenDelta - input.clientDelta) <= 2 ? 'pass' : 'fail',
    'os',
    '页面对屏幕坐标的可校验关系',
  );
  add('pointerType / pressure', `${input.pointerType} / ${input.pressure}`, input.pointerType === 'mouse' ? 'pass' : 'note', 'os', '鼠标事件应有 mouse 类型与默认压力');
  add(
    'sourceCapabilities 是否存在',
    String(input.sourceCapabilities),
    input.sourceCapabilities ? 'note' : 'pass',
    'os',
    '只有触摸事件才带 sourceCapabilities；鼠标事件带它反而是破绽',
  );
  return result;
}

function classifyCdp(cdp) {
  const result = [];
  const add = (name, value, verdict, fix, note) => result.push({ klass: 'C', name, value, verdict, fix, note });

  add(
    'console 序列化触发 stack getter',
    `${cdp.stackGetterHits} 次`,
    cdp.stackGetterHits > 0 ? 'tell' : 'pass',
    'cdp',
    cdp.stackGetterHits > 0 ? 'Runtime/Console 附着时，打印 Error 会真的访问 stack' : '我们当前的 Runtime.enable 没有触发它（或已被延迟）',
  );
  add(
    'debugger 语句暂停耗时',
    `${cdp.debuggerMs}ms`,
    cdp.debuggerMs > 5 ? 'tell' : 'pass',
    'cdp',
    '只有 Debugger 域开启才会真的暂停',
  );
  return result;
}

function printReport(report, file) {
  const env = report.environment;
  process.stdout.write(`\n=== 残余指纹审计（${report.mode} / CDP）===\n`);
  if (report.desktop) process.stdout.write(`桌面: ${report.desktop}（非输入桌面，不可见）\n`);
  process.stdout.write(
    `UA: ${env.ua}\n屏幕: ${env.screen.w}×${env.screen.h} / 视口: ${env.window.iw}×${env.window.ih} / ` +
      `window: ${env.window.ow}×${env.window.oh} @${env.window.sx},${env.window.sy}\n\n`,
  );

  const groups = [
    ['A. 环境痕迹（改它需要"有头"，OS 输入改不了）', 'A'],
    ['B. 输入层痕迹（OS 输入理论上能改）', 'B'],
    ['C. CDP 存在性（输入层完全改不了）', 'C'],
  ];
  for (const [title, klass] of groups) {
    process.stdout.write(`${title}\n`);
    for (const check of report.checks.filter((item) => item.klass === klass)) {
      const mark = check.verdict === 'pass' ? '✓' : check.verdict === 'fail' || check.verdict === 'tell' ? '✗' : '·';
      process.stdout.write(`  ${mark} ${check.name.padEnd(34)} ${trim(String(check.value), 52).padEnd(52)} ${check.note}\n`);
    }
    process.stdout.write('\n');
  }

  const tells = report.checks.filter((check) => check.verdict === 'tell');
  const byClass = (klass) => tells.filter((check) => check.klass === klass).length;
  process.stdout.write(`判读：环境类告警 ${byClass('A')} 项 / 输入层告警 ${byClass('B')} 项 / CDP 告警 ${byClass('C')} 项\n`);

  if (report.checksFixed) {
    const remaining = report.checksFixed.filter((check) => check.verdict === 'tell');
    process.stdout.write('\nA′. 环境痕迹（加上三项"无需 OS 输入"的修补后）\n');
    for (const check of report.checksFixed) {
      const mark = check.verdict === 'pass' ? '✓' : check.verdict === 'tell' ? '✗' : '·';
      process.stdout.write(`  ${mark} ${check.name.padEnd(34)} ${trim(String(check.value), 52).padEnd(52)} ${check.note}\n`);
    }
    process.stdout.write(`  修补后环境类告警剩 ${remaining.length} 项${remaining.length ? `：${remaining.map((check) => check.name).join('、')}` : ''}\n`);
  }

  process.stdout.write('说明：环境类只能靠"有头"改变；输入层才是 OS 输入的作用范围；CDP 类换输入通路也不会消失。\n');

  if (report.sites?.length) {
    process.stdout.write('\n公开检测页：\n');
    for (const site of report.sites) {
      process.stdout.write(`  ${site.error ? '✗' : '✓'} ${site.name.padEnd(10)} ${site.error ?? `${site.url}（${site.bytes}B 截图）`}\n`);
    }
  }
  process.stdout.write(`\n原始数据: ${file}\n`);
}

function trim(text, max = 90) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
