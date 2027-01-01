#!/usr/bin/env node
/**
 * Ipsenav CLI。
 *
 * 命令面刻意保持很小：up / doctor / demo / serve / act / observe / state。
 * act、observe、state 与 JSON-RPC 里的方法同名同义——CLI 只是协议的一个本地壳。
 *
 * Copyright (C) 2026 42ANS WORKSHOP
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { parseArgs } from 'node:util';
import readline from 'node:readline';
import { readFile, mkdir, readdir, rm } from 'node:fs/promises';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** 版本只有一个来源：package.json。 */
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const rawArgs = process.argv.slice(2);

if (rawArgs[0] === 'help') {
  const { runHelp } = await import('./help.js');
  process.exitCode = runHelp(rawArgs.slice(1));
} else {
const { Session } = await import('./session.js');
const { serve } = await import('./server.js');
const { runHostCli } = await import('./profile-host.js');
const { findChrome, automationFlagActive, resolveLaunchMode } = await import('./chrome.js');
const { DESKTOP_SCRIPT } = await import('./desktop.js');
const { displayHostSupport } = await import('./display.js');
const { checkSharedLibraries, linuxIdentityReport } = await import('./linux/environment.js');
const { secretServiceSupport } = await import('./linux/secret-service.js');
const { prepareExtension, listPrepared, removePrepared } = await import('./extensions.js');
const { probeOcr } = await import('./ocr.js');
const { llmStatus } = await import('./llm.js');
const {
  ROOT,
  HOME_DIR,
  STATE_DIR,
  STATE_DIR_SOURCE,
  CONFIG_FILE,
  PROFILE_HOME,
  PROFILE_HOME_SOURCE,
  PROFILES_DIR,
  TEMP_PROFILES_DIR,
  OUT_DIR,
  CACHE_DIR,
  FIXTURES_DIR,
} = await import('./paths.js');
const { updateConfig } = await import('./config.js');
const { clearStaleLocks, listProfiles, normalizeProfileName, removeProfile } = await import('./profile.js');
const { ensureChromium, resolveChrome, resolvePinnedChrome, listInstalled } = await import('./runtime.js');
const { resolveBrowser } = await import('./engine.js');
const { ensureFirefox, resolvePinnedFirefox, findFirefox, findGeckodriver, firefoxUnavailableReason } = await import('./runtime-firefox.js');
const { listSecrets, removeSecret, setSecret, vaultInfo } = await import('./vault.js');
const { importLoginState, parseLoginExport } = await import('./login-state.js');
const { captureLoginCookies, openLoginBrowser, commitFirefoxLoginProfile, cancelFirefoxLoginProfile } = await import('./login-browser.js');
const { writeJson } = await import('./util.js');
const { ENV_PREFIX, NAME, env } = await import('./identity.js');

// 管道被提前关闭（例如 `| head`、编辑器预览）时不要崩：崩了会跳过 finally 里的会话关闭，
// 留下孤儿浏览器与 profile 目录。EPIPE 直接忽略，写入变成空操作，main 正常走完收尾。
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error.code !== 'EPIPE' && env('DEBUG')) process.stderr.write(`stream error: ${error.message}\n`);
  });
}

