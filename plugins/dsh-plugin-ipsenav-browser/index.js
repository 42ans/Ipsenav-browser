/**
 * Ipsenav 浏览器插件（DSH Host 插件，包名 dsh-plugin-ipsenav-browser）。
 *
 * Copyright (C) 2026 42ANS WORKSHOP
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * 十三个面向模型的工具，全部通过 `node src/cli.js serve` 的 stdio NDJSON JSON-RPC 驱动：
 *   ipsenav_webfetch / ipsenav_search / ipsenav_script                ← 网页获取与复用脚本
 *   ipsenav_state / ipsenav_devtools / ipsenav_observe / ipsenav_screenshot / ipsenav_record
 *   ipsenav_act / ipsenav_extract / ipsenav_session / ipsenav_extension / ipsenav_login
 * 另有一个随包 skill（`ipsenav-browser`）：工具描述只留路由信息，使用手册按需加载。
 *
 * 设计约束（第一版）：
 * - 一个插件进程一个浏览器会话，首次调用时惰性 open，之后复用；
 * - 普通会话走 Ipsenav 默认的隔离桌面（不可见）；
 * - 登录窗口是一个**可见**的 Chrome 窗口：用户在里面正常登录，我们只读 cookie（D32）；
 * - 录屏在同一个浏览器里开一个离屏窗口做编码，不新增用户可见标签（D33）；
 * - act 不自动重试：重放可能重复提交。
 *
 * 说明：本包以「链接的工作区目录」安装，裸导入 `@deepseek-ai/dsh-tools` 解析不到，
 * 所以这里直接写原始的 ToolDefinition（`parameters` 用受支持的 JSON Schema 子集）；
 * 第三方依赖只有 schemastery（设置页字段的 schema）。
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import {
  SCRIPT_DIR_NAMES,
  SCRIPT_EXTENSIONS,
  ScriptError,
  normalizeScriptName,
  parseScriptDocument,
  renderScript,
  resolveParams,
  serializeScript,
  summarizeScript,
  validateScript,
} from './scripts.js'

export const name = 'ipsenav-browser'
export const inject = ['tools']

/**
 * 设置页保存的字段。空字符串表示「跟随自动检测或环境变量」，
 * 这样已有的 IPSENAV_DSH_* 配置不会被设置页悄悄覆盖。
 */
export const Config = z.object({
  repo: z.string().default('').volatile().description('ipsenav-browser-core 所在目录的绝对路径。留空时自动使用随插件安装的 core，找不到再读 IPSENAV_DSH_REPO。'),
  profile: z.string().default('work').volatile().description('默认浏览器 Profile 名称。登录态与扩展数据保存在这个 Profile 里。'),
  mediaDir: z.string().default('').volatile().description('截图与录屏的保存目录。留空时使用 IPSENAV_DSH_MEDIA_DIR 或系统临时目录下的 ipsenav-dsh。'),
  actTimeoutSeconds: z.natural().min(10).max(600).default(180).volatile().description('单次 ipsenav_act 的超时时间，单位秒，默认 180。'),
  openOnStart: z.boolean().default(false).volatile().description('插件加载后预先打开浏览器会话；默认关闭，首次调用工具时再打开。'),
})

const DEFAULT_PROFILE = 'work'
const CORE_PACKAGE = 'ipsenav-browser-core'

const requireFromPlugin = createRequire(import.meta.url)

/** 读取一个可能被 schemastery 包装成 volatile 引用的字段。 */
function fieldValue(field) {
  return field && typeof field.get === 'function' ? field.get() : field
}

/** 随插件安装的 core：npm 装的插件会把它作为依赖带下来。 */
function installedCore() {
  try {
    return path.dirname(requireFromPlugin.resolve(`${CORE_PACKAGE}/package.json`))
  } catch {
    return null
  }
}

/** 源码 checkout：插件在 <core>/plugins/dsh-plugin-ipsenav-browser/ 下，core 就是仓库根。 */
function checkoutCore() {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  try {
    const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
    return manifest?.name === CORE_PACKAGE ? root : null
  } catch {
    return null
  }
}

/**
 * 设置值 > 环境变量 > 随插件安装的 core > 同仓库的 core。
 * 都找不到时返回空串：调用工具时报 CORE_NOT_FOUND，而不是去猜一个路径。
 */
function resolveRepo(config) {
  const value = fieldValue(config.repo)
  const explicit = typeof value === 'string' ? value.trim() : ''
  if (explicit) return explicit
  if (process.env.IPSENAV_DSH_REPO) return process.env.IPSENAV_DSH_REPO
  return installedCore() ?? checkoutCore() ?? ''
}

/** core 找不到时的统一报错：告诉用户缺什么、怎么补。 */
function coreMissingError() {
  return Object.assign(
    new Error(
      `找不到 ${CORE_PACKAGE}：插件没有在本机解析到这个包，也没有配置核心目录。`
      + '重新安装插件（会带上 core 依赖），或在插件设置页填写「核心目录」、设置环境变量 IPSENAV_DSH_REPO。',
    ),
    { code: 'CORE_NOT_FOUND' },
  )
}

function resolveProfile(config) {
  const value = fieldValue(config.profile)
  return (typeof value === 'string' ? value.trim() : '') || process.env.IPSENAV_DSH_PROFILE || DEFAULT_PROFILE
}

function resolveMediaDir(config) {
  const value = fieldValue(config.mediaDir)
  return (typeof value === 'string' ? value.trim() : '') || process.env.IPSENAV_DSH_MEDIA_DIR || path.join(os.tmpdir(), 'ipsenav-dsh')
}

function resolveActTimeoutMs(config) {
  const value = Number(fieldValue(config.actTimeoutSeconds))
  return (Number.isFinite(value) ? value : 180) * 1000
}

function resolveOpenOnStart(config) {
  return fieldValue(config.openOnStart) === true
}

/** 随包携带的 LLM 使用手册；注册成 skill，按需加载，不占每次调用的上下文。 */
const SKILL_NAME = 'ipsenav-browser'
const SKILL_DIR = fileURLToPath(new URL('./skills/ipsenav-browser/', import.meta.url))
const SKILL_DESCRIPTION =
  '网页可能有人机检测、内容要 JS 渲染、需要登录或点击，或者内置 web_fetch / web_search 给了 403、空壳、验证码时，'
  + '先加载它再用 Ipsenav 的浏览器：ipsenav_webfetch 按 focus 取页面、ipsenav_search 多引擎搜索、'
  + 'ipsenav_script 跑 / 存工作区脚本、ipsenav_devtools 看控制台 / CSP / 网络失败；'
  + '另有 focus 只回命中、compact+ref 点击、assert 断言、移动端视口、错误恢复与脚本格式。'

const MAX_TEXT = 60000
const CALL_TIMEOUT_MS = 60000

/** 脚本名与工具名冲突会让模型分不清"工具还是脚本"，直接禁止。 */
const RESERVED_SCRIPT_NAMES = new Set([
  'ipsenav_webfetch', 'ipsenav_search', 'ipsenav_script', 'ipsenav_state', 'ipsenav_devtools',
  'ipsenav_observe', 'ipsenav_screenshot', 'ipsenav_record', 'ipsenav_act', 'ipsenav_extract',
  'ipsenav_session', 'ipsenav_extension', 'ipsenav_login', 'list', 'run', 'save', 'show', 'remove',
])

/** 不当作脚本的运行时文件：核心会往 `.ipsenav/` 里写这些。 */
const RESERVED_SCRIPT_FILES = new Set(['vault.json', 'ipsenav-login.json', 'state.json', 'lock.json', 'history.json'])

/** 递归找脚本时跳过的目录：核心运行态（profiles / extensions / tmp / downloads）。 */
const SCRIPT_SKIP_DIRS = new Set(['profiles', 'extensions', 'tmp', 'downloads', 'node_modules', '.git'])

const SCRIPT_SCAN_DEPTH = 2

/**
 * 搜索引擎。`ready` 是结果容器的选择器（等它出现，比 networkIdle 靠谱：
 * bing / chinaso 都有常驻轮询，永远不空闲）；`expression` 在页面隔离世界里
 * 读 DOM，返回 `[{title,url,snippet}]` 的 JSON。
 */
function bingExpression(limit) {
  return `(() => { const out = []; for (const li of document.querySelectorAll('#b_results > li.b_algo')) { `
    + `const a = li.querySelector('h2 a'); if (!a) continue; `
    + `const p = li.querySelector('.b_caption p, [class*="lineclamp"]'); `
    + `out.push({ title: (a.innerText || '').trim().slice(0, 200), url: a.href, snippet: ((p && p.innerText) || '').trim().slice(0, 300) }); `
    + `if (out.length >= ${limit}) break; } return JSON.stringify(out); })()`
}

