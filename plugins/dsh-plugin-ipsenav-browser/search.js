/**
 * ipsenav_search 的引擎表、URL 构造、DOM 读法与回退逻辑。
 *
 * 这里只保留六个引擎：bing / chinaso / brave / duckduckgo / ecosia / google。
 * 搜索发生在一个真实浏览器会话里，所以每页的结果由页面内表达式读成小 JSON。
 * 表达式用 textContent（不是 innerText）：结果容器有 content-visibility 时，
 * innerText 会给出空标题；textContent 仍能读到文本。
 *
 * License: GPL-3.0-or-later
 * Copyright (C) 2026 42ANS WORKSHOP
 */

import { actFailureMessage, sessionRecoveredBeforeStep } from './act-result.js'

/**
 * engine:"auto" 的顺序：先放当前网络里最可能给结果的，再依次回退。
 * `bing` 会跳 cn.bing.com；chinaso 主要收新闻。brave / ecosia 在部分网络
 * 会超时或跳到首页，duckduckgo / google 在部分网络被阻断，仍保留为回退。
 */
export const AUTO_ENGINES = Object.freeze(['bing', 'chinaso', 'brave', 'duckduckgo', 'ecosia', 'google'])

export const ENGINE_COOLDOWN_MS = 10 * 60 * 1000
export const SEARCH_RESULTS_WAIT_MS = 3000
export const SEARCH_POLL_MS = 200

const DEFAULT_NAV_TIMEOUT_MS = 8000

/**
 * URL 用 URLSearchParams 构造：空格会编码成 `+`。Bing 中国版会把 `%20`
 * 分隔的整句只当开头几个字检索，`+` 才是它能正确解析的查询串形式。
 * Bing 也不能带 `count`：带分页参数时，多词关键词会被它改写成只剩首词的结果；
 * 默认一页约 10 条，limit 只做上限，不拿结果相关度换条数。
 */
export function buildSearchUrl(id, query, limit) {
  const parsedLimit = Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 10
  const withQuery = (base, key = 'q', extra = {}) => {
    const url = new URL(base)
    url.searchParams.set(key, String(query))
    for (const [name, value] of Object.entries(extra)) url.searchParams.set(name, String(value))
    return url.toString()
  }
  switch (id) {
    case 'bing':
      return withQuery('https://www.bing.com/search')
    case 'chinaso':
      return withQuery('https://www.chinaso.com/newssearch/all/allResults')
    case 'brave':
      return withQuery('https://search.brave.com/search', 'q', { source: 'web' })
    case 'duckduckgo':
      return withQuery('https://html.duckduckgo.com/html/')
    case 'ecosia':
      return withQuery('https://www.ecosia.org/search')
    case 'google':
      return withQuery('https://www.google.com/search', 'q', { num: Math.min(30, parsedLimit + 2) })
    default:
      throw new Error(`未知搜索引擎：${id}`)
  }
}