const HELP = `ipsenav ${VERSION} — 给 LLM 的浏览器 I/O 层（MVP）

用法:
  ipsenav help [paramid]             输出用户手册索引或单个章节
  ipsenav up [--system] [--from <zip>]   安装固定版本 Chromium（默认下载）
  ipsenav up --firefox [--from <archive>] [--from-driver <archive>]
                                  （仅 Linux x64）下载解包固定版本 Firefox 与 geckodriver
  ipsenav doctor                   打印环境、运行时来源与能力
  ipsenav demo [--headless|--headed] [--out <dir>]
  ipsenav serve [--stdio]          以 stdio JSON-RPC 服务宿主
  ipsenav host                    启动当前 profile 根的共享 profile 主机（serve 会自动唤起）
  ipsenav act --url <url> --file <steps.json> [--headless|--headed] [--json]
  ipsenav observe --url <url> [--headless|--headed] [--level outline|focus|cursor|semantic|brief|ocr|thumb|region]
                                  [--focus <regex|json>] [--task <问题>] [--limit 20] [--offset 0] [--depth 0]
                                  [--ocr] [--region x,y,w,h] [--scale 2] [--out <file>]
  ipsenav ask --url <url> --task <问题>   用 LLM 做一次摘要/回答（需要 IPSENAV_LLM_API_KEY）
  ipsenav ocr --url <url> [--region x,y,w,h] [--lang zh-Hans-CN] [--scale 2] [--json]
  ipsenav state --url <url> [--headless|--headed]
  ipsenav events --url <url> [--topics navigation,console,network] [--since <seq>]
  ipsenav shot --url <url> [--out <file>] [--headless|--headed]
  ipsenav eval --url <url> --expr <js> [--world main|isolated] [--json]
  ipsenav extract --url <url> --spec <json>|--spec-file <path> [--json]
                                  确定性抽取：fields / table / links / text（不走模型）
  ipsenav ext install <id|path|url>   下载/解包扩展并缓存（之后用 --extension 加载）
  ipsenav ext list                   列出已缓存的扩展
  ipsenav ext remove <id|path>       删除缓存里的扩展
  ipsenav profile list               列出持久 profile（登录态/扩展数据）
  ipsenav profile rm <name>          删除一个持久 profile（被占用时拒绝）
  ipsenav login --profile <name> [--file <json>]
                                   导入浏览器扩展导出的 cookie：不用密码，之后该 profile 即已登录
                                   （省略 --file 则从 stdin 读；扩展在 extensions/login-export，装法见 README）
  ipsenav login --profile <name> --browser
                                   打开一个可见临时窗口登录并写入该 profile：Chromium 复制 cookie；
                                   Linux x64 Firefox 克隆并替换目标 profile（窗口关闭即删；不读取密码）
  ipsenav vault set <name>           从 stdin 读凭据：Windows 用 DPAPI，Linux 用系统钥匙环
  ipsenav vault list                 列出凭据名（不显示明文）
  ipsenav vault rm <name>            删除一条凭据
  ipsenav cleanup                  清理残留的临时 profile、桌面宿主与系统托盘/开始菜单痕迹

选项:
  --isolated   隔离显示（默认）：Windows 隐藏桌面 / Linux 私有 Xvfb；有头渲染，窗口不在你的桌面上
  --headless   纯无头（兜底；页面 UA 会带 HeadlessChrome，仅测试/排错用）
  --headed     在**你当前的桌面**开真实窗口（演示 / 人头接管用，会弹窗）
  --extension <spec>    加载扩展（可重复）：Web Store ID / .crx / .zip / 目录
  --profile <name>      持久 profile：跨会话保留登录态/扩展数据；不给则用完即删
                        浏览器崩溃会自动重启并回到原页面，但**不重放已提交的动作**
                        （JSON-RPC 可用 recover:false 关闭自动恢复、session.recover 显式恢复）
  --extension-runtime   允许运行时安装/卸载扩展（带 --enable-unsafe-extension-debugging）
  --allow-untrusted     允许从任意 URL 安装扩展（默认只认官方 Web Store 端点）
  --world main|isolated eval 使用的 JS 世界
  --expr <js>           eval 的表达式
  --spec <json>         extract 的规格（fields / table / links / text）
  --spec-file <path>    从文件读 extract 规格
  --replace             login 导入前清空 profile 里已有的 cookie
  --keep-file           login 导入成功后保留导出文件（默认删除，避免明文凭证留在磁盘）
  --browser             login 用内置窗口：可见窗口登录后写回 profile（Chromium 复制 cookie；Firefox 克隆 profile）
  --focus <spec>        observe 的焦点：正则字符串，或 {"role":"button","regex":"提交"} 这类 JSON
  --limit/--offset      分页（focus / cursor 默认 20 / 0）
  --depth <n>           focus 的上下文层数（0..2）
  --fresh               忽略索引缓存，强制重建
  --ocr                 在 outline/focus 结果里附带 OCR 文本
  --lang <tag>          OCR 语言（默认系统用户语言）
  --task <问题>          brief / ask 的问题或摘要目标
  --mode <mode>         brief 的检索策略：auto / lookup / summary
  --llm-base-url <url>  OpenAI 兼容 base URL（默认 https://api.openai.com/v1）
  --llm-model <name>    模型名（默认 gpt-4o-mini）
  --chrome <path>   指定 Chrome 可执行文件（优先于固定版本）
  --system     up 不下载，只登记系统 Chrome
  --from <zip> up 从本地归档安装（离线）
  --firefox    （仅 Linux x64）up 下载解包固定版本 Firefox 与 geckodriver，不改变浏览器模式
  --from-driver <archive>  up --firefox 使用的本地 geckodriver 归档
  --json       输出原始 JSON

环境变量（前缀 ${ENV_PREFIX}_）:
  ${ENV_PREFIX}_LAUNCH_MODE=isolated|headless|visible   启动模式（默认 isolated）
  ${ENV_PREFIX}_XVFB_TCP=1   Linux 的 /tmp/.X11-unix 不可写时，显式允许带 cookie 的 TCP 回退
  IPSENAV_PROFILE     默认 profile 名（等价于 --profile；不设则一次性）
  IPSENAV_HOME        当前主目录；为空时命令行继承当前工作目录。状态放在 <主目录>/.ipsenav；
                      不可读写时退化到包根 .ipsenav，仍不可读写时退化到系统临时目录 .ipsenav
  IPSENAV_PROFILE_HOME  profile 存储根，优先于 config.json 的 profileHome
  IPSENAV_PROFILE_IDLE_MS  最后一个链接断开后保留共享 profile 浏览器的时间（毫秒，默认 300000）
  IPSENAV_BROWSER_MODE=system-chrome|chromium|system-firefox|firefox
                       选择浏览器引擎，优先于 config.json 的 browser_mode。
                       Firefox 的两个模式当前仅支持 Linux x64，Windows 暂时禁用。
                       system-chrome 无系统 Chrome 时回退固定 Chromium；
                       system-firefox 无系统 Firefox 时回退固定版本 Firefox；
                       chromium / firefox 只使用各自的固定运行时。
  IPSENAV_FIREFOX / IPSENAV_GECKODRIVER  指定固定运行时路径（离线与测试）
  IPSENAV_OCR_ENGINE  auto|windows|command|none
  IPSENAV_OCR_CMD     外部 OCR 可执行文件（--input <png> --lang <tag>，stdout 输出 JSON）
  IPSENAV_OCR_LANG    OCR 语言标签（默认系统用户语言，本机为 zh-Hans-CN）
  IPSENAV_LLM_API_KEY  LLM observe 的 API key（不设则不启用 brief/ask）
  IPSENAV_LLM_BASE_URL OpenAI 兼容 base URL（默认 https://api.openai.com/v1）
  IPSENAV_LLM_MODEL    模型名（默认 gpt-4o-mini）
  IPSENAV_LLM_TIMEOUT_MS / IPSENAV_LLM_MAX_TOKENS / IPSENAV_LLM_TEMPERATURE
  IPSENAV_LLM_THINKING=disabled|enabled   思考模式（DeepSeek 默认开启；省钱建议 disabled）
  IPSENAV_LLM_REASONING_EFFORT=none|low|high|max
  IPSENAV_LLM_HEADERS  额外请求头（JSON 对象，可替代 Authorization）
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      headless: { type: 'boolean', default: false },
      headed: { type: 'boolean', default: false },
      isolated: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      file: { type: 'string' },
      url: { type: 'string' },
      out: { type: 'string' },
      chrome: { type: 'string' },
      system: { type: 'boolean', default: false },
      from: { type: 'string' },
      firefox: { type: 'boolean', default: false },
      'from-driver': { type: 'string' },
      occlusion: { type: 'boolean', default: false },
      level: { type: 'string' },
      focus: { type: 'string' },
      task: { type: 'string' },
      mode: { type: 'string' },
      'llm-base-url': { type: 'string' },
      'llm-model': { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      depth: { type: 'string' },
      fresh: { type: 'boolean', default: false },
      profile: { type: 'string' },
      ocr: { type: 'boolean', default: false },
      lang: { type: 'string' },
      region: { type: 'string' },
      scale: { type: 'string' },
      width: { type: 'string' },
      topics: { type: 'string' },
      since: { type: 'string' },
      extension: { type: 'string', multiple: true },
      'extension-runtime': { type: 'boolean', default: false },
      'allow-untrusted': { type: 'boolean', default: false },
      world: { type: 'string' },
      expr: { type: 'string' },
      spec: { type: 'string' },
      'spec-file': { type: 'string' },
      replace: { type: 'boolean', default: false },
      browser: { type: 'boolean', default: false },
      'keep-file': { type: 'boolean', default: false },
      stdio: { type: 'boolean', default: true },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP);
    return;
  }

  const command = positionals[0];
  const chromePath = values.chrome ?? undefined;

  const requested = [];
  if (values.isolated) requested.push('isolated');
  if (values.headless) requested.push('headless');
  if (values.headed) requested.push('visible');
  if (requested.length > 1) {
    process.stderr.write('✗ --isolated / --headless / --headed 只能选一个\n');
    process.exitCode = 2;
    return;
  }
  const mode = requested[0];
  const extensions = values.extension ?? [];
  const extensionRuntime = values['extension-runtime'];
  const allowUntrusted = values['allow-untrusted'];

  // profile 是"身份"，不是启动模式：不给就用 profiles/temp 下的一次性目录。
  // 显式给出时在入口处校验并归一化，避免跑到一半才发现名字不合法。
  const rawProfile = values.profile || env('PROFILE') || undefined;
  const profile = rawProfile ? normalizeProfileName(rawProfile) : undefined;

  switch (command) {
    case 'up':
      return cmdUp({
        chromePath,
        system: values.system,
        from: values.from,
        firefox: values.firefox,
        fromDriver: values['from-driver'],
        json: values.json,
      });
    case 'doctor':
      return cmdDoctor(chromePath);
    case 'demo':
      return cmdDemo({ mode, out: values.out, chromePath, extensions, extensionRuntime, profile });
    case 'serve':
      return serve({});
    case 'host':
      return runHostCli();
    case 'act':
      return cmdAct({ url: values.url, file: values.file, mode, json: values.json, chromePath, extensions, extensionRuntime, profile });
    case 'observe':
      return cmdObserve({
        url: values.url,
        mode,
        json: values.json,
        chromePath,
        extensions,
        extensionRuntime,
        profile,
        occlusion: values.occlusion,
        level: values.level,
        task: values.task,
        briefMode: values.mode,
        llmBaseUrl: values['llm-base-url'],
        llmModel: values['llm-model'],
        focus: values.focus,
        limit: values.limit ? Number(values.limit) : undefined,
        offset: values.offset ? Number(values.offset) : undefined,
        depth: values.depth ? Number(values.depth) : undefined,
        fresh: values.fresh,
        ocr: values.ocr,
        lang: values.lang,
        region: parseRegion(values.region),
        scale: values.scale ? Number(values.scale) : undefined,
        width: values.width ? Number(values.width) : undefined,
        out: values.out,
      });
    case 'ask':
      return cmdObserve({
        url: values.url,
        mode,
        json: values.json,
        chromePath,
        extensions,
        extensionRuntime,
        profile,
        level: 'brief',
        task: values.task ?? positionals.slice(1).join(' '),
        briefMode: values.mode,
        llmBaseUrl: values['llm-base-url'],
        llmModel: values['llm-model'],
        out: values.out,
      });
    case 'ocr':
      return cmdObserve({
        url: values.url,
        mode,
        json: values.json,
        chromePath,
        extensions,
        extensionRuntime,
        profile,
        level: 'ocr',
        lang: values.lang,
        region: parseRegion(values.region),
        scale: values.scale ? Number(values.scale) : undefined,
        out: values.out,
      });
    case 'events':
      return cmdEvents({
        url: values.url,
        mode,
        chromePath,
        extensions,
        extensionRuntime,
        profile,
        json: values.json,
        topics: values.topics,
        since: values.since ? Number(values.since) : 0,
      });
    case 'state':
      return cmdState({ url: values.url, mode, chromePath, extensions, extensionRuntime, profile });
    case 'shot':
      return cmdShot({ url: values.url, mode, out: values.out, chromePath, extensions, extensionRuntime, profile });
    case 'eval':
      return cmdEval({ url: values.url, expr: values.expr, world: values.world, mode, json: values.json, chromePath, extensions, extensionRuntime, profile });
    case 'extract':
      return cmdExtract({
        url: values.url,
        spec: values.spec,
        specFile: values['spec-file'],
        mode,
        json: values.json,
        chromePath,
        extensions,
        extensionRuntime,
        profile,
      });
    case 'ext':
      return cmdExt({
        action: positionals[1],
        spec: positionals[2],
        json: values.json,
        allowUntrusted,
        chromeVersion: (await resolveChrome())?.version ?? undefined,
      });
    case 'profile':
      return cmdProfile({ action: positionals[1] ?? 'list', name: positionals[2], json: values.json });
    case 'login':
      return cmdLogin({
        profile,
        file: values.file,
        browser: values.browser,
        replace: values.replace,
        keepFile: values['keep-file'],
        chromePath,
        mode,
        json: values.json,
      });
    case 'vault':
      return cmdVault({ action: positionals[1] ?? 'list', name: positionals[2], json: values.json });
    case 'cleanup':
      return cmdCleanup({ json: values.json });
    default:
      process.stderr.write(`未知命令: ${command}\n\n${HELP}`);
      process.exitCode = 2;
  }
}

async function cmdUp({ chromePath, system, from, firefox = false, fromDriver, json }) {
  if (firefox) {
    if (system) {
      process.stderr.write('✗ --firefox 与 --system 不能同时使用；系统 Firefox 由 browser_mode=system-firefox 选择\n');
      process.exitCode = 2;
      return;
    }
    const unsupported = firefoxUnavailableReason();
    if (unsupported) {
      process.stderr.write(`✗ ${unsupported}\n`);
      process.exitCode = 1;
      return;
    }
  }

  await mkdir(STATE_DIR, { recursive: true });
  await mkdir(PROFILES_DIR, { recursive: true });
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(CACHE_DIR, { recursive: true });

  if (firefox) {
    const info = await ensureFirefox({ fromFirefox: from, fromDriver });
    if (json) {
      process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
      return;
    }
    process.stdout.write(`✓ 运行时: 固定版本 Firefox ${info.version} + geckodriver ${info.driverVersion}（${info.platform}）\n`);
    process.stdout.write(`  Firefox: ${info.firefoxPath}\n`);
    process.stdout.write(`  驱动:    ${info.driverPath}\n`);
    process.stdout.write(`  缓存:    ${CACHE_DIR}\n`);
    process.stdout.write('  浏览器模式仍由 config.json 的 browser_mode 或 IPSENAV_BROWSER_MODE 选择\n');
    return;
  }

  if (fromDriver) {
    process.stderr.write('✗ --from-driver 只能与 --firefox 一起使用\n');
    process.exitCode = 2;
    return;
  }

  if (system || chromePath) {
    const binary = chromePath ?? findChrome();
    if (!binary) {
      process.stderr.write('✗ 找不到 Chrome/Chromium。用 --chrome 指定，或去掉 --system 让 ipsenav 自己下载。\n');
      process.exitCode = 1;
      return;
    }
    await updateConfig({ stateDir: STATE_DIR, homeDir: HOME_DIR }, {
      mode: 'system',
      chromePath: binary,
      protocolVersion: 1,
      createdAt: new Date().toISOString(),
    });
    if (json) {
      process.stdout.write(`${JSON.stringify({ mode: 'system', chromePath: binary }, null, 2)}\n`);
      return;
    }
    process.stdout.write(`✓ 运行时: 系统 Chrome（${binary}）\n`);
    process.stdout.write(`✓ 工作区: ${STATE_DIR}\n`);
    return;
  }

  let lastPrint = 0;
  const info = await ensureChromium({
    from,
    onProgress: ({ received, total }) => {
      const mb = received / 1048576;
      if (mb - lastPrint >= 20 || received === total) {
        lastPrint = mb;
        process.stderr.write(`\r下载 Chromium ${mb.toFixed(1)}MB${total ? ` / ${(total / 1048576).toFixed(1)}MB` : ''}`);
      }
    },
  });
  if (!json) process.stderr.write('\n');

  await updateConfig({ stateDir: STATE_DIR, homeDir: HOME_DIR }, {
    mode: 'pinned',
    version: info.version,
    chromePath: info.path,
    sha256: info.sha256,
    platform: info.platform,
    installedAt: info.installedAt,
    protocolVersion: 1,
  });

  if (json) {
    process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
    return;
  }
  process.stdout.write(`✓ 运行时: 固定版本 Chromium ${info.version}（${info.platform}）${info.cached ? ' — 已缓存' : ' — 新安装'}\n`);
  process.stdout.write(`  文件: ${info.path}\n`);
  process.stdout.write(`  校验: sha256 ${info.sha256 ?? '(未记录)'}\n`);
  process.stdout.write(`  缓存: ${CACHE_DIR}\n`);
}

async function cmdDoctor(chromePath) {
  let selected = null;
  let selectionError = null;
  try {
    selected = await resolveBrowser();
  } catch (error) {
    selectionError = error.message;
  }
  if (chromePath) {
    selected = { engine: 'chromium', path: chromePath, source: 'system', version: null, requestedMode: null, modeSource: 'option', effectiveMode: 'system-chrome', fallback: false };
    selectionError = null;
  }
  const firefoxSelected = selected?.engine === 'firefox';
  const binary = selected?.path ?? findChrome();
  const pinnedFirefox = await resolvePinnedFirefox().catch(() => null);
  const lines = [];
  lines.push(`${NAME}      ${VERSION}`);
  lines.push(`node         ${process.version}`);
  lines.push(`platform     ${process.platform} ${process.arch}`);
  lines.push(`package      ${ROOT}`);
  lines.push(`home         ${HOME_DIR}（来源 ${STATE_DIR_SOURCE}）`);
  let stateWritable = true;
  try {
    accessSync(STATE_DIR, constants.W_OK);
  } catch {
    stateWritable = false;
  }
  lines.push(`state        ${STATE_DIR}（${stateWritable ? '可读写' : '不可写'}）`);
  lines.push(`config       ${CONFIG_FILE}`);
  lines.push(`profileHome  ${PROFILE_HOME}（来源 ${PROFILE_HOME_SOURCE}）`);
  lines.push(
    `browserMode  ${
      selected
        ? `${selected.effectiveMode}（请求 ${selected.requestedMode ?? 'auto'}，来源 ${selected.modeSource}${selected.fallback ? '，已回退' : ''}）`
        : `不可用：${selectionError}`
    }`,
  );
  lines.push(
    `runtime      ${
      !selected
        ? `不可用：${selectionError}`
        : firefoxSelected
          ? selected.source === 'system'
            ? `系统 Firefox（${selected.firefoxPath}）`
            : `固定版本 Firefox ${selected.version}${pinnedFirefox?.platform ? `（${pinnedFirefox.platform}）` : ''}`
          : selected.source === 'pinned'
            ? `pinned Chromium ${selected.version}（${selected.platform}）`
            : `系统 Chrome（${selected.path}）`
    }`,
  );
  lines.push(`chrome       ${firefoxSelected ? '（当前模式未使用）' : binary ?? '未找到'}`);
  lines.push(`firefox      ${firefoxSelected ? (selected.firefoxPath ?? binary) : pinnedFirefox?.firefoxPath ?? findFirefox() ?? '未找到'}`);
  lines.push(`geckodriver  ${firefoxSelected ? selected.driverPath : pinnedFirefox?.driverPath ?? findGeckodriver() ?? '未找到'}`);
  lines.push(`cache        ${CACHE_DIR}`);

  // 默认启动模式与隔离显示后端；不可用时如实说明，不假装。
  const support = displayHostSupport({ force: true });
  if (process.platform === 'linux') {
    lines.push(
      `display      ${
        support.available
          ? `Xvfb（${support.xvfb}，每个会话独立显示）`
          : `不可用：${support.reason}`
      }`,
    );
    if (binary) {
      const libraries = checkSharedLibraries(binary);
      lines.push(
        `libraries    ${
          !libraries.checked
            ? `未检查${libraries.detail ? `：${libraries.detail.slice(0, 160)}` : ''}`
            : libraries.missing.length
              ? `缺少 ${libraries.missing.join(', ')}`
              : '齐全（ldd）'
        }`,
      );
    }
    const identity = linuxIdentityReport();
    if (identity.root) lines.push('sandbox      当前是 root：Chromium 默认拒绝沙箱，请换普通用户运行');
  }
  let planned = 'headless';
  try {
    planned = resolveLaunchMode();
  } catch (error) {
    planned = `错误（${error.message}）`;
  }
  if (planned === 'isolated') {
    lines.push(`launch       isolated（默认：内核有头，窗口不在你的桌面上）`);
  } else if (planned === 'visible') {
    lines.push('launch       visible（会弹窗；环境变量指定）');
  } else {
    lines.push(`launch       ${planned}（隔离显示不可用：${support.reason ?? `${ENV_PREFIX}_LAUNCH_MODE 指定`}）`);
  }

  const installed = await listInstalled();
  lines.push(`installed    Chromium ${installed.length} 个 / Firefox ${pinnedFirefox ? 1 : 0} 个`);

  let persistentProfiles = [];
  try {
    persistentProfiles = await listProfiles();
  } catch {
    persistentProfiles = [];
  }
  let tempProfiles = 0;
  try {
    tempProfiles = (await readdir(TEMP_PROFILES_DIR)).length;
  } catch {
    tempProfiles = 0;
  }
  lines.push(
    `profiles     持久 ${persistentProfiles.length} 个${
      persistentProfiles.length ? `（${persistentProfiles.map((item) => item.name).join(', ')}）` : ''
    } / 临时 ${tempProfiles} 个（${PROFILES_DIR}）`,
  );
  if (persistentProfiles.length === 0) {
    lines.push('             默认一次性（profiles/temp，关闭即删）；--profile <name> 可跨会话保留登录态');
  }

  if (!selectionError) {
    const session = await Session.open(chromePath ? { chromePath: binary } : {});
    try {
      lines.push(`browser      ${session.browser.product}`);
      lines.push(
        `mode         ${session.mode}${session.chrome.fallbackReason ? `（回退：${session.chrome.fallbackReason}）` : ''}`,
      );
      if (session.chrome.desktop) {
        lines.push(
          session.chrome.backend === 'xvfb'
            ? `display      ${session.chrome.desktop}（私有 Xvfb${
                session.chrome.displayTransport === 'tcp' ? '；X11 目录不可写，使用带随机 cookie 的 TCP 回退' : ''
              }，不可见）`
            : `desktop      ${session.chrome.desktop}（非输入桌面，不可见）`,
        );
      }
      lines.push(`viewport     ${session.viewport.w}×${session.viewport.h} @${session.viewport.dpr}`);
      lines.push(
        session.engine === 'firefox'
          ? 'input        WebDriver BiDi（可信鼠标/键盘/触摸；支持原子双击；不支持显式 IME 组合与合成 HTML5 drop）'
          : 'input        CDP（T0 通用档：事件可信，但不移动系统光标）',
      );
      lines.push('capability   真实光标 ✗  平台隔离 ✓  需要管理员 ✗');
      lines.push('observe      outline / compact / focus / cursor / semantic / brief / thumb(L1) / region(L2) / ocr；stream(L3) ✗');
      lines.push('events       navigation / network / console / dialog / download / error');
      lines.push('extract      fields / table / links / text（确定性，不接模型）');
      lines.push(
        session.engine === 'firefox'
          ? 'login        内置登录窗口 / cookie 导入 → 持久 Firefox profile（不需要密码；分区 cookie 如实跳过）'
          : 'login        扩展导出 / 内置窗口登录 → 持久 profile（不需要密码；不 attach 用户浏览器）',
      );
      const ocr = await probeOcr();
      lines.push(
        `ocr          ${
          ocr.available
            ? `${ocr.engine}${ocr.languages?.length ? `（${ocr.languages.join(', ')}）` : ''}`
            : `不可用：${ocr.error ?? '没有可用引擎'}`
        }`,
      );
      const llm = llmStatus();
      lines.push(
        `llm          ${
          llm.configured
            ? `${llm.model} @ ${llm.baseUrl}`
            : `未配置（设置 ${ENV_PREFIX}_LLM_API_KEY 后可用 level:"brief" / ask）`
        }`,
      );
      const vault = await vaultInfo().catch(() => null);
      const secretSupport = process.platform === 'linux' ? secretServiceSupport() : { available: true };
      lines.push(
        `vault        ${
          !vault
            ? '不可用'
            : secretSupport.available
              ? `${vault.entries} 条（${vault.file}）`
              : `${vault.entries} 条元数据；写入/读取不可用：${secretSupport.reason}`
        }`,
      );
      const webdriver = await session.eval('String(navigator.webdriver)').catch(() => 'unknown');
      lines.push(
        session.engine === 'firefox'
          ? `fingerprint  navigator.webdriver=${webdriver}（Firefox 原生自动化标志，不等同于 Chromium 隐藏策略）`
          : `fingerprint  navigator.webdriver=${webdriver}${
              automationFlagActive() ? '（AutomationControlled 已关）' : `（${ENV_PREFIX}_NO_AUTOMATION_FLAG=1）`
            }`,
      );
      if (webdriver === 'true' && session.engine !== 'firefox') lines.push('             提示：webdriver=true（应恒为 false，见 README 的已知边界）');
    } finally {
      await session.close();
    }
  }

  process.stdout.write(`${lines.join('\n')}\n`);
}

async function cmdDemo({ mode, out, chromePath, extensions = [], extensionRuntime = false, profile }) {
  const outDir = out ? path.resolve(out) : OUT_DIR;
  await mkdir(outDir, { recursive: true });

  const started = Date.now();
  const report = { startedAt: new Date().toISOString(), mode: null, desktop: null, scenes: {} };
  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  report.mode = session.mode;
  report.desktop = session.chrome.desktop ?? null;

  try {
    // 场景一：轨迹 + 点击，验证事件完整性与时序
    const hitUrl = pathToFileURL(path.join(FIXTURES_DIR, 'hit-test.html')).href;
    await session.navigate(hitUrl);

    const act = await session.act([
      { op: 'mouse.move', to: [580, 330], duration: 520 },
      { op: 'delay', ms: 70 },
      { op: 'mouse.down' },
      { op: 'delay', ms: 55 },
      { op: 'mouse.up' },
      { op: 'waitFor', selector: '#target[data-clicked]', timeout: 2000 },
    ]);

    const events = await session.eval('window.__events');
    const clicks = Number(await session.eval('document.getElementById("target").dataset.clicked ?? "0"'));
    const types = [...new Set(events.map((e) => e.type))];
    const moves = events.filter((e) => e.type === 'mousemove');
    const trusted = events.every((e) => e.isTrusted);

    report.scenes.hitTest = {
      ok: act.ok,
      events: events.length,
      types,
      moves: moves.length,
      trusted,
      clicks,
      timing: act.timing,
    };

    const snapshot = await session.observe();
    report.scenes.hitTest.snapshot = {
      id: snapshot.snapshotId,
      nodes: snapshot.page.nodes.length,
      bytes: JSON.stringify(snapshot).length,
      sample: snapshot.page.nodes.slice(0, 6).map((n) => `${n.ref} ${n.role} "${n.name}"`),
    };

    const shot = await session.screenshot();
    await writeBytes(path.join(outDir, 'demo-hit-test.png'), shot);

    // 场景二：观察 → 填表 → 提交，验证"原语组合完成任务"
    const formUrl = pathToFileURL(path.join(FIXTURES_DIR, 'form.html')).href;
    await session.navigate(formUrl);
    const form = await session.observe();
    const email = form.page.nodes.find((n) => n.role === 'textbox' && n.name.includes('邮箱'));
    const password = form.page.nodes.find((n) => n.role === 'textbox' && n.name.includes('密码'));
    const submit = form.page.nodes.find((n) => n.role === 'button' && n.name.includes('提交'));

    let formOk = false;
    let submitted = '';
    if (email && password && submit) {
      const run = await session.act([
        { op: 'fill', ref: email.ref, text: 'human@example.com', wpm: 60 },
        { op: 'fill', ref: password.ref, text: 's3cret-pass', wpm: 60 },
        { op: 'click', ref: submit.ref, pause: 80 },
        { op: 'waitFor', expression: 'window.__submitted === true', timeout: 3000 },
      ]);
      formOk = run.ok;
      submitted = await session.eval('document.getElementById("result").textContent');
      report.scenes.form = {
        ok: run.ok,
        nodes: form.page.nodes.length,
        refs: { email: email.ref, password: password.ref, submit: submit.ref },
        submitted,
        timing: run.timing,
      };
      const shot2 = await session.screenshot();
      await writeBytes(path.join(outDir, 'demo-form.png'), shot2);
    } else {
      report.scenes.form = { ok: false, reason: '未找到表单控件', nodes: form.page.nodes.map((n) => `${n.role}:${n.name}`) };
    }

    report.ok = Boolean(report.scenes.hitTest.ok && report.scenes.hitTest.trusted && clicks > 0 && formOk);
    report.elapsedMs = Date.now() - started;
    await writeJson(path.join(outDir, 'demo-report.json'), report);

    printDemoReport(report, outDir);
    if (!report.ok) process.exitCode = 1;
  } finally {
    await session.close();
  }
}

function printDemoReport(report, outDir) {
  const hit = report.scenes.hitTest;
  const form = report.scenes.form;
  const dev = hit.timing?.deviationMs ?? {};
  process.stdout.write('\n=== Ipsenav demo ===\n');
  process.stdout.write(`场景 1  轨迹点击   ${hit.ok ? '✓' : '✗'}  events=${hit.events} moves=${hit.moves} trusted=${hit.trusted} clicks=${hit.clicks}\n`);
  process.stdout.write(`         时序偏差   p50=${dev.p50}ms p95=${dev.p95}ms max=${dev.max}ms\n`);
  process.stdout.write(`         快照       ${hit.snapshot.nodes} 节点 / ${hit.snapshot.bytes} 字节\n`);
  process.stdout.write(`场景 2  填表提交   ${form?.ok ? '✓' : '✗'}  ${form?.submitted ?? form?.reason ?? ''}\n`);
  process.stdout.write(`产出    ${outDir}\n`);
}

async function cmdAct({ url, file, mode, json, chromePath, extensions = [], extensionRuntime = false, profile }) {
  if (!file) {
    process.stderr.write('act 需要 --file <steps.json>\n');
    process.exitCode = 2;
    return;
  }
  const raw = JSON.parse(await readFile(file, 'utf8'));
  const steps = Array.isArray(raw) ? raw : raw.steps;

  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  try {
    if (url) await session.navigate(url);
    const result = await session.act(steps, { stopOnError: true, seed: 1 });
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`${result.ok ? '✓' : '✗'} steps=${result.executed} duration=${result.durationMs}ms\n`);
      const dev = result.timing?.deviationMs;
      if (dev) process.stdout.write(`时序偏差 p50=${dev.p50}ms p95=${dev.p95}ms max=${dev.max}ms\n`);
      if (!result.ok) process.stdout.write(`${JSON.stringify(result.error, null, 2)}\n`);
    }
    if (!result.ok) process.exitCode = 1;
  } finally {
    await session.close();
  }
}

async function cmdObserve({
  url,
  mode,
  json,
  chromePath,
  extensions = [],
  extensionRuntime = false,
  profile,
  occlusion,
  level,
  task,
  briefMode,
  llmBaseUrl,
  llmModel,
  focus,
  limit,
  offset,
  depth,
  fresh,
  ocr,
  lang,
  region,
  scale,
  width,
  out,
}) {
  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  try {
    if (url) await session.navigate(url);

    // 视觉层：L1 缩略图 / L2 局部高清，落盘或直接给 base64。
    if (level === 'thumb' || level === 'region') {
      const view = await session.observe({ level, region, scale, width });
      const ext = view.image.format === 'jpeg' ? 'jpg' : 'png';
      const target = out ? path.resolve(out) : path.join(OUT_DIR, `view-${level}-${Date.now()}.${ext}`);
      await mkdir(path.dirname(target), { recursive: true });
      await writeBytes(target, Buffer.from(view.image.base64, 'base64'));
      if (json) {
        const { image, ...rest } = view;
        process.stdout.write(`${JSON.stringify({ ...rest, image: { ...image, base64: undefined, path: target } }, null, 2)}\n`);
        return;
      }
      process.stdout.write(
        `✓ ${target}  ${view.image.width}×${view.image.height}  ${view.image.bytes}B  (${level}, scale ${view.image.scale}, dpr ${view.viewport.dpr})\n`,
      );
      return;
    }

    const snapshot = await session.observe({
      level,
      task,
      mode: briefMode,
      llm: llmBaseUrl || llmModel ? { baseUrl: llmBaseUrl, model: llmModel } : undefined,
      focus: parseFocus(focus),
      limit,
      offset,
      depth,
      fresh,
      ocr,
      lang,
      occlusion,
      region,
      scale,
      width,
    });

    if (json) {
      process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
      if (out && snapshot.level === 'ocr') {
        await mkdir(path.dirname(path.resolve(out)), { recursive: true });
        await writeJson(path.resolve(out), snapshot);
      }
      return;
    }

    if (snapshot.level === 'brief') {
      const usage = snapshot.usage?.totalTokens;
      process.stdout.write(
        `${snapshot.fallback ? 'brief（降级）' : 'brief'} ${snapshot.model ?? ''}  ${snapshot.elapsedMs}ms${usage ? `  ${usage} tokens` : ''}\n`,
      );
      if (snapshot.warning) process.stdout.write(`! ${snapshot.warning}\n`);
      process.stdout.write(`${snapshot.answer}\n`);
      for (const candidate of snapshot.candidates ?? []) {
        const label = candidate.source === 'ocr' ? candidate.text : `${candidate.role} ${candidate.name}`;
        process.stdout.write(
          `${String(candidate.ref).padEnd(5)} ${candidate.source.padEnd(4)} ${JSON.stringify(label).slice(0, 70)}  box=${candidate.box.join(',')}${candidate.visible === false ? '  [视口外]' : ''}\n`,
        );
      }
      return;
    }

    if (snapshot.level === 'ocr') {
      process.stdout.write(
        `OCR ${snapshot.engine}${snapshot.lang ? `/${snapshot.lang}` : ''}  ${snapshot.lines.length} 行 / ${snapshot.image.width}×${snapshot.image.height}\n`,
      );
      for (const line of snapshot.lines) {
        process.stdout.write(`${JSON.stringify(line.text).slice(0, 80)}  box=${line.box.join(',')}\n`);
      }
      return;
    }

    if (snapshot.level === 'outline') {
      const counts = snapshot.outline.counts;
      process.stdout.write(
        `地图 ${snapshot.snapshotId}  ${counts.nodes} 节点（${counts.interactive} 可交互 / ${counts.visible} 可见）  ${JSON.stringify(snapshot).length}B\n`,
      );
      for (const section of snapshot.outline.sections.slice(0, 8)) {
        process.stdout.write(
          `  ${section.kind.padEnd(10)} ${JSON.stringify(section.name).slice(0, 40)}  y=${section.docBox[1]}..${section.docBox[1] + section.docBox[3]}  交互=${section.interactive}\n`,
        );
      }
    } else {
      process.stdout.write(
        `${snapshot.level} ${snapshot.snapshotId}  ${snapshot.page.shown}/${snapshot.page.total} 节点  ${JSON.stringify(snapshot).length}B\n`,
      );
    }

    for (const node of snapshot.page.nodes ?? []) {
      process.stdout.write(
        `${node.ref?.padEnd(5)} ${node.role.padEnd(12)} ${JSON.stringify(node.name).slice(0, 60)}  box=${node.box.join(',')}${node.visible === false ? '  [视口外]' : ''}${node.covered ? '  [covered]' : ''}\n`,
      );
    }
  } finally {
    await session.close();
  }
}

/** `--focus '订单 2500'` 或 `--focus '{"role":"button","regex":"提交"}'`。 */
function parseFocus(text) {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      throw new Error(`--focus JSON 解析失败: ${error.message}`);
    }
  }
  return text;
}

/** `--region 10,20,300,200` 或 JSON 数组。 */
function parseRegion(text) {
  if (!text) return undefined;
  if (text.trim().startsWith('[')) {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.map(Number) : undefined;
  }
  return text.split(',').map((value) => Number(value.trim()));
}

async function cmdEvents({ url, mode, chromePath, extensions = [], extensionRuntime = false, profile, json, topics, since }) {
  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  try {
    const wanted = topics ? topics.split(',').map((topic) => topic.trim()).filter(Boolean) : undefined;
    if (wanted?.includes('network')) await session.subscribe(['network']);
    if (url) await session.navigate(url);
    const result = session.events({ topics: wanted, since });
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(`事件 ${result.events.length} 条（seq=${result.seq}，丢弃 ${result.dropped}）\n`);
    for (const event of result.events) {
      process.stdout.write(`#${event.seq} ${event.topic.padEnd(10)} ${JSON.stringify(event).slice(0, 160)}\n`);
    }
  } finally {
    await session.close();
  }
}