function chinasoExpression(limit) {
  return `(() => { const out = []; for (const li of document.querySelectorAll('.search-list .list')) { `
    + `const a = li.querySelector('a.common-title'); if (!a) continue; const c = li.querySelector('.container'); `
    + `out.push({ title: (a.innerText || '').trim().slice(0, 200), url: a.href, `
    + `snippet: ((c && c.innerText) || '').replace(/\\s+/g, ' ').trim().slice(0, 300) }); `
    + `if (out.length >= ${limit}) break; } return JSON.stringify(out); })()`
}

function duckduckgoExpression(limit) {
  return `(() => { const out = []; for (const r of document.querySelectorAll('.result')) { `
    + `const a = r.querySelector('a.result__a'); if (!a) continue; const s = r.querySelector('.result__snippet'); `
    + `out.push({ title: (a.innerText || '').trim().slice(0, 200), url: a.href, snippet: ((s && s.innerText) || '').trim().slice(0, 300) }); `
    + `if (out.length >= ${limit}) break; } return JSON.stringify(out); })()`
}

function yandexExpression(limit) {
  return `(() => { const out = []; for (const r of document.querySelectorAll('li.serp-item, .serp-item')) { `
    + `const a = r.querySelector('.OrganicTitle a, a.OrganicTitle-Link, a.Link_theme_normal'); if (!a) continue; `
    + `const s = r.querySelector('.OrganicTextContentSpan, .TextContainer'); `
    + `out.push({ title: (a.innerText || '').trim().slice(0, 200), url: a.href, snippet: ((s && s.innerText) || '').trim().slice(0, 300) }); `
    + `if (out.length >= ${limit}) break; } return JSON.stringify(out); })()`
}

function googleExpression(limit) {
  return `(() => { const out = []; const seen = new Set(); for (const h of document.querySelectorAll('#rso h3, #search h3')) { `
    + `const a = h.closest('a'); if (!a || !a.href || seen.has(a.href)) continue; seen.add(a.href); `
    + `const box = h.closest('div.g, div.MjjYud, div[data-sokoban-container]') || a.parentElement; `
    + `const s = box && box.querySelector('.VwiC3b, .IsZvec, [data-sncf]'); `
    + `out.push({ title: (h.innerText || '').trim().slice(0, 200), url: a.href, snippet: ((s && s.innerText) || '').trim().slice(0, 300) }); `
    + `if (out.length >= ${limit}) break; } return JSON.stringify(out); })()`
}

const SEARCH_ENGINES = {
  bing: {
    label: 'Bing',
    url: (query, limit) => `https://www.bing.com/search?q=${query}&count=${Math.min(50, limit + 5)}`,
    ready: '#b_results > li.b_algo',
    expression: bingExpression,
  },
  chinaso: {
    label: '中国搜索',
    url: (query) => `https://www.chinaso.com/newssearch/all/allResults?q=${query}`,
    ready: '.search-list .list, .no-result',
    expression: chinasoExpression,
  },
  duckduckgo: {
    label: 'DuckDuckGo',
    url: (query) => `https://html.duckduckgo.com/html/?q=${query}`,
    ready: '.result, .no-results',
    expression: duckduckgoExpression,
  },
  yandex: {
    label: 'Yandex',
    url: (query) => `https://yandex.com/search/?text=${query}`,
    ready: 'li.serp-item, .serp-item, .CheckboxCaptcha',
    expression: yandexExpression,
  },
  google: {
    label: 'Google',
    url: (query, limit) => `https://www.google.com/search?q=${query}&num=${Math.min(30, limit + 2)}`,
    ready: '#rso, #search',
    expression: googleExpression,
  },
}

/**
 * `engine:"auto"` 的尝试顺序：按"从中国大陆网络出发的可达性"排。
 * 实测：bing 通（会跳 cn.bing.com）、chinaso 通；duckduckgo 连接被重置、
 * yandex 返回验证码、google 直接连不上（CDP 30s 超时），所以放后面。
 */
const AUTO_ENGINES = ['bing', 'chinaso', 'yandex', 'duckduckgo', 'google']

/** 一个引擎刚失败过就先跳过它，别让每次搜索都重吃一遍超时。 */
const ENGINE_COOLDOWN_MS = 10 * 60 * 1000

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/* ------------------------------------------------------------------ *
 * 工作区脚本：定位、扫描、写入
 * ------------------------------------------------------------------ */

/** 工作区 = 当前 DSH 会话的 cwd；拿不到时退回宿主进程目录。 */
function workspaceOf(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  if (typeof cwd === 'string' && cwd.trim()) return path.resolve(cwd)
  const fallback = process.cwd()
  return fallback && path.isAbsolute(fallback) ? fallback : null
}

function scriptDirIn(root) {
  for (const name of SCRIPT_DIR_NAMES) {
    const candidate = path.join(root, name)
    if (existsSync(candidate)) return candidate
  }
  return path.join(root, SCRIPT_DIR_NAMES[0])
}

/** 递归收集脚本文件；只往 `scripts/` 这种普通子目录里下一层，不进运行态目录。 */
function collectScriptFiles(dir, depth, out) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (depth <= 0 || SCRIPT_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
      collectScriptFiles(full, depth - 1, out)
      continue
    }
    if (!entry.isFile()) continue
    if (RESERVED_SCRIPT_FILES.has(entry.name.toLowerCase())) continue
    if (!SCRIPT_EXTENSIONS.some((ext) => entry.name.toLowerCase().endsWith(ext))) continue
    out.push(full)
  }
}

/**
 * 读一个工作区里所有脚本。返回 `{dir, scripts, errors}`：
 * 坏文件不影响好文件，错误单独报给模型（带上文件名和原因）。
 */
function loadWorkspaceScripts(root) {
  const dir = scriptDirIn(root)
  const scripts = []
  const errors = []
  const seen = new Map()
  if (!existsSync(dir)) return { dir, scripts, errors }

  const files = []
  collectScriptFiles(dir, SCRIPT_SCAN_DEPTH, files)
  for (const file of files) {
    const relative = path.relative(root, file).split(path.sep).join('/')
    let text
    try {
      if (statSync(file).size > 128 * 1024) {
        errors.push({ file: relative, code: 'SCRIPT_TOO_LARGE', message: '超过 128 KB' })
        continue
      }
      text = readFileSync(file, 'utf8')
    } catch (error) {
      errors.push({ file: relative, code: 'SCRIPT_UNREADABLE', message: String(error?.message ?? error) })
      continue
    }
    const parsed = parseScriptDocument(text, { file: relative, fallbackName: path.basename(file).replace(/\.(ipsenav|json)$/i, '') })
    for (const script of parsed.scripts) {
      if (RESERVED_SCRIPT_NAMES.has(script.name)) {
        errors.push({ file: relative, code: 'SCRIPT_NAME_RESERVED', message: `${script.name} 与工具名冲突，换一个` })
        continue
      }
      if (seen.has(script.name)) {
        errors.push({ file: relative, code: 'SCRIPT_DUPLICATE', message: `${script.name} 已在 ${seen.get(script.name)} 里定义` })
        continue
      }
      seen.set(script.name, relative)
      scripts.push({ ...script, file: relative })
    }
    errors.push(...parsed.errors)
  }
  return { dir, scripts, errors }
}

function findScriptFile(root, name) {
  const dir = scriptDirIn(root)
  if (!existsSync(dir)) return null
  const files = []
  collectScriptFiles(dir, SCRIPT_SCAN_DEPTH, files)
  for (const file of files) {
    try {
      const text = readFileSync(file, 'utf8')
      const parsed = parseScriptDocument(text, { file, fallbackName: path.basename(file).replace(/\.(ipsenav|json)$/i, '') })
      if (parsed.scripts.some((script) => script.name === name)) return { file, dir }
    } catch {
      // 坏文件跳过：删除时也不能因为别的文件坏了就失败
    }
  }
  return null
}

function safeRelative(root, target) {
  return path.relative(root, target).split(path.sep).join('/')
}

function mediaPath(dir, kind, extension) {
  // 到毫秒，避免同一秒里连续两次截图/录屏互相覆盖。
  const stamp = new Date().toISOString().slice(0, 23).replace('T', '-').replace(/:/g, '')
  return path.join(dir, `${kind}-${stamp}.${extension}`)
}

/* ------------------------------------------------------------------ *
 * NDJSON JSON-RPC 客户端
 * ------------------------------------------------------------------ */

