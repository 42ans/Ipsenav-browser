/**
 * ipsenav_search：只允许六个指定引擎；URL 不能被二次编码；结果读取失败时可重试
 * 页面渲染、回退到下一个引擎，并记住上次成功的引擎。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AUTO_ENGINES,
  buildSearchExpression,
  buildSearchUrl,
  createSearch,
  normalizeSearchResults,
} from '../plugins/dsh-plugin-ipsenav-browser/search.js'
import {
  actFailureMessage,
  sessionRecoveredBeforeStep,
} from '../plugins/dsh-plugin-ipsenav-browser/act-result.js'

const ALLOWED = ['bing', 'chinaso', 'brave', 'duckduckgo', 'ecosia', 'google']

test('引擎白名单：只剩六个允许的搜索引擎', () => {
  assert.deepEqual([...AUTO_ENGINES], ALLOWED)
  for (const id of AUTO_ENGINES) {
    assert.doesNotThrow(() => buildSearchUrl(id, 'hello', 10))
    assert.doesNotThrow(() => buildSearchExpression(id, 10))
  }
  assert.throws(() => buildSearchUrl('not-allowed', 'hello', 10), /未知搜索引擎/)
})

test('URL 构造：中文与空格按查询参数编码，Bing 用 + 分隔且不带 count', () => {
  const query = '红色喜庆背景 高清 简约 & 2026'
  for (const id of AUTO_ENGINES) {
    const raw = buildSearchUrl(id, query, 10)
    const parsed = new URL(raw)
    assert.equal(parsed.searchParams.get('q'), query, `${id} 不能二次编码`)
    assert.ok(!raw.includes('%2520'), `${id} 不能把百分号再编码一次`)
  }
  const bing = buildSearchUrl('bing', '红色 背景', 10)
  assert.match(bing, /[?&]q=[^&]*%E7%BA%A2%E8%89%B2\+/)
  // 带 count 时 Bing 中国版会把多词查询改写坏（只按首词给结果）。
  assert.equal(new URL(bing).searchParams.has('count'), false)
  assert.equal(new URL(buildSearchUrl('google', 'hello', 10)).searchParams.get('num'), '12')
})

test('页面读法：每个表达式可解析成 JS，且读 textContent（不吃 innerText 的 content-visibility 亏）', () => {
  for (const id of AUTO_ENGINES) {
    const expression = buildSearchExpression(id, 10)
    assert.doesNotThrow(() => new Function(`return (${expression})`), `${id} 表达式语法必须有效`)
    assert.ok(expression.includes('textContent'), `${id} 必须用 textContent`)
    assert.ok(!expression.includes('innerText'), `${id} 不能用 innerText 读结果`)
  }
})

test('结果清洗：去空标题、去重、只要 http(s)、按 limit 截断', () => {
  const raw = JSON.stringify([
    { title: '  第一条\n  标题 ', url: 'https://example.com/a', snippet: '  a\n b ' },
    { title: '重复', url: 'https://example.com/a', snippet: 'repeat' },
    { title: '', url: 'https://example.com/empty-title', snippet: 'skip' },
    { title: '非网页', url: 'javascript:alert(1)', snippet: 'skip' },
    { title: '第二条', url: 'https://example.com/b', snippet: '' },
    { title: '第三条', url: 'https://example.com/c', snippet: '' },
  ])
  assert.deepEqual(normalizeSearchResults(raw, 2), [
    { title: '第一条 标题', url: 'https://example.com/a', snippet: 'a b' },
    { title: '第二条', url: 'https://example.com/b', snippet: '' },
  ])
  assert.deepEqual(normalizeSearchResults('not json', 10), [])
  assert.deepEqual(normalizeSearchResults(null, 10), [])
})

test('结果清洗：拆掉 DuckDuckGo 与旧 Google 的跳转壳', () => {
  const raw = JSON.stringify([
    { title: 'ddg', url: 'https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Ftarget%3Fx%3D1', snippet: '' },
    { title: 'google', url: 'https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fother&sa=U', snippet: '' },
  ])
  assert.deepEqual(normalizeSearchResults(raw, 10).map((item) => item.url), [
    'https://example.com/target?x=1',
    'https://example.com/other',
  ])
})

test('搜索：首个引擎失败自动回退，之后优先记住成功的引擎', async () => {
  const visited = []
  const request = async (method, params) => {
    assert.equal(method, 'act')
    const step = params.steps[0]
    if (step.op === 'navigate') {
      const url = new URL(step.url)
      visited.push(url.hostname)
      if (url.hostname === 'www.bing.com') throw new Error('net::ERR_CONNECTION_TIMED_OUT')
      return { ok: true, steps: [{ op: 'navigate', ok: true, checkpoint: { url: step.url } }] }
    }
    assert.equal(step.op, 'eval')
    return {
      ok: true,
      steps: [{
        op: 'eval',
        ok: true,
        value: JSON.stringify([{ title: '结果', url: 'https://example.com/r', snippet: '摘要' }]),
        checkpoint: { url: 'https://www.chinaso.com/newssearch/all/allResults?q=x' },
      }],
    }
  }
  const { search } = createSearch({ request, sleep: async () => {} })

  const first = await search({ query: '测试 查询', limit: 5 })
  assert.equal(first.engine, 'chinaso')
  assert.deepEqual(first.attempts.map((item) => [item.engine, item.ok]), [['bing', false], ['chinaso', true]])
  assert.deepEqual(first.results, [{ title: '结果', url: 'https://example.com/r', snippet: '摘要' }])
  assert.deepEqual(visited, ['www.bing.com', 'www.chinaso.com'])

  visited.length = 0
  const second = await search({ query: '再搜一次', limit: 5 })
  assert.equal(second.engine, 'chinaso')
  assert.deepEqual(visited, ['www.chinaso.com'], '上次成功的引擎应排到第一位，不再重吃 Bing 的超时')
})

test('搜索：首轮 DOM 还没渲染出结果时会轮询，不把暂时为空当成失败', async () => {
  let evals = 0
  let sleeps = 0
  const request = async (_method, params) => {
    const step = params.steps[0]
    if (step.op === 'navigate') {
      return { ok: true, steps: [{ op: 'navigate', ok: true, checkpoint: { url: step.url } }] }
    }
    evals += 1
    return {
      ok: true,
      steps: [{
        op: 'eval',
        ok: true,
        value: evals === 1
          ? '[]'
          : JSON.stringify([{ title: '渲染完成', url: 'https://example.com/late', snippet: '' }]),
        checkpoint: { url: 'https://www.bing.com/search?q=x' },
      }],
    }
  }
  const { search } = createSearch({
    request,
    sleep: async () => { sleeps += 1 },
    now: (() => { let t = 0; return () => (t += 1) })(),
  })
  const result = await search({ query: 'x', engine: 'bing' })
  assert.equal(result.results[0].title, '渲染完成')
  assert.equal(evals, 2)
  assert.equal(sleeps, 1)
})

test('搜索：显式引擎只试该引擎；全部失败时报 SEARCH_UNAVAILABLE 且只列白名单', async () => {
  const visits = []
  const request = async (_method, params) => {
    const step = params.steps[0]
    if (step.op === 'navigate') {
      visits.push(new URL(step.url).hostname)
      throw new Error('net::ERR_CONNECTION_TIMED_OUT')
    }
    throw new Error('unreachable')
  }
  const { search } = createSearch({ request, sleep: async () => {} })
  await assert.rejects(
    () => search({ query: 'x', engine: 'brave' }),
    (error) => error.code === 'SEARCH_UNAVAILABLE' && /brave：打不开/.test(error.message),
  )
  assert.deepEqual(visits, ['search.brave.com'])

  visits.length = 0
  const fresh = createSearch({ request, sleep: async () => {} })
  await assert.rejects(() => fresh.search({ query: 'x' }), (error) => error.code === 'SEARCH_UNAVAILABLE')
  assert.deepEqual(visits.map((host) => {
    if (host === 'www.bing.com') return 'bing'
    if (host === 'www.chinaso.com') return 'chinaso'
    if (host === 'search.brave.com') return 'brave'
    if (host === 'html.duckduckgo.com') return 'duckduckgo'
    if (host === 'www.ecosia.org') return 'ecosia'
    if (host === 'www.google.com') return 'google'
    return host
  }), ALLOWED)
})

test('搜索：参数错误不启动浏览器', async () => {
  const request = async () => { throw new Error('不应该发起请求') }
  const { search } = createSearch({ request })
  await assert.rejects(() => search({ query: '   ' }), (error) => error.code === 'INVALID_ARGUMENT')
  await assert.rejects(() => search({ query: 'x', engine: 'other' }), (error) => error.code === 'INVALID_ARGUMENT')
})

const RECOVERY_MESSAGE = '浏览器在步骤执行前中断；已重启并回到上次页面；步骤未执行（executed: 0），可直接重发同样的步骤'
const recoveredAct = {
  ok: false,
  executed: 0,
  steps: [],
  error: { code: 'SESSION_LOST', recovered: true, message: RECOVERY_MESSAGE },
}

test('act 结果：只把 executed:0 且 recovered:true 的 SESSION_LOST 当作可安全重试的中断', () => {
  assert.equal(sessionRecoveredBeforeStep(recoveredAct), recoveredAct.error)
  assert.equal(sessionRecoveredBeforeStep({ ...recoveredAct, executed: 1 }), null, '执行过就不能自动重发')
  assert.equal(
    sessionRecoveredBeforeStep({ ...recoveredAct, error: { ...recoveredAct.error, recovered: false } }),
    null,
  )
  assert.equal(
    sessionRecoveredBeforeStep({ ...recoveredAct, error: { code: 'NAVIGATION_INTERRUPTED', message: '步骤失败' } }),
    null,
  )
  assert.equal(
    actFailureMessage({ ok: false, steps: [{ ok: false, error: { message: '步骤内原因' } }], error: { message: '顶层原因' } }),
    '步骤内原因',
  )
  assert.equal(actFailureMessage(recoveredAct, '导航失败'), RECOVERY_MESSAGE, '恢复守卫的错误在顶层')
})

test('搜索：导航前浏览器自动恢复后安全重试一次，并标记 recovered', async () => {
  let navigates = 0
  let evals = 0
  const request = async (_method, params) => {
    const step = params.steps[0]
    if (step.op === 'navigate') {
      navigates += 1
      if (navigates === 1) return recoveredAct
      return { ok: true, steps: [{ op: 'navigate', ok: true, checkpoint: { url: step.url } }] }
    }
    evals += 1
    return {
      ok: true,
      steps: [{
        op: 'eval',
        ok: true,
        value: JSON.stringify([{ title: '恢复后结果', url: 'https://example.com/recovered', snippet: '' }]),
        checkpoint: { url: step.url },
      }],
    }
  }
  const { search } = createSearch({ request, sleep: async () => {} })
  const result = await search({ query: '恢复后重搜', engine: 'bing' })
  assert.equal(navigates, 2)
  assert.equal(evals, 1)
  assert.equal(result.recovered, true)
  assert.equal(result.attempts[0].recovered, true)
  assert.equal(result.results[0].title, '恢复后结果')
})

test('搜索：结果求值阶段被自动恢复打断时，重新导航再读，仍只自动重试一次', async () => {
  let navigates = 0
  let evals = 0
  const request = async (_method, params) => {
    const step = params.steps[0]
    if (step.op === 'navigate') {
      navigates += 1
      return { ok: true, steps: [{ op: 'navigate', ok: true, checkpoint: { url: step.url } }] }
    }
    evals += 1
    if (evals === 1) return recoveredAct
    return {
      ok: true,
      steps: [{
        op: 'eval',
        ok: true,
        value: JSON.stringify([{ title: '第二次读到了', url: 'https://example.com/again', snippet: '' }]),
        checkpoint: { url: step.url },
      }],
    }
  }
  const { search } = createSearch({ request, sleep: async () => {} })
  const result = await search({ query: '求值时恢复', engine: 'bing' })
  assert.equal(navigates, 2, '恢复回的是旧页面，必须重新导航到这次搜索 URL')
  assert.equal(evals, 2)
  assert.equal(result.recovered, true)
  assert.equal(result.results[0].title, '第二次读到了')
})

test('搜索：恢复后再次中断只重试一次，并保留真实原因而不是“导航失败”', async () => {
  let navigates = 0
  const request = async (_method, params) => {
    assert.equal(params.steps[0].op, 'navigate')
    navigates += 1
    return recoveredAct
  }
  const { search } = createSearch({ request, sleep: async () => {} })
  await assert.rejects(
    () => search({ query: '连续中断', engine: 'bing' }),
    (error) => {
      assert.equal(error.code, 'SEARCH_UNAVAILABLE')
      assert.match(error.message, /浏览器自动恢复后再次中断/)
      assert.ok(error.message.includes(RECOVERY_MESSAGE))
      assert.doesNotMatch(error.message, /导航失败/)
      assert.doesNotMatch(error.message, /所有引擎/)
      return true
    },
  )
  assert.equal(navigates, 2)
})