async function cmdState({ url, mode, chromePath, extensions = [], extensionRuntime = false, profile }) {
  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  try {
    if (url) await session.navigate(url);
    process.stdout.write(`${JSON.stringify(await session.state(), null, 2)}\n`);
  } finally {
    await session.close();
  }
}

async function cmdEval({ url, expr, world, mode, json, chromePath, extensions = [], extensionRuntime = false, profile }) {
  if (!expr) {
    process.stderr.write('eval 需要 --expr <js>\n');
    process.exitCode = 2;
    return;
  }
  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  try {
    if (url) await session.navigate(url);
    const value = await session.eval(expr, { world: world ?? 'main', awaitPromise: true });
    if (json) {
      process.stdout.write(`${JSON.stringify({ value }, null, 2)}\n`);
      return;
    }
    process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`);
  } finally {
    await session.close();
  }
}

async function cmdExtract({ url, spec, specFile, mode, json, chromePath, extensions = [], extensionRuntime = false, profile }) {
  const raw = specFile ? await readFile(specFile, 'utf8') : spec;
  if (!raw) {
    process.stderr.write('extract 需要 --spec <json> 或 --spec-file <path>\n');
    process.exitCode = 2;
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    process.stderr.write('extract 的 spec 不是合法 JSON\n');
    process.exitCode = 2;
    return;
  }

  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  try {
    if (url) await session.navigate(url);
    const result = await session.extract(parsed);
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    const head = `${result.mode}  scope=${result.scope}  ${result.bytes}B${result.truncated ? '（已截断）' : ''}`;
    process.stdout.write(`${head}\n`);
    for (const item of result.items ?? []) {
      process.stdout.write(`  ${item.name} = ${JSON.stringify(item.value)}${item.count > 1 ? ` ×${item.count}` : ''}\n`);
    }
    for (const row of (result.rows ?? []).slice(0, 20)) {
      process.stdout.write(`  ${JSON.stringify(row)}\n`);
    }
    for (const link of (result.links ?? []).slice(0, 20)) {
      process.stdout.write(`  ${link.text || '(无文本)'} → ${link.href}\n`);
    }
    if (result.text) process.stdout.write(`${result.text}\n`);
  } finally {
    await session.close();
  }
}

async function cmdExt({ action = 'list', spec, json, allowUntrusted = false, chromeVersion }) {
  if (action === 'list') {
    const items = await listPrepared();
    if (json) {
      process.stdout.write(`${JSON.stringify({ extensions: items }, null, 2)}\n`);
      return;
    }
    if (items.length === 0) {
      process.stdout.write('缓存里没有扩展\n');
      return;
    }
    for (const item of items) {
      process.stdout.write(`${item.id ?? '-'}  ${item.name}@${item.version}  ${item.dir}\n`);
    }
    return;
  }

  if (action === 'install' || action === 'prepare') {
    if (!spec) {
      process.stderr.write('ext install 需要 <id|path|url>\n');
      process.exitCode = 2;
      return;
    }
    const meta = await prepareExtension(spec, { allowUntrusted, chromeVersion });
    if (json) {
      process.stdout.write(`${JSON.stringify(meta, null, 2)}\n`);
      return;
    }
    process.stdout.write(`✓ 已准备 ${meta.name}@${meta.version}（来源 ${meta.source}）\n`);
    process.stdout.write(`  目录: ${meta.dir}\n`);
    process.stdout.write(`  用法: ipsenav act --extension ${meta.dir} ...\n`);
    return;
  }

  if (action === 'remove') {
    if (!spec) {
      process.stderr.write('ext remove 需要 <id|path>\n');
      process.exitCode = 2;
      return;
    }
    const result = await removePrepared(spec);
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (result.removed) {
      process.stdout.write(`✓ 已删除 ${result.dir}\n`);
    } else {
      process.stderr.write(`✗ ${result.reason}\n`);
      process.exitCode = 1;
    }
    return;
  }

  process.stderr.write(`未知 ext 子命令: ${action}（可用 install / list / remove）\n`);
  process.exitCode = 2;
}

/**
 * vault 子命令：set / list / rm。
 * 明文只从 stdin 进来，不走命令行参数——参数会进进程列表与 shell 历史。
 */
async function cmdVault({ action = 'list', name, json }) {
  if (action === 'list') {
    const secrets = await listSecrets();
    if (json) {
      process.stdout.write(`${JSON.stringify({ secrets }, null, 2)}\n`);
      return;
    }
    if (secrets.length === 0) {
      process.stdout.write('凭据库为空（ipsenav vault set <name> 从 stdin 写入）\n');
      return;
    }
    for (const secret of secrets) {
      process.stdout.write(`  ${secret.name}  ${secret.updatedAt ?? '-'}\n`);
    }
    return;
  }

  if (action === 'set') {
    if (!name) {
      process.stderr.write('vault set 需要 <name>\n');
      process.exitCode = 2;
      return;
    }
    if (process.stdin.isTTY) {
      process.stderr.write('vault set 从 stdin 读凭据；交互终端会回显，请改用管道，例如：\n');
      process.stderr.write(`  ipsenav vault set ${name} < secret.txt\n`);
      process.exitCode = 2;
      return;
    }
    const value = (await readStdinText()).replace(/\r?\n$/, '');
    const result = await setSecret(name, value);
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `✓ 已写入凭据 ${result.name}（${process.platform === 'win32' ? 'DPAPI CurrentUser' : '系统 Secret Service'} 保护，位置见 doctor）\n`,
      );
    }
    return;
  }

  if (action === 'rm' || action === 'remove') {
    if (!name) {
      process.stderr.write('vault rm 需要 <name>\n');
      process.exitCode = 2;
      return;
    }
    const result = await removeSecret(name);
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (result.removed) {
      process.stdout.write(`✓ 已删除凭据 ${result.name}\n`);
    } else {
      process.stderr.write(`✗ 没有凭据 ${result.name}\n`);
      process.exitCode = 1;
    }
    return;
  }

  process.stderr.write(`未知 vault 子命令: ${action}（可用 set / list / rm）\n`);
  process.exitCode = 2;
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * profile 子命令：list / rm。
 * 持久 profile 存的是登录态，所以只提供显式删除，不放进 cleanup 的顺手清理里。
 */
async function cmdProfile({ action = 'list', name, json }) {
  if (action === 'list' || action === 'ls') {
    const profiles = await listProfiles();
    if (json) {
      process.stdout.write(`${JSON.stringify({ dir: PROFILES_DIR, profiles }, null, 2)}\n`);
      return;
    }
    if (profiles.length === 0) {
      process.stdout.write(`没有持久 profile（${PROFILES_DIR}）\n`);
      process.stdout.write('  默认会话在 profiles/temp 下，关闭即删；要保留登录态用 --profile <name>\n');
      return;
    }
    process.stdout.write(`持久 profile ${profiles.length} 个（${PROFILES_DIR}）\n`);
    for (const item of profiles) {
      const state = item.locked ? `使用中 pid ${item.lock.pid}（${item.lock.startedAt}）` : '空闲';
      process.stdout.write(`  ${item.name.padEnd(20)} ${state}  最后使用 ${item.lastUsedAt}\n`);
    }
    return;
  }

  if (action === 'rm' || action === 'remove' || action === 'delete') {
    if (!name) {
      process.stderr.write('用法: ipsenav profile rm <name>\n');
      process.exitCode = 2;
      return;
    }
    const result = await removeProfile(name);
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(`✓ 已删除 profile ${result.name}（${result.dir}）\n`);
    return;
  }

  process.stderr.write(`未知 profile 子命令: ${action}（可用 list / rm）\n`);
  process.exitCode = 2;
}

/**
 * login：把浏览器里的登录态写进一个持久 profile。两种入口：
 *
 * - 默认：接收扩展导出的 cookie JSON（`--file` / stdin），适合"已经登录的日常 Chrome"；
 * - `--browser`：我们自己开一个临时浏览器窗口，用户在里面登录后按回车，直接读它的 cookie。
 *
 * 两条路都不读密码、不落临时副本（`--browser` 的窗口关闭即删）。为什么不能直接读
 * 用户日常 Chrome：Chrome 127+ 的 v20 App-Bound Encryption 让复制 profile 解不开，
 * Chrome 136+ 又禁止对默认 profile 开调试端口
 */
async function cmdLogin({ profile, file, browser = false, replace = false, keepFile = false, chromePath, mode, json }) {
  if (!profile) {
    process.stderr.write('login 需要 --profile <name>（cookie 要写进一个持久 profile）\n');
    process.exitCode = 2;
    return;
  }
  if (browser) {
    if (file) {
      process.stderr.write('✗ --browser 与 --file 只能选一个\n');
      process.exitCode = 2;
      return;
    }
    if (mode && mode !== 'visible') {
      process.stderr.write('✗ --browser 需要可见窗口，不能与 --headless / --isolated 同用\n');
      process.exitCode = 2;
      return;
    }
    return cmdLoginBrowser({ profile, replace, chromePath, json });
  }
  if (!file && process.stdin.isTTY) {
    process.stderr.write('login 需要 --file <path>，或把导出 JSON 通过管道传进来：\n');
    process.stderr.write(`  1) chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → ${path.join(ROOT, 'extensions', 'login-export')}\n`);
    process.stderr.write('  2) 点扩展图标 →「复制 JSON」（或「保存为文件」）\n');
    process.stderr.write('  3) Get-Clipboard -Raw | node src/cli.js login --profile work\n');
    process.exitCode = 2;
    return;
  }

  const sourcePath = file && file !== '-' ? path.resolve(file) : null;
  const text = sourcePath ? await readFile(sourcePath, 'utf8') : await readStdinText();
  const parsed = parseLoginExport(text);
  if (parsed.count === 0) {
    process.stderr.write('✗ 没有可导入的 cookie（全部过期、非法或被去重）\n');
    process.exitCode = 1;
    return;
  }

  const result = await importLoginState({
    profile,
    cookies: parsed.cookies,
    chromePath,
    mode: mode ?? 'headless',
    replace,
  });

  let deleted = false;
  if (sourcePath && !keepFile) {
    await rm(sourcePath, { force: true }).catch(() => {});
    deleted = true;
  }

  if (json) {
    process.stdout.write(`${JSON.stringify({
      ...result,
      parsed: { dropped: parsed.dropped, duplicates: parsed.duplicates, bytes: parsed.bytes },
      sourceDeleted: deleted,
    }, null, 2)}\n`);
    return;
  }
  process.stdout.write(`✓ 已导入 ${result.verified}/${result.imported} 条 cookie 到 profile "${profile}"（${result.domains} 个站点，${result.durationMs}ms）\n`);
  if (parsed.dropped) process.stdout.write(`  丢弃 ${parsed.dropped} 条非法/过期 cookie\n`);
  if (result.sessionConverted) process.stdout.write(`  ${result.sessionConverted} 条 session cookie 已改为 30 天后过期（否则关掉浏览器就丢）\n`);
  if (result.verified < result.imported) {
    process.stdout.write(`  ${result.imported - result.verified} 条写入后未验证（可能被 Chrome 按策略拒绝）\n`);
  }
  if (deleted) process.stdout.write(`  源文件已删除：${sourcePath}\n`);
  process.stdout.write(`  之后用 --profile ${profile} 打开会话即为已登录；profile 目录就是登录凭证，别共享、别提交。\n`);
}

/**
 * 内置登录窗口：开可见浏览器 → 用户登录 → 回车 → 写入 profile。
 * Chromium 复制 cookie；Firefox 提交目标 profile 的克隆。
 * 非交互环境（管道 / RPC）不支持这条路，明确报错，避免开出一个没人按回车的窗口。
 */
async function cmdLoginBrowser({ profile, replace, chromePath, json }) {
  if (!process.stdin.isTTY) {
    process.stderr.write('✗ --browser 需要交互终端：要在弹出的窗口里登录，再回终端按回车。\n');
    process.stderr.write('  非交互环境请用扩展导出（--file / stdin），或用 RPC login.begin / login.commit。\n');
    process.exitCode = 2;
    return;
  }

  let session;
  try {
    session = await openLoginBrowser({ chromePath, profile });
  } catch (error) {
    process.stderr.write(`✗ 打不开登录窗口：${error.message}\n`);
    process.exitCode = 1;
    return;
  }

  const firefoxClone = Boolean(session?.firefoxLogin);
  process.stdout.write(firefoxClone
    ? '登录窗口已打开（使用目标 Firefox profile 的临时克隆，不碰你的日常 Firefox）。\n'
    : '登录窗口已打开（临时 profile，关闭即删；不碰你的日常 Chrome）。\n');
  process.stdout.write('  1) 在窗口里登录需要的网站（地址栏直接输入网址）。\n');
  process.stdout.write('  2) 登录完成后回到这里按回车。\n');
  process.stdout.write(firefoxClone
    ? '  提交时把克隆换入目标 profile，保留已有 Cookie、站点存储与分区属性；不读取密码。\n\n'
    : '  只复制 cookie，不保存用户名/密码，不复制浏览历史。\n\n');

  try {
    let captured;
    for (;;) {
      await waitForEnter('登录完成后按回车（Ctrl+C 取消）... ');
      captured = await captureLoginCookies(session);
      if (captured.cookies.length > 0) break;
      const again = await waitForEnter('没有捕获到 cookie。登录后按回车重试，输入 q 回车退出: ');
      if (again.trim().toLowerCase() === 'q') {
        process.stderr.write('✗ 已取消：没有捕获到 cookie\n');
        process.exitCode = 1;
        return;
      }
    }

    process.stdout.write(`✓ 捕获 ${captured.cookies.length} 条 cookie（${captured.domains} 个站点）\n`);
    let result;
    if (session.firefoxLogin) {
      // Firefox：直接提交克隆 profile，保留 CHIPS 分区属性和其它站点数据。
      const committed = await commitFirefoxLoginProfile(session);
      result = {
        ...committed,
        imported: committed.copiedCookies,
        accepted: committed.copiedCookies,
        verified: committed.copiedCookies,
        domains: captured.domains,
        batches: 0,
        sessionConverted: committed.sessionConverted,
        replaced: false,
      };
    } else {
      result = await importWithBusyRetry({ profile, cookies: captured.cookies, chromePath, replace });
    }

    if (json) {
      process.stdout.write(`${JSON.stringify({
        ...result,
        source: 'builtin-browser',
        captured: {
          total: captured.total,
          dropped: captured.dropped,
          duplicates: captured.duplicates,
          truncated: captured.truncated,
          domains: captured.domains,
          topDomains: captured.topDomains,
        },
      }, null, 2)}\n`);
      return;
    }

    process.stdout.write(`✓ 已导入 ${result.verified}/${result.imported} 条 cookie 到 profile "${profile}"（${result.domains} 个站点，${result.durationMs}ms）\n`);
    if (captured.topDomains.length) {
      process.stdout.write(`  站点：${captured.topDomains.map((item) => `${item.domain}(${item.count})`).join('、')}\n`);
    }
    if (captured.dropped) process.stdout.write(`  丢弃 ${captured.dropped} 条非法/过期 cookie\n`);
    if (result.sessionConverted) process.stdout.write(`  ${result.sessionConverted} 条 session cookie 已改为 30 天后过期（否则关掉浏览器就丢）\n`);
    if (captured.truncated) process.stdout.write(`  超出上限，截断 ${captured.truncated} 条\n`);
    process.stdout.write(session?.firefoxLogin === null && result?.method === 'firefox-profile-clone'
      ? '  登录窗口已关闭，克隆 profile 已换入目标；旧副本已删除。\n'
      : '  登录窗口已关闭，临时 profile 已删除。\n');
    process.stdout.write(`  之后用 --profile ${profile} 打开即为已登录；profile 目录就是登录凭证，别共享、别提交。\n`);
  } catch (error) {
    if (error?.code === 'CANCELLED') {
      process.stderr.write(firefoxClone
        ? '\n✗ 已取消：登录窗口已关闭，没有修改目标 profile\n'
        : '\n✗ 已取消：登录窗口已关闭，没有写入任何 cookie\n');
      process.exitCode = 130;
      return;
    }
    process.stderr.write(`✗ 读取/导入登录态失败：${error.message}\n`);
    process.exitCode = 1;
  } finally {
    await cancelFirefoxLoginProfile(session).catch(() => {});
  }
}

/**
 * 等一次回车。Ctrl+C 不直接杀进程：拒绝一个 CANCELLED，让调用方先关掉登录窗口，
 * 否则临时 profile 与浏览器进程会留在机器上。
 */
function waitForEnter(question) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      process.removeListener('SIGINT', onSigint);
      rl.close();
      callback(value);
    };
    const onSigint = () => finish(reject, Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
    process.once('SIGINT', onSigint);
    rl.question(question, (answer) => finish(resolve, answer));
    rl.once('close', () => finish(resolve, ''));
  });
}

/** 目标 profile 被另一个会话占用时，让用户关掉它再按回车重试，而不是丢掉刚捕获的 cookie。 */
async function importWithBusyRetry({ profile, cookies, chromePath, replace }) {
  for (;;) {
    try {
      return await importLoginState({ profile, cookies, chromePath, mode: 'headless', replace });
    } catch (error) {
      if (error?.code !== 'PROFILE_BUSY' || !process.stdin.isTTY) throw error;
      await waitForEnter(`profile "${profile}" 正被另一个会话占用；关掉它后按回车重试（Ctrl+C 取消）... `);
    }
  }
}

async function cmdCleanup({ json }) {
  const removed = [];
  const failed = [];

  const sweep = async (dir, only) => {
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.name.endsWith('.zip')) continue;
      if (only && !only(entry.name)) continue;
      const target = path.join(dir, entry.name);
      let ok = false;
      for (let i = 0; i < 5; i += 1) {
        try {
          await rm(target, { recursive: true, force: true });
          ok = true;
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
      (ok ? removed : failed).push(target);
    }
  };

  // 先收掉可能残留的桌面宿主：宿主被杀的 Job 会带走它启动的浏览器，
  // 这样后面的 profile 才删得掉（顺序不能反）。
  removed.push(...(await cleanupDesktopHosts()));

  // 只清一次性会话：profiles/temp 下的全部，以及 v0.11 及更早版本留在 profiles/ 下的 run-*。
  // 命名 profile 里是登录态，永远不在这里删。
  await sweep(TEMP_PROFILES_DIR);
  await sweep(PROFILES_DIR, (name) => name.startsWith('run-'));
  await sweep(path.join(CACHE_DIR, 'tmp'));
  // 只清"主进程已死"的锁；活着的会话不动，profile 数据一个字节都不删。
  const clearedLocks = await clearStaleLocks().catch(() => []);
  removed.push(...clearedLocks.map((name) => `lock:${name}`));
  const persistent = await listProfiles().catch(() => []);

  // v0.6.1：升级前跑过的会话可能在通知区/开始菜单留下 OmniboxEverywhere 的痕迹，
  // 现在默认已关掉该特性，这里把历史残留一并清掉（只动指向本项目 pinned 构建的项）。
  const residue = await cleanupSystemResidue();
  removed.push(...residue);

  if (json) {
    process.stdout.write(`${JSON.stringify({ removed, failed }, null, 2)}\n`);
  } else {
    process.stdout.write(`✓ 清理 ${removed.length} 项${failed.length ? `，${failed.length} 项被占用` : ''}\n`);
    if (persistent.length > 0) {
      process.stdout.write(`  持久 profile 未动（${persistent.map((item) => item.name).join(', ')}）；要删用 ipsenav profile rm <name>\n`);
    }
    for (const item of removed) {
      if (item.startsWith('tray:') || item.startsWith('lnk:') || item.startsWith('host:') || item.startsWith('lock:')) {
        process.stdout.write(`  - ${item}\n`);
      }
    }
    for (const item of failed) process.stdout.write(`  ! ${item}\n`);
  }
}

/**
 * 清掉系统托盘与开始菜单里由本项目留下的历史残留（仅 Windows）。
 * 只处理"指向我们 pinned Chromium"的项，不碰用户自己的 Chrome。
 */
async function cleanupSystemResidue() {
  if (process.platform !== 'win32') return [];
  const pinned = await resolvePinnedChrome();
  if (!pinned) return [];

  const quote = (value) => value.replace(/'/g, "''");
  const proxy = path.join(path.dirname(pinned.path), 'chrome_proxy.exe');
  const script = [
    `$exe = '${quote(pinned.path)}'`,
    `$proxy = '${quote(proxy)}'`,
    '$removed = @()',
    "Get-ChildItem 'HKCU:\\Control Panel\\NotifyIconSettings' -ErrorAction SilentlyContinue | ForEach-Object {",
    '  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue',
    '  if ($p.ExecutablePath -and ($p.ExecutablePath -ieq $exe)) {',
    '    Remove-Item $_.PSPath -Recurse -Force -ErrorAction SilentlyContinue',
    "    $removed += 'tray:' + $_.PSChildName",
    '  }',
    '}',
    "Get-ChildItem (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs') -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {",
    '  $sh = New-Object -ComObject WScript.Shell',
    '  $lnk = $sh.CreateShortcut($_.FullName)',
    '  if ($lnk.TargetPath -and ($lnk.TargetPath -ieq $proxy)) {',
    '    Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue',
    "    $removed += 'lnk:' + $_.FullName",
    '  }',
    '}',
    '$removed',
  ].join('\n');

  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return String(result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('tray:') || line.startsWith('lnk:'));
}

/**
 * 杀掉仍在运行的隔离桌面宿主（Windows）。宿主被杀时 Job 的 KILL_ON_JOB_CLOSE
 * 会带走它启动的浏览器，所以这里不需要也不应该按 chrome.exe 名字乱杀。
 */
async function cleanupDesktopHosts() {
  if (process.platform !== 'win32') return [];
  const scriptPath = DESKTOP_SCRIPT.replace(/'/g, "''");
  const script = [
    `$script = '${scriptPath}'`,
    "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe' OR Name='pwsh.exe'\" | Where-Object {",
    // 排除自己：这个清理脚本的命令行里也含脚本路径，不能把自己也 Stop-Process 掉。
    `  $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine -like ('*' + $script + '*'))`,
    '} | ForEach-Object {',
    '  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue',
    "  'host:' + $_.ProcessId",
    '}',
  ].join('\n');

  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return String(result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('host:'));
}

async function cmdShot({ url, mode, out, chromePath, extensions = [], extensionRuntime = false, profile }) {
  const target = out ? path.resolve(out) : path.join(OUT_DIR, `shot-${Date.now()}.png`);
  const session = await Session.open({ mode, chromePath, extensions, extensionRuntime, profile });
  try {
    if (url) await session.navigate(url);
    const buffer = await session.screenshot({ format: 'png' });
    await writeBytes(target, buffer);
    process.stdout.write(`✓ ${target} (${buffer.length} bytes)\n`);
  } finally {
    await session.close();
  }
}

async function writeBytes(file, buffer) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, buffer);
}

main().catch((error) => {
  process.stderr.write(`✗ ${error.message}\n`);
  if (env('DEBUG')) process.stderr.write(`${error.stack}\n`);
  process.exitCode = 1;
});
}
