/**
 * 工作区脚本（`.ipsenav/*.ipsenav|*.json`）的解析、校验与模板渲染。
 * Copyright (C) 2026 42ANS WORKSHOP
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * 零依赖：只做纯函数，不碰进程、网络与浏览器。副作用（读写文件、执行 RPC）
 * 留在 index.js，这里可以被单测直接 import。
 */

/** 脚本目录：Windows 大小写不敏感，两个拼写都认；新建时用小写。 */
export const SCRIPT_DIR_NAMES = ['.ipsenav', '.Ipsenav']
export const SCRIPT_EXTENSIONS = ['.ipsenav', '.json']

/** 一个脚本最多这么多步：再多就该拆成两个脚本。 */
const MAX_STEPS = 80
const MAX_PARAMS = 24
const MAX_DESCRIPTION = 400
const MAX_JSON_BYTES = 128 * 1024
const MAX_EXTRACT_CHARS = 200000

/** act 支持的动作原语；拼错 op 在保存时就被拦下，而不是执行到一半才失败。 */
export const SCRIPT_OPS = new Set([
  'navigate', 'reload', 'back', 'forward', 'viewport.set', 'waitFor', 'delay', 'eval',
  'dialog', 'upload', 'click', 'fill', 'key.text', 'key.down', 'key.up', 'hover', 'drag',
  'scrollTo', 'mouse.move', 'mouse.down', 'mouse.up', 'mouse.wheel', 'locate', 'moveTo',
  'clickAndWait', 'runUntil', 'waitForStable', 'download', 'script.add', 'script.remove',
  'script.list', 'tab.list', 'tab.open', 'tab.switch', 'tab.close', 'frame.list', 'frame.select',
  'assert', 'devtools',
])

/** assert 至少要有一个判定条件，否则保存时就应该拒绝。 */
export const ASSERT_CONDITIONS = [
  'text', 'absent', 'selector', 'count', 'url', 'urlRegex', 'title', 'expression',
  'consoleErrors', 'pageErrors', 'cspViolations', 'networkFailures',
]

/** extract 支持的抽取形状。 */
export const EXTRACT_MODES = new Set(['fields', 'table', 'links', 'text'])

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/
const PARAM_PATTERN = /^[a-z][A-Za-z0-9_]{0,31}$/
const TEMPLATE_PATTERN = /\{\{\s*([A-Za-z0-9_-]+)(?::(enc|plus))?\s*\}\}/g

/** 解析/校验失败：带稳定 code，让模型知道是改名、改格式还是补参数。 */
export class ScriptError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'ScriptError'
    this.code = code
  }
}

export function normalizeScriptName(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ScriptError('脚本名不能为空：给一个名字，或让文件名去掉扩展名就是名字', 'SCRIPT_NAME_INVALID')
  }
  const name = raw.trim()
  if (!NAME_PATTERN.test(name)) {
    throw new ScriptError(
      `脚本名只能用字母、数字、点、下划线、连字符，1–48 个字符且不能以点开头：${name}`,
      'SCRIPT_NAME_INVALID',
    )
  }
  return name
}

/** 文件名 → 脚本名：去掉扩展名。 */
export function scriptNameFromFile(file) {
  const base = String(file).split(/[\\/]/).pop() ?? ''
  return base.replace(/\.(ipsenav|json)$/i, '')
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clip(value, max) {
  const text = String(value ?? '').trim()
  return text.length > max ? text.slice(0, max) : text
}

/**
 * 解析一个脚本文件。支持三种形态：
 * - 单脚本：`{ "description": "...", "params": {...}, "steps": [...] }`
 * - 集合：`{ "scripts": { "名字": { ...单脚本... } } }`
 * - 裸映射：`{ "名字": { ...单脚本... }, "另一个": { ... } }`
 *
 * @returns {{ scripts: object[], errors: {file: string, message: string, code: string}[] }}
 */
export function parseScriptDocument(text, { file = '', fallbackName = '' } = {}) {
  const scripts = []
  const errors = []

  if (typeof text !== 'string' || text.length > MAX_JSON_BYTES) {
    errors.push({ file, code: 'SCRIPT_TOO_LARGE', message: `脚本文件超过 ${Math.round(MAX_JSON_BYTES / 1024)} KB 或不是文本` })
    return { scripts, errors }
  }

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    errors.push({ file, code: 'SCRIPT_INVALID', message: `不是合法 JSON：${error?.message ?? error}` })
    return { scripts, errors }
  }
  if (!isPlainObject(parsed)) {
    errors.push({ file, code: 'SCRIPT_INVALID', message: '顶层必须是对象' })
    return { scripts, errors }
  }

  const entries = []
  if (isPlainObject(parsed.scripts)) {
    for (const [name, definition] of Object.entries(parsed.scripts)) entries.push([name, definition])
  } else if (!('steps' in parsed)) {
    // 裸映射：顶层每个键都是一个脚本；跳过 version / description / params 这类元字段。
    for (const [name, definition] of Object.entries(parsed)) {
      if (isPlainObject(definition) && Array.isArray(definition.steps)) entries.push([name, definition])
    }
    if (entries.length === 0) {
      errors.push({ file, code: 'SCRIPT_INVALID', message: '没有找到脚本：需要 steps 数组，或 scripts / 名字→脚本 的映射' })
      return { scripts, errors }
    }
  } else {
    entries.push([parsed.name ?? fallbackName ?? scriptNameFromFile(file), parsed])
  }

  for (const [rawName, definition] of entries) {
    try {
      scripts.push(validateScript(definition, rawName, { file }))
    } catch (error) {
      const code = error?.code ?? 'SCRIPT_INVALID'
      errors.push({ file, code, message: `${rawName}: ${error?.message ?? error}` })
    }
  }
  return { scripts, errors }
}