function createRpc(repo) {
  let child = null
  let nextId = 1
  let stderrTail = ''
  const pending = new Map()

  function rejectAll(error) {
    for (const entry of pending.values()) entry.reject(error)
    pending.clear()
  }

  function onLine(line) {
    const text = line.trim()
    if (!text) return
    let message
    try {
      message = JSON.parse(text)
    } catch {
      return // 非协议输出（理论上没有）：忽略，不打断管道
    }
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) {
      const error = new Error(message.error.message || 'Ipsenav RPC 失败')
      const code = message.error.data?.code
      if (typeof code === 'string') error.code = code
      entry.reject(error)
      return
    }
    entry.resolve(message.result)
  }

  function start() {
    if (child) return child
    if (!repo) throw coreMissingError()
    const proc = spawn(process.execPath, [path.join(repo, 'src', 'cli.js'), 'serve'], {
      cwd: repo,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    })
    child = proc
    stderrTail = ''
    proc.stdout.setEncoding('utf8')
    createInterface({ input: proc.stdout, crlfDelay: Infinity }).on('line', onLine)
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000)
    })
    // 子进程退出后管道写会 EPIPE；不要让未处理的 error 事件带崩宿主。
    proc.stdin.on('error', () => {})
    proc.on('error', (error) => {
      child = null
      rejectAll(error)
    })
    proc.on('exit', (code, signal) => {
      child = null
      const detail = stderrTail.trim()
      const error = new Error(
        `ipsenav serve 已退出（code=${code ?? '-'}${signal ? `, signal=${signal}` : ''}）${detail ? `：${detail}` : ''}`,
      )
      error.code = 'CLI_EXITED'
      rejectAll(error)
    })
    return proc
  }

  function call(method, params = {}) {
    const proc = start()
    const id = nextId++
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      try {
        proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })
  }

  /** 先 shutdown 让浏览器正常收尾，再让子进程退出；超时就强杀。 */
  async function stop() {
    const proc = child
    if (!proc) return
    try {
      await call('shutdown')
    } catch {
      // 已经退出或不可用：继续收尾
    }
    if (child !== proc) return
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000)
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        proc.stdin.end()
      } catch {
        // ignore
      }
    })
    if (child === proc) {
      try {
        proc.kill()
      } catch {
        // ignore
      }
    }
  }

  return { call, stop }
}

/* ------------------------------------------------------------------ *
 * 运行时：会话状态 + 工具实现
 * ------------------------------------------------------------------ */