/** 浏览器页面里要跑的读结果表达式。每个都返回 JSON 字符串。 */
export function buildSearchExpression(id, limit) {
  const max = Math.max(1, Math.min(20, Math.trunc(Number(limit)) || 10))
  switch (id) {
    case 'bing':
      return `(() => {
        const clean = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
        const out = [];
        for (const li of document.querySelectorAll('#b_results > li.b_algo')) {
          const a = li.querySelector('h2 a');
          if (!a) continue;
          const title = clean(a);
          if (!title) continue;
          const p = li.querySelector('.b_caption p, .b_algoSlug, [class*="lineclamp"]');
          out.push({ title: title.slice(0, 200), url: a.href, snippet: clean(p).slice(0, 300) });
          if (out.length >= ${max}) break;
        }
        return JSON.stringify(out);
      })()`
    case 'chinaso':
      return `(() => {
        const clean = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
        const out = [];
        for (const li of document.querySelectorAll('.search-list .list')) {
          const a = li.querySelector('a.common-title');
          if (!a) continue;
          const title = clean(a);
          if (!title) continue;
          const c = li.querySelector('.container');
          out.push({ title: title.slice(0, 200), url: a.href, snippet: clean(c).slice(0, 300) });
          if (out.length >= ${max}) break;
        }
        return JSON.stringify(out);
      })()`
    case 'brave':
      return `(() => {
        const clean = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
        const out = [];
        for (const r of document.querySelectorAll('#results .snippet[data-type="web"], #results div[data-type="web"]')) {
          const titleEl = r.querySelector('.search-snippet-title, .title.search-snippet-title, .snippet-title, a.heading-serpresult, h2, h3');
          const a = (titleEl && titleEl.closest('a')) || r.querySelector('a[href^="http"]');
          if (!a) continue;
          const title = clean(titleEl) || clean(a);
          if (!title) continue;
          const s = r.querySelector('.snippet-description, .snippet-content, [class*="snippet-description"], .description');
          out.push({ title: title.slice(0, 200), url: a.href, snippet: clean(s).slice(0, 300) });
          if (out.length >= ${max}) break;
        }
        return JSON.stringify(out);
      })()`
    case 'duckduckgo':
      return `(() => {
        const clean = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
        const out = [];
        for (const r of document.querySelectorAll('.result:not(.result--ad)')) {
          const a = r.querySelector('a.result__a');
          if (!a) continue;
          const title = clean(a);
          if (!title) continue;
          const s = r.querySelector('.result__snippet');
          out.push({ title: title.slice(0, 200), url: a.href, snippet: clean(s).slice(0, 300) });
          if (out.length >= ${max}) break;
        }
        return JSON.stringify(out);
      })()`
    case 'ecosia':
      return `(() => {
        const clean = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
        const out = [];
        const cards = document.querySelectorAll('article[data-test-id="organic-result"], [data-test-id="mainline-result-web"]');
        for (const r of cards) {
          const titleEl = r.querySelector('[data-test-id="result-title"]');
          const a = (titleEl && titleEl.closest('a')) || r.querySelector('a[href^="http"]');
          if (!a) continue;
          const title = clean(titleEl) || clean(a);
          if (!title) continue;
          const s = r.querySelector('[data-test-id="web-result-description"], [data-test-id="result-description"]');
          out.push({ title: title.slice(0, 200), url: a.href, snippet: clean(s).slice(0, 300) });
          if (out.length >= ${max}) break;
        }
        return JSON.stringify(out);
      })()`
    case 'google':
      return `(() => {
        const clean = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
        const out = [];
        const seen = new Set();
        for (const h of document.querySelectorAll('#rso h3, #search h3')) {
          const a = h.closest('a');
          if (!a || !a.href || seen.has(a.href)) continue;
          const title = clean(h);
          if (!title) continue;
          seen.add(a.href);
          const box = h.closest('div.g, div.MjjYud, div[data-sokoban-container]') || a.parentElement;
          const s = box && box.querySelector('.VwiC3b, .IsZvec, [data-sncf]');
          out.push({ title: title.slice(0, 200), url: a.href, snippet: clean(s).slice(0, 300) });
          if (out.length >= ${max}) break;
        }
        return JSON.stringify(out);
      })()`
    default:
      throw new Error(`未知搜索引擎：${id}`)
  }
}