/**
 * 校验并归一化一个脚本定义。
 * @param {unknown} definition
 * @param {string} rawName 名字：集合的键 / 文件名
 * @param {{file?: string}} context
 */
export function validateScript(definition, rawName, { file = '' } = {}) {
  if (!isPlainObject(definition)) {
    throw new ScriptError('脚本定义必须是对象', 'SCRIPT_INVALID')
  }
  const name = normalizeScriptName(String(definition.name ?? rawName ?? ''))

  const description = clip(definition.description, MAX_DESCRIPTION)
  if (!description) {
    throw new ScriptError('脚本需要 description：一句话说明它做什么、什么时候用', 'SCRIPT_INVALID')
  }

  const params = normalizeParams(definition.params)

  if (!Array.isArray(definition.steps) || definition.steps.length === 0) {
    throw new ScriptError('脚本需要非空的 steps 数组', 'SCRIPT_INVALID')
  }
  if (definition.steps.length > MAX_STEPS) {
    throw new ScriptError(`steps 最多 ${MAX_STEPS} 步`, 'SCRIPT_INVALID')
  }
  const steps = definition.steps.map((step, index) => {
    if (!isPlainObject(step)) throw new ScriptError(`steps[${index}] 必须是对象`, 'SCRIPT_INVALID')
    if (typeof step.op !== 'string' || !SCRIPT_OPS.has(step.op)) {
      throw new ScriptError(
        `steps[${index}].op 不认识：${String(step.op)}（可用：${[...SCRIPT_OPS].slice(0, 12).join(' / ')} …）`,
        'SCRIPT_INVALID',
      )
    }
    if (step.op === 'assert' && !ASSERT_CONDITIONS.some((key) => step[key] !== undefined)) {
      throw new ScriptError(
        `steps[${index}] 是 assert，但没有判定条件（可用：${ASSERT_CONDITIONS.join(' / ')}）`,
        'SCRIPT_INVALID',
      )
    }
    return JSON.parse(JSON.stringify(step))
  })

  let extract = null
  if (definition.extract !== undefined && definition.extract !== null) {
    if (!isPlainObject(definition.extract)) throw new ScriptError('extract 必须是对象', 'SCRIPT_INVALID')
    const mode = definition.extract.mode ?? 'text'
    if (!EXTRACT_MODES.has(mode)) {
      throw new ScriptError(`extract.mode 只能是 ${[...EXTRACT_MODES].join(' / ')}`, 'SCRIPT_INVALID')
    }
    extract = JSON.parse(JSON.stringify({ ...definition.extract, mode }))
    if (extract.maxChars !== undefined) {
      const maxChars = Number(extract.maxChars)
      if (!Number.isFinite(maxChars) || maxChars < 200 || maxChars > MAX_EXTRACT_CHARS) {
        throw new ScriptError(`extract.maxChars 要在 200–${MAX_EXTRACT_CHARS} 之间`, 'SCRIPT_INVALID')
      }
      extract.maxChars = Math.trunc(maxChars)
    }
    if (extract.limit !== undefined) {
      const limit = Number(extract.limit)
      if (!Number.isFinite(limit) || limit < 1) throw new ScriptError('extract.limit 必须是正整数', 'SCRIPT_INVALID')
      extract.limit = Math.trunc(limit)
    }
  }

  // 模板只能引用声明过的参数：拼错参数名在保存时就报错，而不是跑一半才发现 URL 里是空的。
  const referenced = new Set()
  collectTemplateNames({ steps, extract }, (paramName) => referenced.add(paramName))
  for (const paramName of referenced) {
    if (!params[paramName]) {
      throw new ScriptError(`模板引用了未声明的参数 {{${paramName}}}：先在 params 里声明它`, 'SCRIPT_INVALID')
    }
  }

  return { name, description, params, steps, extract, file, source: 'workspace' }
}