function createRuntime(options) {
  const rpc = createRpc(options.repo)
  let sessionId = null
  let profile = options.profile
  let disposed = false
  let opening = null
  /** 未提交的登录窗口：{ loginId, profile }。 */
  let login = null

  /**
   * 扩展支持：运行时安装要求会话在启动时带 `extensionRuntime`（启动参数
   * `--enable-unsafe-extension-debugging`）。默认不开，第一次装扩展时重开一次会话，
   * 之后这个会话一直支持扩展。装过的 spec 记下来，会话重开时自动重装
   * （运行时装的扩展不会跨浏览器进程存活）。
   */
  let sessionRuntime = false
  let sessionUntrusted = false
  /** 已安装扩展的来源，按安装顺序；重开时用来重装。 */
  const desiredExtensions = []
  /** 扩展 id -> 来源 spec（卸载时反查）。 */
  const extensionIds = new Map()

  async function openSession() {
    const params = { profile }
    if (sessionRuntime || desiredExtensions.length > 0) params.extensionRuntime = true
    if (sessionUntrusted) params.allowUntrustedExtensions = true
    const result = await rpc.call('session.open', params)
    sessionId = result.sessionId
    await reinstallExtensions()
    return result
  }

  /** 会话重开后把之前装过的扩展补回去；失败的跳过并记到 stderr（不阻塞会话）。 */
  async function reinstallExtensions() {
    if (desiredExtensions.length === 0) return
    extensionIds.clear()
    const alive = []
    for (const spec of [...desiredExtensions]) {
      try {
        const result = await rpc.call('extensions.install', { sessionId, spec })
        if (typeof result?.id === 'string') extensionIds.set(result.id, spec)
        alive.push(spec)
      } catch (error) {
        console.error(`[dsh-plugin-ipsenav-browser] 重装扩展失败（已跳过）: ${spec}：${error?.message ?? error}`)
      }
    }
    desiredExtensions.length = 0
    desiredExtensions.push(...alive)
  }

  /** 并发调用（同一批工具）只开一次会话。 */
  async function ensureSession() {
    if (sessionId) return sessionId
    if (!opening) opening = openSession().finally(() => { opening = null })
    const result = await opening
    return result.sessionId
  }

  /** 设置里启用「预打开」时，在后台先开会话；失败只记日志，等第一次工具调用再报。 */
  function warmup() {
    if (disposed) return Promise.resolve()
    return ensureSession().catch((error) => {
      console.error(`[dsh-plugin-ipsenav-browser] 预打开浏览器失败: ${error?.message ?? error}`)
    })
  }

  async function closeSession() {
    if (!sessionId) return { closed: false, sessionId: null, profile }
    const id = sessionId
    sessionId = null
    const result = await rpc.call('session.close', { sessionId: id })
    return { ...result, sessionId: null, profile }
  }

  /** 服务端不认识这个会话（比如 serve 重启过）：清掉本地缓存，下次调用自动重开。 */
  function forgetIfStale(error) {
    if (error?.code === 'CLI_EXITED' || /未知会话/.test(error?.message ?? '')) {
      sessionId = null
      login = null
      return true
    }
    return false
  }

  async function request(method, params = {}) {
    const id = await ensureSession()
    try {
      return await rpc.call(method, { ...params, sessionId: id })
    } catch (error) {
      forgetIfStale(error)
      throw error
    }
  }

  /** 只读工具：活动标签刚被关掉时（例如扩展弹窗失焦）自动重试一次。 */
  async function requestRead(method, params = {}) {
    try {
      return await request(method, params)
    } catch (error) {
      if (error?.code === 'TARGET_GONE' && /当前标签页已关闭/.test(error?.message ?? '')) {
        return request(method, params)
      }
      throw error
    }
  }

  async function status() {
    if (!sessionId) return { open: false, profile }
    try {
      const state = await rpc.call('state', { sessionId })
      const active = state.tabs?.find((tab) => tab.active) ?? state.tabs?.[0] ?? null
      return {
        open: true,
        sessionId,
        profile,
        alive: state.alive !== false,
        url: state.url ?? active?.url ?? null,
        title: active?.title ?? null,
        loading: state.loading === true,
        tabs: state.tabs?.length ?? 0,
      }
    } catch (error) {
      forgetIfStale(error)
      return { open: false, profile, error: toolError(error).message }
    }
  }

  async function state() {
    return requestRead('state')
  }

  /** 开发者工具面：控制台 / 浏览器日志 / 网络失败 / 清零计数。 */
  async function devtools(args = {}) {
    const params = { action: args.action ?? 'summary' }
    for (const key of ['source', 'level', 'limit']) {
      if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
    }
    return requestRead('devtools', params)
  }

  async function observe(args = {}) {
    const params = {}
    for (const key of ['level', 'focus', 'task', 'limit', 'offset', 'depth', 'region', 'maxChars', 'ocr', 'lang', 'fresh', 'base', 'saveTo']) {
      if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
    }
    return requestRead('observe', params)
  }

  async function act(args = {}) {
    const steps = args.steps
    if (!Array.isArray(steps) || steps.length === 0) {
      throw Object.assign(new Error('steps 必须是非空数组，每项是一个动作原语'), { code: 'INVALID_ARGUMENT' })
    }
    const params = { steps, stopOnError: args.stopOnError !== false }
    if (args.seed !== undefined) params.seed = args.seed
    return request('act', params)
  }

  async function extract(args = {}) {
    const params = {}
    for (const key of ['mode', 'scope', 'fields', 'rows', 'limit', 'maxChars']) {
      if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
    }
    return requestRead('extract', params)
  }

  async function screenshot(args = {}) {
    const format = args.format === 'jpeg' ? 'jpeg' : 'png'
    const params = {
      format,
      saveTo: args.path || mediaPath(options.mediaDir, 'shot', format === 'jpeg' ? 'jpg' : 'png'),
    }
    for (const key of ['quality', 'fullPage', 'selector', 'clip', 'scale']) {
      if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
    }
    return requestRead('screenshot', params)
  }

  async function record(args = {}) {
    const action = args.action ?? 'status'
    if (action === 'start') {
      const params = {}
      for (const key of ['fps', 'quality', 'bitrate', 'maxMs']) {
        if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
      }
      const result = await request('record.start', params)
      return {
        ...result,
        hint: '录屏已开始：接下来做页面动作，结束时调用 ipsenav_record {action:"stop"} 落盘（到 maxMs 也会自动停）。',
      }
    }
    if (action === 'stop') {
      return request('record.stop', { path: args.path || mediaPath(options.mediaDir, 'recording', 'webm') })
    }
    if (action === 'status') return requestRead('record.status')
    throw Object.assign(new Error(`未知 action: ${action}（start / stop / status）`), { code: 'INVALID_ARGUMENT' })
  }

  async function sessionAction(args = {}) {
    const action = args.action ?? 'status'
    if (action === 'open') {
      if (sessionId && (!args.profile || args.profile === profile)) return status()
      if (sessionId) await closeSession()
      if (args.profile) profile = args.profile
      await ensureSession()
      return status()
    }
    if (action === 'close') return closeSession()
    if (action === 'status') return status()
    throw Object.assign(new Error(`未知 action: ${action}（open / close / status）`), { code: 'INVALID_ARGUMENT' })
  }

  /** 重开会话以启用扩展支持（cookie/profile 保留，页面需要重新导航）。 */
  async function reopenForExtensions({ runtime = true, untrusted = sessionUntrusted } = {}) {
    if (sessionId) await closeSession()
    sessionRuntime = runtime
    sessionUntrusted = untrusted
    await ensureSession()
  }

  function rememberExtension(spec, id) {
    if (!desiredExtensions.includes(spec)) desiredExtensions.push(spec)
    if (typeof id === 'string' && id) extensionIds.set(id, spec)
  }

  function forgetExtension(id) {
    const spec = extensionIds.get(id)
    extensionIds.delete(id)
    if (!spec) return
    const index = desiredExtensions.indexOf(spec)
    if (index >= 0) desiredExtensions.splice(index, 1)
  }

  /**
   * 浏览器扩展：list / install / remove / popup。
   * 安装时若会话还没开扩展支持，重开一次会话；之后安装不再重开。
   * popup 打开扩展真正的工具栏弹窗（浏览器 UI），先开一个 popup 页标签作为调用上下文。
   */
  async function extensionAction(args = {}) {
    const action = args.action
    if (action === 'list') {
      const result = await request('extensions.list')
      const items = result.extensions ?? []
      return {
        extensions: items,
        ...(items.length === 0
          ? { hint: '当前没有加载任何扩展。用 ipsenav_extension {action:"install", spec:"<目录|.zip|.crx|32 位 Web Store ID>"} 装一个。' }
          : items.some((item) => item.pages?.popup || item.pages?.options)
            ? { hint: '扩展页面可以用 ipsenav_act {op:"tab.open", url:"chrome-extension://<id>/<page>"} 打开成标签页；'
              + '工具栏弹窗用 ipsenav_extension {action:"popup", id:"<id>"} 打开。' }
            : {}),
      }
    }

    if (action === 'popup') {
      if (!sessionId) {
        throw Object.assign(new Error('没有打开的浏览器会话：先 install 或 list 扩展'), { code: 'NO_SESSION' })
      }
      const wanted = typeof args.id === 'string' ? args.id.trim() : ''
      const listed = await request('extensions.list')
      const items = listed.extensions ?? []
      const target = wanted
        ? items.find((item) => item.id === wanted)
        : items.length === 1
          ? items[0]
          : null
      if (!target) {
        throw Object.assign(
          new Error(wanted
            ? `没有找到扩展 ${wanted}（用 ipsenav_extension {action:"list"} 看已加载的扩展）`
            : `会话里有 ${items.length} 个扩展：用 id 指定要打开哪个`),
          { code: 'INVALID_ARGUMENT' },
        )
      }
      const popup = target.pages?.popup
      if (!popup) {
        throw Object.assign(
          new Error(`扩展 ${target.name ?? target.id} 没有声明 action.default_popup：没有工具栏弹窗可开（可以用 tab.open 打开它的 options 页）`),
          { code: 'UNSUPPORTED' },
        )
      }
      const url = `chrome-extension://${target.id}/${popup}`
      const before = await request('act', { steps: [{ op: 'tab.list' }] })
      const beforeTabs = before.steps?.[0]?.tabs ?? []
      const known = new Set(beforeTabs.map((item) => item.targetId))
      // 已经有同 URL 的标签就复用，避免每次 popup 都多开一个标签。
      const existing = beforeTabs.find((item) => item.url === url) ?? null
      let helperId = existing?.targetId ?? null
      if (helperId) {
        await request('act', { steps: [{ op: 'tab.switch', targetId: helperId }] })
      } else {
        const helper = await request('act', { steps: [{ op: 'tab.open', url }] })
        helperId = helper.steps?.[0]?.tab?.targetId ?? null
      }
      const opened = await request('act', {
        steps: [{
          op: 'eval',
          expression: "chrome.action.openPopup().then(() => 'opened', (error) => 'error: ' + error.message)",
          awaitPromise: true,
        }],
      })
      const value = opened.steps?.[0]?.value
      if (typeof value === 'string' && value.startsWith('error: ')) {
        throw Object.assign(
          new Error(`chrome.action.openPopup() 失败：${value.slice(7)}（可以先用 tab.open 打开 ${url} 当标签页操作）`),
          { code: 'UNSUPPORTED' },
        )
      }
      let tab = null
      const deadline = Date.now() + 1500
      while (!tab && Date.now() < deadline) {
        const listedTabs = await request('act', { steps: [{ op: 'tab.list' }] })
        const tabs = listedTabs.steps?.[0]?.tabs ?? []
        tab = tabs.find((item) => item.targetId !== helperId && !known.has(item.targetId)) ?? null
        if (!tab) await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (!tab) {
        throw Object.assign(
          new Error('chrome.action.openPopup() 返回 opened，但没有找到弹窗目标（可能被立即关闭）；可以先用 tab.open 打开 popup 页当标签页操作'),
          { code: 'POPUP_MISSING' },
        )
      }
      await request('act', { steps: [{ op: 'tab.switch', targetId: tab.targetId }] })
      return {
        id: target.id,
        name: target.name,
        popup: url,
        targetId: tab.targetId,
        hint: '工具栏弹窗已打开并切换过去；接下来用 observe / act 操作弹窗里的界面。'
          + '弹窗失去焦点会自动关闭（切回别的标签就没了），需要时再调用 popup。',
      }
    }

    if (action === 'install') {
      const spec = typeof args.spec === 'string' ? args.spec.trim() : ''
      if (!spec) {
        throw Object.assign(
          new Error('install 需要 spec：解压目录 / .zip / .crx / 32 位 Chrome Web Store ID'),
          { code: 'INVALID_ARGUMENT' },
        )
      }
      const untrusted = args.allowUntrusted === true
      let reopened = false
      if (!sessionId) {
        sessionRuntime = true
        if (untrusted) sessionUntrusted = true
        await ensureSession()
      } else if (!sessionRuntime || (untrusted && !sessionUntrusted)) {
        await reopenForExtensions({ runtime: true, untrusted: untrusted || sessionUntrusted })
        reopened = true
      }
      const result = await request('extensions.install', { spec })
      rememberExtension(spec, result?.id)
      return {
        ...result,
        ...(reopened ? { sessionReopened: true } : {}),
        hint: reopened
          ? '扩展已安装。为了启用扩展支持，浏览器会话重开了一次：cookie/profile 保留，之前打开的页面需要重新导航。'
          : '扩展已安装。已打开的页面需要重新加载（ipsenav_act 里 navigate 或 reload）才会执行 content script。',
      }
    }

    if (action === 'remove') {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      if (!id) throw Object.assign(new Error('remove 需要 id（用 ipsenav_extension {action:"list"} 拿）'), { code: 'INVALID_ARGUMENT' })
      if (!sessionId) {
        throw Object.assign(new Error('没有打开的浏览器会话：先 list 或 install'), { code: 'NO_SESSION' })
      }
      if (!sessionRuntime) {
        throw Object.assign(
          new Error('当前会话没有扩展支持；先 install 一个扩展（会自动重开会话），再 remove'),
          { code: 'UNSUPPORTED' },
        )
      }
      const result = await request('extensions.remove', { id })
      forgetExtension(id)
      return { ...result, hint: '已卸载。页面需要重新加载才会移除 content script 的效果。' }
    }

    throw Object.assign(new Error(`未知 action: ${action}（list / install / remove / popup）`), { code: 'INVALID_ARGUMENT' })
  }

  async function loginAction(args = {}) {
    const action = args.action
    if (action === 'begin') {
      if (login) {
        throw Object.assign(new Error('已经有一个未结束的登录窗口：先 commit 或 cancel'), { code: 'LOGIN_OPEN' })
      }
      const target = args.profile || profile
      const params = { profile: target, mode: 'visible' }
      if (args.url) params.url = args.url

      const result = await rpc.call('login.begin', params)
      login = { loginId: result.loginId, profile: result.profile ?? target }
      return {
        ...result,
        surface: 'window',
        hint: '登录窗口已经打开（无痕、关闭即删）。请用户在那个窗口里完成登录并回复；'
          + '然后调用 ipsenav_login {action:"commit"} 复制登录态并关窗。',
      }
    }

    const loginId = args.loginId || login?.loginId
    if (action === 'commit') {
      if (!loginId) {
        throw Object.assign(new Error('没有待提交的登录窗口：先 action:"begin"'), { code: 'LOGIN_MISSING' })
      }
      // 目标 profile 若正被本插件的会话占着，导入会 PROFILE_BUSY：先关掉它。
      if (login && sessionId && profile === login.profile) await closeSession()
      try {
        const result = await rpc.call('login.commit', { loginId, replace: args.replace === true })
        login = null
        return result
      } catch (error) {
        if (error?.code === 'SESSION_LOST' || /未知登录会话/.test(error?.message ?? '')) login = null
        throw error
      }
    }
    if (action === 'cancel') {
      login = null
      if (!loginId) return { cancelled: false }
      return rpc.call('login.cancel', { loginId })
    }
    throw Object.assign(new Error(`未知 action: ${action}（begin / commit / cancel）`), { code: 'INVALID_ARGUMENT' })
  }

  /* ------------------------------------------------------------------ *
   * ipsenav_webfetch：一次调用打开网页 + 按 focus 只回命中
   * ------------------------------------------------------------------ */

  async function webfetch(args = {}) {
    const url = typeof args.url === 'string' ? args.url.trim() : ''
    if (!/^https?:\/\//i.test(url)) {
      throw invalid('webfetch 需要 http(s) URL')
    }
    const focus = args.focus
    if (focus === undefined || focus === null || (typeof focus === 'string' && !focus.trim())) {
      throw invalid('webfetch 需要 focus：说清要从页面里取什么（正则源码，或 {role|text|all|any|not} 对象）')
    }
    const timeout = clampInt(args.timeout ?? 20000, 3000, 60000, 20000)
    const opened = await request('act', { steps: [{ op: 'navigate', url, timeout }] })
    if (!opened.ok) {
      const message = opened.steps?.find((step) => step.ok === false)?.error?.message ?? `打开 ${url} 失败`
      throw new Error(message)
    }
    const params = { focus }
    for (const key of ['level', 'limit', 'depth', 'maxChars']) {
      if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
    }
    const observed = await requestRead('observe', params)
    const page = observed.page ?? {}
    return {
      url: page.url ?? url,
      title: page.title ?? null,
      focus,
      total: page.total ?? 0,
      shown: page.shown ?? 0,
      nodes: page.nodes ?? [],
      ...(observed.next ? { next: observed.next } : {}),
      ...(observed.truncated ? { truncated: observed.truncated } : {}),
      ...(page.omitted ? { omitted: page.omitted } : {}),
      snapshotId: observed.snapshotId ?? null,
    }
  }

  /* ------------------------------------------------------------------ *
   * ipsenav_search：多引擎搜索 + 可达性回退
   * ------------------------------------------------------------------ */

  /** 引擎健康度：最近失败过的先跳过；记住上次成功的引擎，下次直接用它。 */
  const engineHealth = new Map()
  let preferredEngine = null

  function engineCooling(id, now = Date.now()) {
    const failedAt = engineHealth.get(id)
    return typeof failedAt === 'number' && now - failedAt < ENGINE_COOLDOWN_MS
  }

  function autoEngineOrder() {
    const now = Date.now()
    const healthy = AUTO_ENGINES.filter((id) => !engineCooling(id, now))
    const pool = healthy.length > 0 ? healthy : AUTO_ENGINES
    if (preferredEngine && pool.includes(preferredEngine) && preferredEngine !== 'google') {
      return [preferredEngine, ...pool.filter((id) => id !== preferredEngine)]
    }
    return pool
  }

  async function runSearch(id, query, limit) {
    const engine = SEARCH_ENGINES[id]
    const url = engine.url(encodeURIComponent(query), limit)
    // google 在这台机器上连不上时 CDP 要耗 30s：给它一个更短的导航预算。
    const navTimeout = id === 'google' ? 6000 : 12000
    let navigated
    try {
      navigated = await request('act', { steps: [{ op: 'navigate', url, timeout: navTimeout }] })
    } catch (error) {
      throw Object.assign(new Error(`打不开：${error?.message ?? error}`), { code: 'SEARCH_BLOCKED' })
    }
    if (!navigated.ok) {
      const message = navigated.steps?.find((step) => step.ok === false)?.error?.message ?? '导航失败'
      throw Object.assign(new Error(`打不开：${message}`), { code: 'SEARCH_BLOCKED' })
    }
    // 结果容器出现就继续；等不到也读一次（有的引擎首屏就渲染完了）。
    await request('act', {
      steps: [{ op: 'waitFor', selector: engine.ready, timeout: 6000 }],
      stopOnError: false,
    }).catch(() => {})
    let evaluated
    try {
      evaluated = await request('act', {
        steps: [{ op: 'eval', expression: engine.expression(limit), world: 'isolated' }],
      })
    } catch (error) {
      throw Object.assign(new Error(`读不到结果：${error?.message ?? error}`), { code: 'SEARCH_EMPTY' })
    }
    const raw = evaluated.steps?.find((step) => step.op === 'eval')?.value
    let results = []
    try {
      results = JSON.parse(raw)
    } catch {
      results = []
    }
    if (!Array.isArray(results)) results = []
    const seen = new Set()
    results = results
      .filter((item) => item && typeof item.url === 'string' && item.url && /^https?:/i.test(item.url))
      .filter((item) => {
        if (seen.has(item.url)) return false
        seen.add(item.url)
        return true
      })
      .slice(0, limit)
      .map((item) => ({
        title: String(item.title ?? '').trim(),
        url: item.url,
        snippet: String(item.snippet ?? '').trim(),
      }))
    if (results.length === 0) {
      throw Object.assign(new Error('没有解析到结果'), { code: 'SEARCH_EMPTY' })
    }
    return { url: evaluated.steps?.[0]?.checkpoint?.url ?? url, results }
  }

  async function search(args = {}) {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) throw invalid('search 需要 query')
    const limit = clampInt(args.limit ?? 10, 1, 20, 10)
    const requested = typeof args.engine === 'string' && args.engine.trim()
      ? args.engine.trim().toLowerCase()
      : 'auto'
    if (requested !== 'auto' && !SEARCH_ENGINES[requested]) {
      throw invalid(`engine 只能是 auto / ${Object.keys(SEARCH_ENGINES).join(' / ')}`)
    }
    const order = requested === 'auto' ? autoEngineOrder() : [requested]
    const attempts = []
    for (const id of order) {
      const startedAt = Date.now()
      try {
        const hit = await runSearch(id, query, limit)
        engineHealth.delete(id)
        preferredEngine = id
        attempts.push({ engine: id, ok: true, results: hit.results.length, ms: Date.now() - startedAt })
        return { query, engine: id, url: hit.url, results: hit.results, attempts }
      } catch (error) {
        const message = error?.message ?? String(error)
        attempts.push({ engine: id, ok: false, error: message, ms: Date.now() - startedAt })
        if (error?.code === 'SEARCH_BLOCKED' || error?.code === 'SEARCH_EMPTY') engineHealth.set(id, Date.now())
      }
    }
    const detail = attempts.map((attempt) => `${attempt.engine}：${attempt.error ?? '空结果'}`).join('；')
    throw Object.assign(
      new Error(`所有引擎都没给出结果（${detail}）。可指定 engine，或用 ipsenav_webfetch 直接打开结果页。`),
      { code: 'SEARCH_UNAVAILABLE' },
    )
  }

  /* ------------------------------------------------------------------ *
   * ipsenav_script：工作区 `.ipsenav/` 里的可复用脚本
   * ------------------------------------------------------------------ */

  async function scriptAction(args = {}, exec) {
    const action = typeof args.action === 'string' && args.action.trim() ? args.action.trim() : 'list'
    const root = workspaceOf(exec)
    if (!root) {
      throw Object.assign(
        new Error('拿不到当前会话的工作区目录；脚本只能在工作区里用（DSH 会话会带 cwd）'),
        { code: 'WORKSPACE_UNKNOWN' },
      )
    }

    if (action === 'list') {
      const { dir, scripts, errors } = loadWorkspaceScripts(root)
      const exists = existsSync(dir)
      return {
        dir: safeRelative(root, dir) || dir,
        exists,
        scripts: scripts.map(summarizeScript),
        errors,
        hint: scripts.length === 0
          ? '还没有脚本。用 ipsenav_script {action:"save", name:"my-flow", definition:{description, params, steps, extract}} 存一个；'
            + 'steps 是 ipsenav_act 的动作原语，字符串里可以用 {{param}} / {{param:enc}}。格式见 skill ipsenav-browser。'
          : `工作区里有 ${scripts.length} 个脚本；ipsenav_script {action:"run", name:"…", params:{…}} 直接跑。`,
      }
    }

    if (action === 'show') {
      const { scripts } = loadWorkspaceScripts(root)
      const name = normalizeScriptName(args.name)
      const script = scripts.find((item) => item.name === name)
      if (!script) throw scriptNotFound(name, scripts)
      return script
    }

    if (action === 'run') {
      const { scripts } = loadWorkspaceScripts(root)
      const name = normalizeScriptName(args.name)
      const script = scripts.find((item) => item.name === name)
      if (!script) throw scriptNotFound(name, scripts)
      const params = resolveParams(script, args.params ?? {})
      const { steps, extract } = renderScript(script, params)
      const result = await request('act', {
        steps,
        stopOnError: args.stopOnError !== false,
      })
      const output = extract && result.ok ? await requestRead('extract', extract) : null
      return {
        name: script.name,
        file: script.file,
        ok: result.ok,
        executed: result.executed ?? 0,
        steps: compactSteps(result.steps ?? []),
        ...(result.error ? { error: result.error } : {}),
        ...(output ? { output } : {}),
        durationMs: result.durationMs ?? null,
      }
    }

    if (action === 'save') {
      const name = normalizeScriptName(args.name)
      if (RESERVED_SCRIPT_NAMES.has(name)) {
        throw Object.assign(new Error(`脚本名 ${name} 与工具名冲突，换一个`), { code: 'SCRIPT_NAME_RESERVED' })
      }
      const definition = args.definition
      if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
        throw invalid('save 需要 definition 对象：{description, params, steps, extract?}')
      }
      const script = validateScript({ ...definition, name }, name)
      const dir = scriptDirIn(root)
      const file = path.join(dir, `${name}.ipsenav`)
      const existing = findScriptFile(root, name)
      if (existing && args.overwrite !== true) {
        throw Object.assign(
          new Error(`脚本 ${name} 已存在（${safeRelative(root, existing.file)}）；覆盖要传 overwrite:true`),
          { code: 'SCRIPT_EXISTS' },
        )
      }
      if (existing && path.resolve(existing.file) !== path.resolve(file)) {
        throw Object.assign(
          new Error(`同名脚本在 ${safeRelative(root, existing.file)} 里，而这次会写到 ${safeRelative(root, file)}；先 remove 再保存`),
          { code: 'SCRIPT_SHADOWED' },
        )
      }
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, serializeScript(script), 'utf8')
      return { saved: true, name, file: safeRelative(root, file), steps: script.steps.length }
    }

    if (action === 'remove') {
      const name = normalizeScriptName(args.name)
      const found = findScriptFile(root, name)
      if (!found) throw scriptNotFound(name, [])
      const dir = scriptDirIn(root)
      const relative = path.relative(dir, found.file)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw Object.assign(new Error('拒绝删除工作区脚本目录之外的文件'), { code: 'SCRIPT_WRITE_DENIED' })
      }
      unlinkSync(found.file)
      return { removed: true, name, file: safeRelative(root, found.file) }
    }

    throw invalid(`未知 action: ${action}（list / run / save / show / remove）`)
  }

  /** 列表里的脚本摘要；steps 只留失败的细节和少量字段，别把整页结果再抄一遍。 */
  function compactSteps(steps) {
    return steps.map((step) => {
      const out = { index: step.index, op: step.op, ok: step.ok }
      for (const [key, value] of Object.entries(step)) {
        if (['index', 'op', 'ok', 'startedAt', 'endedAt', 'checkpoint', 'timing'].includes(key)) continue
        if (typeof value === 'string' && value.length > 500) out[key] = `${value.slice(0, 500)}…`
        else out[key] = value
      }
      return out
    })
  }

  function toolList() {
    return [
      tool({
        name: 'ipsenav_webfetch',
        description:
          'Open an http(s) URL in the real browser and return only the nodes matching `focus` — the browser equivalent of web_fetch. '
          + '`focus` is required: say what you want from the page (regex source, or {role|text|all|any|not}); you get matches, not a whole-page dump. '
          + 'Use it instead of web_fetch when the page may be JS-rendered, human-verified, rate-limited or login-walled, '
          + 'or when web_fetch already returned 403, an empty shell, a cookie wall or obviously incomplete text. '
          + 'The browser session is reused, so later calls are cheap. Whole-page text: ipsenav_extract {mode:"text"}; '
          + 'clicking/filling: ipsenav_act. Playbook: skill "ipsenav-browser".',
        parameters: {
          type: 'object',
          required: ['url', 'focus'],
          properties: {
            url: { type: 'string', description: 'Absolute http(s) URL to open.' },
            focus: {
              description: 'What to return: regex source string, or an object {regex|text|role|region|visible|interactive|all|any|not}.',
            },
            level: {
              type: 'string',
              enum: ['outline', 'compact', 'focus', 'cursor', 'semantic', 'ocr'],
              description: 'Usually inferred from focus; override only when you know better.',
            },
            limit: { type: 'integer', description: 'Maximum matched nodes (default 20).' },
            depth: { type: 'integer', enum: [0, 1, 2], description: 'Include 0-2 levels of ancestor/descendant context around each hit.' },
            maxChars: { type: 'integer', description: 'Output budget in characters (min 500).' },
            timeout: { type: 'integer', description: 'Navigation timeout in ms (3000-60000, default 20000).' },
          },
        },
        execute: webfetch,
        timeoutMs: 90000,
      }),

      tool({
        name: 'ipsenav_search',
        description:
          'Search the web through a real browser and return title / url / snippet. '
          + 'Engines: bing (default; reachable from mainland China), chinaso (中国搜索, Chinese news), duckduckgo, yandex, google. '
          + '`engine:"auto"` tries them in reachability order, skips engines that just failed, and remembers the one that worked; '
          + 'duckduckgo / yandex / google are often blocked or captcha-walled — pass an explicit engine only when the user asks for it. '
          + 'Use it when web_search is blocked, empty, or you need what a browser sees. '
          + 'Then open a result with ipsenav_webfetch. Playbook: skill "ipsenav-browser".',
        parameters: {
          type: 'object',
          required: ['query'],
          properties: {
            query: { type: 'string', description: 'Search query; Chinese is fine.' },
            engine: {
              type: 'string',
              enum: ['auto', 'bing', 'chinaso', 'duckduckgo', 'yandex', 'google'],
              description: 'Which engine to use; default auto (reachability order, with fallback).',
            },
            limit: { type: 'integer', description: 'Maximum results (1-20, default 10).' },
          },
        },
        execute: search,
        timeoutMs: 120000,
      }),

      tool({
        name: 'ipsenav_script',
        description:
          'Saved browser scripts in this workspace\'s `.ipsenav/` directory (files `*.ipsenav` / `*.json`). '
          + '`list` shows them, `run` executes one with params, `save` writes a new one, `show` / `remove` inspect or delete. '
          + 'A script is JSON `{description, params, steps, extract?}`: `steps` are ipsenav_act primitives, and any string may use '
          + '`{{param}}` or `{{param:enc}}` (URL-encoded). Use a script when the same multi-step flow repeats — one call instead of many, '
          + 'and the next session can read it too. Format and examples: skill "ipsenav-browser".',
        parameters: {
          type: 'object',
          required: ['action'],
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'run', 'save', 'show', 'remove'],
              description: 'list scripts / run one / save a new one / show its full definition / remove it.',
            },
            name: { type: 'string', description: 'Script name (letters, digits, dot, underscore, hyphen).' },
            params: {
              type: 'object',
              additionalProperties: true,
              description: 'run: values for the script params ({q: "…"}).',
            },
            definition: {
              type: 'object',
              additionalProperties: true,
              description: 'save: {description, params, steps, extract?} — validated before writing.',
            },
            overwrite: { type: 'boolean', description: 'save: replace an existing script with the same name.' },
            stopOnError: { type: 'boolean', description: 'run: stop at the first failing step (default true).' },
          },
        },
        execute: scriptAction,
        timeoutMs: options.actTimeoutMs,
      }),

      tool({
        name: 'ipsenav_state',
        description:
          'Read the Ipsenav browser session state: current URL, tabs, loading, dialogs and downloads. '
          + 'Opens the browser session on first use and reuses it afterwards. '
          + 'Cheap connection check — it does not describe page content (use ipsenav_observe or ipsenav_extract).',
        parameters: { type: 'object', properties: {} },
        execute: state,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_devtools',
        description:
          'The DevTools side of the page for a model: console entries, uncaught page errors, browser-level log entries '
          + '(CSP violations, blocked requests, deprecations — these never appear in page console.*), and failed / pending requests. '
          + '`counts` is monotonic until `clear`, which is how you assert "0 console errors / 0 CSP violations since this point". '
          + 'Use it when a click seemed to do nothing, before writing assertions, or to check the page is not broken under the hood. '
          + 'Reading content is ipsenav_extract / ipsenav_observe; this is diagnostics only.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['summary', 'console', 'logs', 'network', 'clear'],
              description: 'summary (default: counts + a few of each) / console / logs / network / clear (reset counts and buffers).',
            },
            source: {
              type: 'string',
              description: 'logs: filter by CDP LogEntry source, e.g. security / network / javascript / deprecation.',
            },
            level: { type: 'string', description: 'logs: filter by level (verbose / info / warning / error).' },
            limit: { type: 'integer', description: 'Max entries per list (1-200, default 20).' },
          },
        },
        execute: devtools,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_observe',
        description:
          'Observe the current page; returns node refs for ipsenav_act. '
          + 'To find something specific, pass `focus` (a regex string, or {regex|text|role|ref|region|visible|interactive|all|any|not}) '
          + 'and only matches come back; `level` is inferred. '
          + 'To act, use level:"compact" (interactive only, short labels) and pass the ref. '
          + 'If compact reports interactive:0 but the page visibly has controls, they may be in a closed shadow root, '
          + 'a cross-origin iframe or a canvas: screenshot and use ipsenav_act point:[x,y]. '
          + '`outline` (default) is a page map (sections + ≤20 nodes); `cursor` pages; `semantic` is the full viewport (≤200 nodes/20KB); '
          + '`brief` asks a model; `ocr` / `thumb` / `region` are visual. '
          + 'Refs belong to the latest snapshot; any act invalidates them. Use `limit` / `maxChars` to cap output. '
          + 'Read text/tables with ipsenav_extract. Full playbook: skill "ipsenav-browser".',
        parameters: {
          type: 'object',
          properties: {
            level: {
              type: 'string',
              enum: ['outline', 'compact', 'focus', 'cursor', 'semantic', 'brief', 'ocr', 'thumb', 'region'],
              description: 'Detail level; inferred from focus/task/base when omitted, else outline.',
            },
            focus: {
              description: 'Regex source string, or an object {regex|text|role|ref|region|visible|interactive|all|any|not}. '
                + 'Passing focus selects level:"focus" automatically; only matching nodes are returned.',
            },
            task: { type: 'string', description: 'brief level only: the question to answer from the page.' },
            limit: { type: 'integer', description: 'Maximum nodes to return (focus/cursor, default 20).' },
            offset: { type: 'integer', description: 'Pagination offset for focus/cursor.' },
            depth: { type: 'integer', enum: [0, 1, 2], description: 'focus level: include 0-2 levels of ancestor/descendant context.' },
            region: { description: 'region level: [x, y, w, h] in viewport CSS pixels.' },
            maxChars: { type: 'integer', description: 'Output budget in characters (min 500): trims nodes and marks the result truncated.' },
            ocr: { type: 'boolean', description: 'Attach a short OCR summary to outline/focus/cursor.' },
            lang: { type: 'string', description: 'OCR language tag, e.g. zh-Hans.' },
            fresh: { type: 'boolean', description: 'Rebuild the index instead of reusing the cached one.' },
            base: { type: 'string', description: 'Previous snapshotId: return only what changed since it.' },
            saveTo: {
              type: 'string',
              description: 'Absolute path: write a thumb/region screenshot there and return its path instead of base64.',
            },
          },
        },
        execute: observe,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_screenshot',
        description:
          'Capture the current page or one element to an image file; returns the path, format and pixel size. '
          + 'Use it to measure viewport CSS coordinates for act {op:"click",point:[x,y]} when a control is not in the DOM '
          + '(closed shadow DOM / canvas / cross-origin widget); viewport shots are 1:1 CSS pixels. '
          + 'Use only when appearance matters; for a quick visual check observe level:"thumb" is cheaper. '
          + 'Without options it captures the viewport; `fullPage` captures the whole document (very long pages are clamped); '
          + '`selector` captures one element (scrolled into view); `clip` captures an exact document-coordinate box. '
          + 'The image is written to disk rather than returned inline — link or read the file afterwards.',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Absolute output path; default <temp>/ipsenav-dsh/shot-<timestamp>.png (or .jpg for jpeg).',
            },
            format: { type: 'string', enum: ['png', 'jpeg'], description: 'Image format; default png.' },
            quality: { type: 'integer', description: 'JPEG quality 0-100; jpeg only.' },
            fullPage: { type: 'boolean', description: 'Capture the whole document instead of the viewport.' },
            selector: { type: 'string', description: 'CSS selector of one element to capture.' },
            clip: {
              type: 'array',
              items: { type: 'number' },
              description: '[x, y, width, height] in document CSS pixels.',
            },
            scale: { type: 'number', description: 'Pixel scale for selector / clip / fullPage; default 1.' },
          },
        },
        execute: screenshot,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_record',
        description:
          'Record the page as a .webm video. `start` begins a recording (default 10 fps; auto-stops at maxMs); '
          + 'run page actions while it records; `stop` finishes the file and returns path, duration, pixel size and frame count; '
          + '`status` reports the running recording. Encoding happens in a separate offscreen window of the same browser, '
          + 'so no extra tab appears and the recorded page keeps focus.',
        parameters: {
          type: 'object',
          required: ['action'],
          properties: {
            action: {
              type: 'string',
              enum: ['start', 'stop', 'status'],
              description: 'begin a recording, finish it, or read its state.',
            },
            path: {
              type: 'string',
              description: 'stop: absolute output path; default <temp>/ipsenav-dsh/recording-<timestamp>.webm.',
            },
            fps: { type: 'integer', description: 'start: frames per second 1-30; default 10.' },
            quality: { type: 'integer', description: 'start: JPEG quality of captured frames 1-100; default 60.' },
            bitrate: { type: 'integer', description: 'start: bitrate in bit/s 200000-20000000; default 2500000.' },
            maxMs: { type: 'integer', description: 'start: auto-stop after this many ms; default 120000, max 600000.' },
          },
        },
        execute: record,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_act',
        description:
          'Run action steps in one call. Target a control by `ref` from the latest observe: {op:"click",ref:"e12"}. '
          + '`selector` is second choice; `text` / `role+name` are heuristic fallbacks — when several targets match, '
          + 'the result lists `candidates` (text / path / box) and you can click one by its `path` selector. '
          + 'Last resort: {op:"click",point:[x,y]} in top-level viewport CSS pixels, for controls the DOM cannot see '
          + '(closed shadow DOM / canvas / cross-origin iframe); use ipsenav_screenshot to measure, not x/y fields. '
          + 'Each step is flat: {op:"navigate",url}, {op:"click",...}, {op:"fill",ref|selector,text}, {op:"key.text",text}, '
          + '{op:"waitFor",selector|text|url|expression|networkIdle}, {op:"upload",ref|selector,files}, '
          + '{op:"eval",expression,world,awaitPromise}, {op:"tab.list|open|switch|close"}, {op:"frame.list|select"}, '
          + '{op:"delay",ms}, {op:"dialog",accept}, {op:"viewport.set",device|width|height|dpr|mobile|touch|userAgent}, '
          + '{op:"assert",text|absent|selector|count|url|title|consoleErrors|cspViolations|...,timeout}, '
          + '{op:"devtools",action:"clear"|"summary"}. '
          + 'assert fails the step (ASSERTION_FAILED, with expected/actual) — use it to make "this page is right" checkable, '
          + 'and devtools clear before the part you want to call clean. '
          + '`fill` / `key.text` type text as-is (the string is already decoded): a real newline presses Enter '
          + '(submits single-line inputs, newline in textarea), and backslashes are written literally — do not escape again. '
          + '"Enter" as letters stays letters; use key.down/key.up for actual keys. '
          + 'fill / upload send real input events; do not set values through eval. eval is for read-only data no tool exposes '
          + '(localStorage, page globals). Batch independent steps (one round trip); a failing step stops the rest; '
          + 'executed steps are never undone. If a click result carries hint / covered / matches, observe({level:"compact"}) '
          + 'and retry by ref. Extension pages open as tabs with tab.open "chrome-extension://<id>/<page>"; '
          + 'the toolbar popup uses ipsenav_extension {action:"popup"}. Full playbook: skill "ipsenav-browser".',
        parameters: {
          type: 'object',
          required: ['steps'],
          properties: {
            steps: {
              type: 'array',
              description: 'Ordered action primitives, executed on one timeline.',
              items: { description: 'One action primitive, e.g. {op:"click",ref:"e12"}.' },
            },
            stopOnError: { type: 'boolean', description: 'Stop at the first failing step; default true.' },
            seed: { type: 'integer', description: 'Determinism seed for human-like curves.' },
          },
        },
        execute: act,
        timeoutMs: options.actTimeoutMs,
      }),

      tool({
        name: 'ipsenav_extract',
        description:
          'Extract deterministic data from the current page: form fields (`fields`), a table (`table`), '
          + 'links (`links`) or body text (`text`). Runs in an isolated world and does not call a model; '
          + 'prefer this over observe for reading content or field values — compact JSON, no refs, no big dump. '
          + 'Use ipsenav_observe with level `brief` only when you need interpretation.',
        parameters: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: ['fields', 'table', 'links', 'text'],
              description: 'Extraction shape; default fields.',
            },
            scope: { type: 'string', description: 'CSS selector to extract within; default body.' },
            fields: {
              type: 'array',
              description: 'mode fields: [{name, selector|label, attr?, prop?}].',
              items: { description: 'One field spec.' },
            },
            rows: {
              type: 'object',
              additionalProperties: true,
              description: 'mode table: {selector, fields:[{name, selector?, attr?}]}.',
            },
            limit: { type: 'integer', description: 'Maximum items/rows (default 200).' },
            maxChars: { type: 'integer', description: 'Output budget in characters (default 6000).' },
          },
        },
        execute: extract,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_session',
        description:
          'Inspect, open or close the Ipsenav browser session. All other tools open it lazily, so this is only needed '
          + 'to check status, switch profile, or clean up. The profile persists cookies, localStorage and IndexedDB across sessions.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['status', 'open', 'close'],
              description: 'What to do; default status.',
            },
            profile: {
              type: 'string',
              description: 'Persistent profile name for `open` (default from IPSENAV_DSH_PROFILE, else work).',
            },
          },
        },
        execute: sessionAction,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_extension',
        description:
          'Install, list, remove or open Chrome extensions in the Ipsenav browser (works on the virtual browser; '
          + 'the user\'s own Chrome is never touched). `install` takes an absolute unpacked directory, '
          + 'a .zip / .crx file, or a 32-character Chrome Web Store ID (http(s) URLs only with allowUntrusted). '
          + 'The first install may restart the browser session with extension support: cookies and the profile survive, '
          + 'but previously open pages must be navigated again; open pages also need a reload before content scripts run. '
          + '`list` / `install` report `pages` (popup, options, sidePanel): open one as a tab with '
          + 'ipsenav_act {op:"tab.open", url:"chrome-extension://<id>/<page>"}. '
          + '`popup` opens the extension\'s real toolbar popup and switches to it, so observe/act can click inside it '
          + '(the popup closes when it loses focus). `remove` takes the `id` from `list`. '
          + 'Extensions are arbitrary code: only install sources the user trusts.',
        parameters: {
          type: 'object',
          required: ['action'],
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'install', 'remove', 'popup'],
              description: 'List/install/remove an extension, or open its toolbar popup.',
            },
            spec: {
              type: 'string',
              description: 'install: absolute directory, .zip/.crx path, or 32-character Chrome Web Store ID.',
            },
            id: {
              type: 'string',
              description: 'remove/popup: extension id shown by action "list"; optional for popup when only one is loaded.',
            },
            allowUntrusted: {
              type: 'boolean',
              description: 'install: allow an http(s) URL source (only when the user explicitly trusts it).',
            },
          },
        },
        execute: extensionAction,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_login',
        description:
          'Copy the user\'s real login state into the persistent profile without handling passwords. '
          + 'Only call this after the user explicitly asks to log in to a site. '
          + '`begin` opens a visible incognito Chrome window (a throwaway profile deleted on close; it never touches the user\'s own browser). '
          + 'It returns loginId and surface "window". '
          + 'Ask the user to log in in that window and to reply when done, then call `commit`, which copies cookies only and closes it. '
          + '`commit` with no cookies fails and keeps the login open for retry; `cancel` closes it without saving.',
        parameters: {
          type: 'object',
          required: ['action'],
          properties: {
            action: {
              type: 'string',
              enum: ['begin', 'commit', 'cancel'],
              description: 'begin opens the window; commit imports cookies and closes it; cancel discards.',
            },
            url: { type: 'string', description: 'begin: optional start page for the login window.' },
            profile: { type: 'string', description: 'begin: target profile (default the current session profile).' },
            loginId: { type: 'string', description: 'commit/cancel: the id returned by begin; optional when only one is open.' },
            replace: { type: 'boolean', description: 'commit: clear existing profile cookies before importing.' },
          },
        },
        execute: loginAction,
        timeoutMs: CALL_TIMEOUT_MS,
      }),
    ]
  }

  return {
    tools: toolList,
    warmup,
    dispose: async () => {
      disposed = true
      await rpc.stop()
    },
  }
}

