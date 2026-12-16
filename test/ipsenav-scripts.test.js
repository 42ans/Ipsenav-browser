/**
 * 工作区脚本的纯函数层：解析、校验、参数、模板、序列化。
 * 不碰文件系统、不启动浏览器。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ScriptError,
  normalizeScriptName,
  parseScriptDocument,
  renderScript,
  renderTemplate,
  resolveParams,
  serializeScript,
  summarizeScript,
  validateScript,
} from '../plugins/dsh-plugin-ipsenav-browser/scripts.js'

const BASIC = {
  description: '打开搜索页并读结果',
  params: {
    q: { description: '关键词', required: true },
    limit: { type: 'number', default: 5 },
  },
  steps: [
    { op: 'navigate', url: 'https://example.com/search?q={{q:enc}}' },
    { op: 'waitFor', selector: '#results', timeout: 5000 },
    { op: 'eval', expression: 'document.querySelectorAll("#results li").length', world: 'isolated' },
  ],
  extract: { mode: 'text', scope: '#results', maxChars: 2000 },
}

test('parse：单脚本文件', () => {
  const { scripts, errors } = parseScriptDocument(JSON.stringify(BASIC), { file: 'search.ipsenav', fallbackName: 'search' })
  assert.deepEqual(errors, [])
  assert.equal(scripts.length, 1)
  assert.equal(scripts[0].name, 'search')
  assert.equal(scripts[0].steps.length, 3)
  assert.equal(scripts[0].extract.mode, 'text')
})

test('parse：集合与裸映射都接受', () => {
  const collection = parseScriptDocument(JSON.stringify({ scripts: { a: BASIC, b: { ...BASIC, description: 'b' } } }), { file: 'x.json' })
  assert.deepEqual(collection.errors, [])
  assert.deepEqual(collection.scripts.map((script) => script.name), ['a', 'b'])

  const bare = parseScriptDocument(JSON.stringify({ a: BASIC, b: { ...BASIC, description: 'b' } }), { file: 'x.json' })
  assert.deepEqual(bare.errors, [])
  assert.deepEqual(bare.scripts.map((script) => script.name), ['a', 'b'])
})

test('parse：坏 JSON / 空文件只报错，不抛异常', () => {
  const broken = parseScriptDocument('{ not json', { file: 'broken.ipsenav' })
  assert.equal(broken.scripts.length, 0)
  assert.equal(broken.errors[0].code, 'SCRIPT_INVALID')
  assert.equal(broken.errors[0].file, 'broken.ipsenav')

  const empty = parseScriptDocument('{}', { file: 'empty.json' })
  assert.equal(empty.scripts.length, 0)
  assert.equal(empty.errors.length, 1)
})

test('parse：坏脚本与其他好脚本并存时，坏的进 errors', () => {
  const { scripts, errors } = parseScriptDocument(
    JSON.stringify({ scripts: { good: BASIC, best: { ...BASIC, steps: [{ op: 'teleport' }] } } }),
    { file: 'mixed.json' },
  )
  assert.deepEqual(scripts.map((script) => script.name), ['good'])
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /teleport/)
})

test('校验：未知 op、空 steps、缺 description 都被拦下', () => {
  assert.throws(() => validateScript({ ...BASIC, steps: [] }, 'x'), /steps/)
  assert.throws(() => validateScript({ ...BASIC, description: '' }, 'x'), /description/)
  assert.throws(() => validateScript({ ...BASIC, steps: [{ op: 'teleport' }] }, 'x'), /不认识/)
  assert.throws(() => validateScript({ ...BASIC, steps: [{ noop: true }] }, 'x'), /op/)
})

test('校验：模板引用未声明参数会在保存时失败', () => {
  assert.throws(
    () => validateScript({ ...BASIC, steps: [{ op: 'navigate', url: 'https://example.com/?q={{missing}}' }] }, 'x'),
    /未声明/,
  )
})

test('校验：名字规则与保留名', () => {
  assert.equal(normalizeScriptName('github-issues_2.v1'), 'github-issues_2.v1')
  assert.throws(() => normalizeScriptName('.hidden'), ScriptError)
  assert.throws(() => normalizeScriptName('has space'), /脚本名/)
  assert.throws(() => normalizeScriptName(''), /脚本名/)
})

test('参数：必填、默认值、类型收窄、多余参数', () => {
  const script = validateScript(BASIC, 'search')
  const values = resolveParams(script, { q: 'deepseek' })
  assert.equal(values.q, 'deepseek')
  assert.equal(values.limit, 5)

  assert.throws(() => resolveParams(script, {}), /缺少必填参数 q/)

  const typed = resolveParams(script, { q: 'x', limit: '7' })
  assert.equal(typed.limit, 7)

  assert.throws(() => resolveParams(script, { q: 'x', nope: 1 }), /没有参数 nope/)
  assert.throws(() => resolveParams(script, { q: 'x', limit: 'many' }), /需要数字/)
})

test('模板：原样替换、URL 编码、Bing 的 + 编码、嵌套对象', () => {
  const values = { q: '大 模型&x', n: 3 }
  assert.equal(renderTemplate('https://a/b?q={{q:enc}}', values), 'https://a/b?q=%E5%A4%A7%20%E6%A8%A1%E5%9E%8B%26x')
  assert.equal(renderTemplate('https://www.bing.com/search?q={{q:plus}}', values), 'https://www.bing.com/search?q=%E5%A4%A7+%E6%A8%A1%E5%9E%8B%26x')
  assert.equal(renderTemplate('{{q:plus}}', { q: 'a+b c' }), 'a%2Bb+c')
  assert.equal(renderTemplate('{{q}}', values), '大 模型&x')
  assert.deepEqual(
    renderTemplate({ steps: [{ op: 'fill', ref: 'e1', text: '{{q}}' }], list: ['{{n}}'] }, values),
    { steps: [{ op: 'fill', ref: 'e1', text: '大 模型&x' }], list: ['3'] },
  )
  assert.throws(() => renderTemplate('{{ghost}}', values), /未知参数/)
})

test('renderScript：一次渲染出 act 步骤与 extract', () => {
  const script = validateScript(BASIC, 'search')
  const rendered = renderScript(script, resolveParams(script, { q: 'a b' }))
  assert.equal(rendered.steps[0].url, 'https://example.com/search?q=a%20b')
  assert.equal(rendered.extract.mode, 'text')
})

test('序列化：写出去再读回来，语义不变', () => {
  const script = validateScript(BASIC, 'search')
  const text = serializeScript(script)
  const again = parseScriptDocument(text, { file: 'search.ipsenav', fallbackName: 'search' })
  assert.deepEqual(again.errors, [])
  assert.equal(again.scripts[0].name, 'search')
  assert.equal(again.scripts[0].steps.length, script.steps.length)
  assert.deepEqual(again.scripts[0].extract, script.extract)
})

test('校验：assert 与 devtools 是合法步骤，空 assert 被拦下', () => {
  const withChecks = validateScript(
    {
      ...BASIC,
      steps: [
        { op: 'devtools', action: 'clear' },
        { op: 'navigate', url: 'https://example.com/' },
        { op: 'assert', text: '发布成功', timeout: 3000 },
        { op: 'assert', consoleErrors: 0, cspViolations: 0 },
      ],
    },
    'check',
  )
  assert.equal(withChecks.steps.length, 4)
  assert.equal(withChecks.steps[2].op, 'assert')

  assert.throws(
    () => validateScript({ ...BASIC, steps: [{ op: 'assert' }] }, 'x'),
    /没有判定条件/,
  )
})

test('摘要：不含 steps 全文，只给列表需要的字段', () => {
  const script = validateScript(BASIC, 'search')
  const summary = summarizeScript(script)
  assert.equal(summary.name, 'search')
  assert.equal(summary.steps, 3)
  assert.equal(summary.extract, 'text')
  assert.equal(summary.params.find((param) => param.name === 'q').required, true)
  assert.ok(!('steps' in summary) || Array.isArray(summary.steps) === false)
})