function normalizeParams(raw) {
  if (raw === undefined || raw === null) return {}
  if (!isPlainObject(raw)) throw new ScriptError('params 必须是对象', 'SCRIPT_INVALID')
  const entries = Object.entries(raw)
  if (entries.length > MAX_PARAMS) throw new ScriptError(`params 最多 ${MAX_PARAMS} 个`, 'SCRIPT_INVALID')
  const params = {}
  for (const [key, spec] of entries) {
    if (!PARAM_PATTERN.test(key)) {
      throw new ScriptError(`参数名 ${key} 不合法：小写字母开头，只含字母、数字、下划线`, 'SCRIPT_INVALID')
    }
    if (isPlainObject(spec)) {
      const type = spec.type === undefined ? undefined : String(spec.type)
      if (type !== undefined && !['string', 'number', 'boolean'].includes(type)) {
        throw new ScriptError(`参数 ${key} 的 type 只能是 string / number / boolean`, 'SCRIPT_INVALID')
      }
      params[key] = {
        type,
        required: spec.required === true,
        default: spec.default,
        description: clip(spec.description, 200),
      }
    } else {
      // 简写：`"q": "默认值"` 等价于 default
      params[key] = { type: undefined, required: false, default: spec, description: '' }
    }
  }
  return params
}

function collectTemplateNames(value, visit) {
  if (typeof value === 'string') {
    for (const match of value.matchAll(TEMPLATE_PATTERN)) visit(match[1])
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTemplateNames(item, visit)
    return
  }
  if (isPlainObject(value)) {
    for (const item of Object.values(value)) collectTemplateNames(item, visit)
  }
}

function coerce(name, spec, value) {
  if (spec.type === 'number') {
    const number = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(number)) throw new ScriptError(`参数 ${name} 需要数字：${String(value)}`, 'SCRIPT_PARAM_INVALID')
    return number
  }
  if (spec.type === 'boolean') {
    if (typeof value === 'boolean') return value
    if (value === 'true' || value === 'false') return value === 'true'
    throw new ScriptError(`参数 ${name} 需要 true / false：${String(value)}`, 'SCRIPT_PARAM_INVALID')
  }
  if (spec.type === 'string' && typeof value !== 'string') return String(value)
  return value
}

/** 把调用方给的参数对齐到脚本声明：缺必填报错，缺省用 default，类型按声明收窄。 */
export function resolveParams(script, provided = {}) {
  if (provided !== undefined && provided !== null && !isPlainObject(provided)) {
    throw new ScriptError('params 必须是对象', 'SCRIPT_PARAM_INVALID')
  }
  const given = provided ?? {}
  const values = {}
  for (const [key, spec] of Object.entries(script.params)) {
    if (given[key] !== undefined && given[key] !== null) {
      values[key] = coerce(key, spec, given[key])
    } else if (spec.default !== undefined) {
      values[key] = coerce(key, spec, spec.default)
    } else if (spec.required) {
      throw new ScriptError(`脚本 ${script.name} 缺少必填参数 ${key}${spec.description ? `（${spec.description}）` : ''}`, 'SCRIPT_PARAM_MISSING')
    } else {
      values[key] = ''
    }
  }
  for (const key of Object.keys(given)) {
    if (!script.params[key]) throw new ScriptError(`脚本 ${script.name} 没有参数 ${key}`, 'SCRIPT_PARAM_INVALID')
  }
  return values
}

/**
 * 把 `{{name}}` / `{{name:enc}}` / `{{name:plus}}` 换成参数值；递归处理字符串、数组、对象。
 * `plus` 与 URLSearchParams 一样把空格写成 `+`：Bing 查询参数用这种形式更稳。
 */
export function renderTemplate(value, params) {
  if (typeof value === 'string') {
    return value.replace(TEMPLATE_PATTERN, (match, name, filter) => {
      if (!(name in params)) {
        throw new ScriptError(`模板引用了未知参数 ${match}`, 'SCRIPT_TEMPLATE_UNKNOWN')
      }
      const text = params[name] === undefined || params[name] === null ? '' : String(params[name])
      if (filter === 'enc') return encodeURIComponent(text)
      if (filter === 'plus') return encodeURIComponent(text).replace(/%20/g, '+')
      return text
    })
  }
  if (Array.isArray(value)) return value.map((item) => renderTemplate(item, params))
  if (isPlainObject(value)) {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = renderTemplate(item, params)
    return out
  }
  return value
}

/** 渲染出真正要发给 act / extract 的步骤。 */
export function renderScript(script, params) {
  const values = params ?? resolveParams(script, {})
  return {
    steps: renderTemplate(script.steps, values),
    extract: script.extract ? renderTemplate(script.extract, values) : null,
  }
}

/** 保存时用的文件内容：稳定、可读、参数靠前。 */
export function serializeScript(script) {
  const body = {
    description: script.description,
    params: script.params,
    steps: script.steps,
    ...(script.extract ? { extract: script.extract } : {}),
  }
  return `${JSON.stringify(body, null, 2)}\n`
}

/** 列表里给模型看的摘要：不含 steps，避免把整本手册塞进上下文。 */
export function summarizeScript(script) {
  const params = Object.entries(script.params).map(([name, spec]) => ({
    name,
    ...(spec.type ? { type: spec.type } : {}),
    ...(spec.required ? { required: true } : {}),
    ...(spec.default !== undefined ? { default: spec.default } : {}),
    ...(spec.description ? { description: spec.description } : {}),
  }))
  return {
    name: script.name,
    description: script.description,
    params,
    steps: script.steps.length,
    extract: script.extract?.mode ?? null,
    file: script.file ?? null,
  }
}