/* ------------------------------------------------------------------ *
 * 工具定义、结果与错误
 * ------------------------------------------------------------------ */

/** 组一个原始 ToolDefinition：注册表只校验 output.schema 与 timeoutMs。 */
function tool({ name, description, parameters, execute, timeoutMs }) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: { description: 'Tool result; JSON text for structured data.' },
      render: (_args, value) => [{ type: 'text', text: asText(value) }],
    },
    execute: async (args, exec) => {
      try {
        return await execute(args ?? {}, exec)
      } catch (error) {
        throw toolError(error)
      }
    },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }
}

function asText(value) {
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}\n…（已截断）` : value
  let text
  try {
    text = JSON.stringify(value)
  } catch {
    text = String(value)
  }
  if (typeof text !== 'string') return String(value)
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n…（已截断 ${text.length - MAX_TEXT} 字符）` : text
}

/** RPC 错误带上稳定 code，模型据此决定下一步；不吞掉原始消息。 */
function toolError(error) {
  const message = error?.message ?? String(error)
  const code = typeof error?.code === 'string' ? error.code : null
  if (!code || message.startsWith(`[${code}]`)) return new Error(message)
  return new Error(`[${code}] ${message}`)
}

/** 参数错误：带上 code，模型能分清"该改参数"还是"该重试"。 */
function invalid(message) {
  return Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' })
}

