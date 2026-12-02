/**
 * Ipsenav 浏览器插件（DSH Host 插件）。
 *
 * 八个面向模型的工具，全部通过 `node src/cli.js serve` 的 stdio NDJSON JSON-RPC 驱动：
 *   ipsenav_state / ipsenav_observe / ipsenav_screenshot / ipsenav_record
 *   ipsenav_act / ipsenav_extract / ipsenav_session / ipsenav_login
 *
 * 设计约束（第一版）：
 * - 一个插件进程一个浏览器会话，首次调用时惰性 open，之后复用；
 * - 普通会话走 Ipsenav 默认的隔离桌面（不可见）；
 * - 登录窗口是一个**可见**的 Chrome 窗口：用户在里面正常登录，我们只读 cookie（D32）；
 * - 录屏在同一个浏览器里开一个离屏窗口做编码，不新增用户可见标签（D33）；
 * - act 不自动重试：重放可能重复提交。
 *
 * 说明：本包以「链接的工作区目录」安装，裸导入 `@deepseek-ai/dsh-tools` 解析不到，
 * 所以这里直接写原始的 ToolDefinition（`parameters` 用受支持的 JSON Schema 子集），
 * 不依赖任何第三方包。
 */

import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

export const name = 'ipsenav-browser'
export const inject = ['tools']

/** Ipsenav 仓库根目录；插件默认就装在本机这个 checkout 里。 */
const REPO = process.env.IPSENAV_DSH_REPO || '<repo>'
const CLI = path.join(REPO, 'src', 'cli.js')
/** 持久 profile：登录态要跨会话，一次性 profile 没意义。 */
const DEFAULT_PROFILE = process.env.IPSENAV_DSH_PROFILE || 'work'

const MAX_TEXT = 60000
const ACT_TIMEOUT_MS = 180000
const CALL_TIMEOUT_MS = 60000

/** 截图/录屏的默认落盘目录：系统临时目录下的 ipsenav-dsh，可用 IPSENAV_DSH_MEDIA_DIR 覆盖。 */
function mediaDir() {
  return process.env.IPSENAV_DSH_MEDIA_DIR || path.join(os.tmpdir(), 'ipsenav-dsh')
}

function mediaPath(kind, extension) {
  // 到毫秒，避免同一秒里连续两次截图/录屏互相覆盖。
  const stamp = new Date().toISOString().slice(0, 23).replace('T', '-').replace(/:/g, '')
  return path.join(mediaDir(), `${kind}-${stamp}.${extension}`)
}

/* ------------------------------------------------------------------ *
 * NDJSON JSON-RPC 客户端
 * ------------------------------------------------------------------ */

function createRpc() {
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
    const proc = spawn(process.execPath, [CLI, 'serve'], {
      cwd: REPO,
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

function createRuntime() {
  const rpc = createRpc()
  let sessionId = null
  let profile = DEFAULT_PROFILE
  let opening = null
  /** 未提交的登录窗口：{ loginId, profile }。 */
  let login = null

  async function openSession() {
    const result = await rpc.call('session.open', { profile })
    sessionId = result.sessionId
    return result
  }

  /** 并发调用（同一批工具）只开一次会话。 */
  async function ensureSession() {
    if (sessionId) return sessionId
    if (!opening) opening = openSession().finally(() => { opening = null })
    const result = await opening
    return result.sessionId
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
    return request('state')
  }

  async function observe(args = {}) {
    const params = {}
    for (const key of ['level', 'focus', 'task', 'limit', 'offset', 'depth', 'region', 'maxChars', 'ocr', 'lang', 'fresh', 'base', 'saveTo']) {
      if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
    }
    return request('observe', params)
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
    return request('extract', params)
  }

  async function screenshot(args = {}) {
    const format = args.format === 'jpeg' ? 'jpeg' : 'png'
    const params = {
      format,
      saveTo: args.path || mediaPath('shot', format === 'jpeg' ? 'jpg' : 'png'),
    }
    for (const key of ['quality', 'fullPage', 'selector', 'clip', 'scale']) {
      if (args[key] !== undefined && args[key] !== null) params[key] = args[key]
    }
    return request('screenshot', params)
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
      return request('record.stop', { path: args.path || mediaPath('recording', 'webm') })
    }
    if (action === 'status') return request('record.status')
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
          + 'Opens the browser session on first use and reuses it afterwards.',
        parameters: { type: 'object', properties: {} },
        execute: state,
        timeoutMs: CALL_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_observe',
        description:
          'Observe the current page and return a semantic snapshot whose node refs can be passed to ipsenav_act. '
          + '`outline` (default) is a compact map; `compact` lists only interactive elements; '
          + '`focus` queries the whole page by text/role/ref; `cursor` pages through it; `semantic` returns the full viewport; '
          + '`brief` adds a model-written summary; `ocr` reads pixels; `thumb` / `region` return screenshots.',
        parameters: {
          type: 'object',
          properties: {
            level: {
              type: 'string',
              enum: ['outline', 'compact', 'focus', 'cursor', 'semantic', 'brief', 'ocr', 'thumb', 'region'],
              description: 'Detail level; default outline.',
            },
            focus: { description: 'focus level only: regex source string, or {text|role|ref|region|visible|interactive} spec.' },
            task: { type: 'string', description: 'brief level only: the question to answer from the page.' },
            limit: { type: 'integer', description: 'Maximum nodes to return (focus/cursor, default 20).' },
            offset: { type: 'integer', description: 'Pagination offset for focus/cursor.' },
            depth: { type: 'integer', enum: [0, 1, 2], description: 'focus level: include 0-2 levels of ancestor/descendant context.' },
            region: { description: 'region level: [x, y, w, h] in viewport CSS pixels.' },
            maxChars: { type: 'integer', description: 'Output budget in characters.' },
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
          'Capture the current page as a screenshot file; returns the path, format and pixel size. '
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
          'Run a sequence of Ipsenav action steps in one call. Each step is a flat object: '
          + '{op:"navigate",url:"https://example.com"}, {op:"click",ref:"e12"} or {op:"click",selector:"#submit"} '
          + 'or {op:"click",role:"button",name:"提交"} or {op:"click",text:"提交"}, '
          + '{op:"fill",selector:"#email",text:"a@b.c"}, {op:"key.text",text:"hello"}, '
          + '{op:"waitFor",selector:"#result"} (or text/url/expression/networkIdle), {op:"delay",ms:200}. '
          + 'Target fields belong on the step itself, not in a nested target object. '
          + 'Returns one result per step; a failing step reports its index, error code and a page checkpoint. '
          + 'Executed steps are never undone, and a lost session is never replayed.',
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
        timeoutMs: ACT_TIMEOUT_MS,
      }),

      tool({
        name: 'ipsenav_extract',
        description:
          'Extract deterministic data from the current page: form fields (`fields`), a table (`table`), '
          + 'links (`links`) or body text (`text`). Runs in an isolated world and does not call a model; '
          + 'use ipsenav_observe with level `brief` for interpretation instead.',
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
          'Inspect, open or close the Ipsenav browser session. The session is shared by all Ipsenav tools '
          + 'in this plugin and `open` reuses the running one unless another profile is requested. '
          + 'The profile persists cookies, localStorage and IndexedDB across sessions.',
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
    dispose: async () => {
      rpc.stop()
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

export function apply(ctx) {
  const runtime = createRuntime()
  ctx.effect(() => {
    const disposers = runtime.tools().map((definition) => ctx.tools.register(definition))
    return () => {
      for (const dispose of disposers) dispose()
      void runtime.dispose()
    }
  })
}
