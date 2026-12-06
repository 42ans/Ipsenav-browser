/**
 * Ipsenav 浏览器插件（DSH Host 插件，包名 dsh-plugin-ipsenav-browser）。
 *
 * Copyright (C) 2026 42ANS WORKSHOP
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * 九个面向模型的工具，全部通过 `node src/cli.js serve` 的 stdio NDJSON JSON-RPC 驱动：
 *   ipsenav_state / ipsenav_observe / ipsenav_screenshot / ipsenav_record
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
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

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
  '用 Ipsenav 操作真实浏览器前先加载：观察/点击/填表/读数据/截图录屏/扩展/登录态。'
  + '给出省 token 的默认流程（focus 正则只回命中、compact+ref 点击）和常见坑（文本点不中、隐藏 input、跨域 iframe/Canvas 用 point、eval 不能代替动作）。'

const MAX_TEXT = 60000
const CALL_TIMEOUT_MS = 60000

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

  function toolList() {
    return [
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
          + '`selector` is second choice; `text` / `role+name` are heuristic fallbacks (may hit a wrapper or many nodes). '
          + 'Last resort: {op:"click",point:[x,y]} in top-level viewport CSS pixels, for controls the DOM cannot see '
          + '(closed shadow DOM / canvas / cross-origin iframe); use ipsenav_screenshot to measure, not x/y fields. '
          + 'Each step is flat: {op:"navigate",url}, {op:"click",...}, {op:"fill",ref|selector,text}, {op:"key.text",text}, '
          + '{op:"waitFor",selector|text|url|expression|networkIdle}, {op:"upload",ref|selector,files}, '
          + '{op:"eval",expression,world,awaitPromise}, {op:"tab.list|open|switch|close"}, {op:"frame.list|select"}, '
          + '{op:"delay",ms}, {op:"dialog",accept}. '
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
    execute: async (args) => {
      try {
        return await execute(args ?? {})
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
        whenToUse: '第一次调用 ipsenav_* 工具前，或不确定观察/定位该用哪种方式时加载。',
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