/** 脚本不存在时把可用的名字带上，省一次 list 往返。 */
function scriptNotFound(name, scripts) {
  const available = (scripts ?? []).map((script) => script.name).slice(0, 24)
  return Object.assign(
    new Error(`没有脚本 ${name}${available.length ? `；可用：${available.join(', ')}` : ''}`),
    { code: 'SCRIPT_NOT_FOUND' },
  )
}

/* ------------------------------------------------------------------ *
 * 插件入口
 * ------------------------------------------------------------------ */

/** 把使用手册注册成 skill：工具描述只留路由信息，细节按需加载。 */
function registerSkill(ctx) {
  ctx.inject(['skills'], (skillsCtx) => {
    const file = path.join(SKILL_DIR, 'SKILL.md')
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      console.error(`[dsh-plugin-ipsenav-browser] 读取 skill 失败（跳过）: ${file}：${error?.message ?? error}`)
      return
    }
    // frontmatter 只给文件预览/未来文件系统发现用；模型正文不重复它。
    const content = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    try {
      skillsCtx.skills.register({
        name: SKILL_NAME,
        description: SKILL_DESCRIPTION,
        whenToUse: '网页可能有人机检测、需要登录/点击，或内置 web_fetch / web_search 拿不到内容时；'
          + '以及要把页面状态写成断言、要看控制台 / CSP / 网络失败、要跑移动端视口时；'
          + '或第一次调用 ipsenav_* 工具前，或不确定观察/定位该用哪种方式时加载。',
        content,
        path: file,
        source: 'runtime',
        invocation: { modelInvocable: true, userInvocable: true },
        resourceBase: { kind: 'directory', path: SKILL_DIR },
      })
    } catch (error) {
      console.error(`[dsh-plugin-ipsenav-browser] 注册 skill 失败（跳过）: ${error?.message ?? error}`)
    }
  })
}