/** 只留可用的 http(s) 结果；去掉空标题与重复 URL，再截到 limit。 */
export function normalizeSearchResults(raw, limit) {
  let items = raw
  if (typeof raw === 'string') {
    try {
      items = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(items)) return []
  const max = Math.max(1, Math.min(20, Math.trunc(Number(limit)) || 10))
  const seen = new Set()
  const out = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const title = String(item.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    let url = String(item.url ?? '').trim()
    if (!title || !url) continue
    try {
      const parsed = new URL(url)
      // DuckDuckGo 的 HTML 版可能把外链包在 /l/?uddg=... 里。
      if (/(^|\.)duckduckgo\.com$/i.test(parsed.hostname) && parsed.pathname === '/l/') {
        const target = parsed.searchParams.get('uddg')
        if (target && /^https?:\/\//i.test(target)) url = target
      }
      // 旧版 Google 结果的 /url?q=... 跳转。
      if (/(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) && parsed.pathname === '/url') {
        const target = parsed.searchParams.get('q') || parsed.searchParams.get('url')
        if (target && /^https?:\/\//i.test(target)) url = target
      }
    } catch {
      continue
    }
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    const snippet = String(item.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
    out.push({ title, url, snippet })
    if (out.length >= max) break
  }
  return out
}

function searchError(code, message) {
  return Object.assign(new Error(message), { code })
}

function messageOf(error) {
  return error?.message ?? String(error)
}

/**
 * 每个插件运行时各建一个：健康度与上次成功的引擎不跨会话共享。
 * request('act', ...) 和 index.js 的浏览器 RPC 保持同一形状。
 */
export function createSearch({ request, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const engineHealth = new Map()
  let preferredEngine = null

  function engineCooling(id, at = now()) {
    const failedAt = engineHealth.get(id)
    return typeof failedAt === 'number' && at - failedAt < ENGINE_COOLDOWN_MS
  }

  function autoEngineOrder() {
    const at = now()
    const healthy = AUTO_ENGINES.filter((id) => !engineCooling(id, at))
    const pool = healthy.length > 0 ? healthy : AUTO_ENGINES
    if (preferredEngine && pool.includes(preferredEngine)) {
      return [preferredEngine, ...pool.filter((id) => id !== preferredEngine)]
    }
    return [...pool]
  }

  async function evaluate(expression) {
    return request('act', { steps: [{ op: 'eval', expression, world: 'isolated' }] })
  }

  async function pageProbe() {
    const probeExpression = `(() => {
      const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      return JSON.stringify({
        title: clean(document.title).slice(0, 160),
        url: location.href,
        text: clean(document.body ? document.body.innerText : '').slice(0, 360),
      });
    })()`
    try {
      const result = await evaluate(probeExpression)
      const value = result?.steps?.find((step) => step.op === 'eval')?.value
      return typeof value === 'string' ? JSON.parse(value) : null
    } catch {
      return null
    }
  }

  async function runSearch(id, query, limit, afterRecovery = false) {
    const retryAfterRecovery = async (info) => {
      if (afterRecovery) {
        throw searchError('SEARCH_BLOCKED', `浏览器自动恢复后再次中断：${info.message}`)
      }
      const result = await runSearch(id, query, limit, true)
      return { ...result, recovered: true }
    }

    const url = buildSearchUrl(id, query, limit)
    let navigated
    try {
      navigated = await request('act', {
        steps: [{ op: 'navigate', url, timeout: DEFAULT_NAV_TIMEOUT_MS }],
      })
    } catch (error) {
      throw searchError('SEARCH_BLOCKED', `打不开：${messageOf(error)}`)
    }
    // 浏览器在导航前中断、已自动重启时，Session.act 不会执行步骤，只返回顶层 error。
    // 导航是幂等读取，且 executed 为 0，可安全地重新导航一次；不能把这次中断算成引擎失败。
    const navRecovery = sessionRecoveredBeforeStep(navigated)
    if (navRecovery) return retryAfterRecovery(navRecovery)
    if (!navigated?.ok) {
      const message = actFailureMessage(navigated, '导航失败')
      throw searchError('SEARCH_BLOCKED', `打不开：${message}`)
    }

    const expression = buildSearchExpression(id, limit)
    const deadline = now() + SEARCH_RESULTS_WAIT_MS
    let pageUrl = navigated.steps?.find((step) => step.op === 'navigate')?.checkpoint?.url ?? url
    for (;;) {
      let evaluated
      try {
        evaluated = await evaluate(expression)
      } catch (error) {
        throw searchError('SEARCH_EMPTY', `读不到结果：${messageOf(error)}`)
      }
      const evalRecovery = sessionRecoveredBeforeStep(evaluated)
      if (evalRecovery) return retryAfterRecovery(evalRecovery)
      const step = evaluated?.steps?.find((entry) => entry.op === 'eval')
      if (step?.checkpoint?.url) pageUrl = step.checkpoint.url
      const results = normalizeSearchResults(step?.value, limit)
      if (results.length > 0) return { url: pageUrl, results }
      if (now() >= deadline) break
      await sleep(SEARCH_POLL_MS)
    }

    const probe = await pageProbe()
    const title = probe?.title ? `：${probe.title}` : ''
    throw searchError('SEARCH_EMPTY', `没有解析到结果（页面${title || '未返回可读内容'}）`)
  }

  async function search(args = {}) {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) throw searchError('INVALID_ARGUMENT', 'search 需要 query')
    const rawLimit = Number(args.limit ?? 10)
    const limit = Number.isFinite(rawLimit) ? Math.min(20, Math.max(1, Math.trunc(rawLimit))) : 10
    const requested = typeof args.engine === 'string' && args.engine.trim()
      ? args.engine.trim().toLowerCase()
      : 'auto'
    if (requested !== 'auto' && !AUTO_ENGINES.includes(requested)) {
      throw searchError('INVALID_ARGUMENT', `engine 只能是 auto / ${AUTO_ENGINES.join(' / ')}`)
    }
    const order = requested === 'auto' ? autoEngineOrder() : [requested]
    const attempts = []
    for (const id of order) {
      const startedAt = now()
      try {
        const hit = await runSearch(id, query, limit)
        engineHealth.delete(id)
        preferredEngine = id
        attempts.push({
          engine: id,
          ok: true,
          results: hit.results.length,
          ms: now() - startedAt,
          ...(hit.recovered ? { recovered: true } : {}),
        })
        return {
          query,
          engine: id,
          url: hit.url,
          results: hit.results,
          ...(hit.recovered ? { recovered: true } : {}),
          attempts,
        }
      } catch (error) {
        const message = messageOf(error)
        attempts.push({ engine: id, ok: false, error: message, ms: now() - startedAt })
        if (error?.code === 'SEARCH_BLOCKED' || error?.code === 'SEARCH_EMPTY') engineHealth.set(id, now())
      }
    }
    const detail = attempts.map((attempt) => `${attempt.engine}：${attempt.error ?? '空结果'}`).join('；')
    throw searchError(
      'SEARCH_UNAVAILABLE',
      `没有拿到搜索结果（${detail}）。可以换一个 engine，或用 ipsenav_webfetch 直接打开结果页。`,
    )
  }

  return { search }
}