export function apply(ctx, config) {
  config = config ?? {}
  const options = () => ({
    repo: resolveRepo(config),
    profile: resolveProfile(config),
    mediaDir: resolveMediaDir(config),
    actTimeoutMs: resolveActTimeoutMs(config),
    openOnStart: resolveOpenOnStart(config),
  })
  const initial = options()
  if (!initial.repo) {
    console.error(`[dsh-plugin-ipsenav-browser] ${coreMissingError().message}`)
  } else if (!existsSync(path.join(initial.repo, 'src', 'cli.js'))) {
    console.error(
      `[dsh-plugin-ipsenav-browser] ${initial.repo} 下没有 src/cli.js：它不像一个 ${CORE_PACKAGE} 目录。`
      + '请在插件设置页检查核心目录，本机未安装时先装 core。',
    )
  }
  registerSkill(ctx)

  let runtime = null
  let disposers = []
  let closed = false
  /** 串行化多次 volatile 保存，避免旧会话还没关完就开新会话撞 PROFILE_BUSY。 */
  let rebuilding = Promise.resolve()

  const register = (created) => {
    runtime = created
    disposers = created.tools().map((definition) => ctx.tools.register(definition))
    if (resolveOpenOnStart(config)) void created.warmup()
  }

  const rebuild = () => {
    rebuilding = rebuilding.then(async () => {
      const previous = runtime
      const oldDisposers = disposers
      runtime = null
      disposers = []
      for (const dispose of oldDisposers) dispose()
      // 先让旧 runtime 发 shutdown、关掉浏览器会话，再按新配置建新的。
      await previous?.dispose()
      if (closed) return
      register(createRuntime(options()))
    }).catch((error) => {
      console.error(`[dsh-plugin-ipsenav-browser] 应用新设置失败: ${error?.message ?? error}`)
    })
    return rebuilding
  }

  ctx.effect(() => {
    register(createRuntime(options()))
    // 所有设置字段都是 volatile：保存只更新运行中的引用，不重挂插件。
    // 仓库 / Profile / 媒体目录 / 超时变化时重建运行时，旧浏览器会话随即关闭。
    const off = ctx.on('loader/volatile-update', () => { void rebuild() })
    return () => {
      closed = true
      off()
      void rebuilding.then(async () => {
        const current = runtime
        const currentDisposers = disposers
        runtime = null
        disposers = []
        for (const dispose of currentDisposers) dispose()
        await current?.dispose()
      })
    }
  })
}
