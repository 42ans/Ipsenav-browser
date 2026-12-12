/** 浏览器外壳状态：URL、标签、加载、对话框、下载、权限。全部来自结构化数据，不读像素。 */
import { nowUs, sleep } from './util.js';

/** @param {import('./session.js').Session} session */
export async function getState(session) {
  const page = await session.eval(`({ url: location.href, title: document.title, readyState: document.readyState })`);

  const tabs = await listTabs(session);

  return {
    mode: session.mode,
    alive: !session.closed && Boolean(session.cdp) && !session.cdp.closed && !session.lost,
    profile: session.profile ?? null,
    recovered: session.lastRecovery ?? null,
    frame: session.frameId,
    scripts: session.listInitScripts(),
    extensions: (session.extensions ?? []).map((item) => ({ path: item.dir, source: item.source, id: item.id ?? null })),
    url: page?.url ?? null,
    tabs,
    loading: session.loading || page?.readyState !== 'complete',
    dialogs: session.dialogs.slice(-5).map((d) => ({ type: d.type, message: d.message })),
    downloads: session.downloads.slice(-5).map((d) => ({
      id: d.guid,
      filename: d.filename,
      state: d.state,
      receivedBytes: d.receivedBytes,
      totalBytes: d.totalBytes,
    })),
    permissions: [],
    /** 录屏状态（v0.19）：不在录屏时只有 {recording:false}。 */
    recording: session.recordStatus(),
    console: session.consoleLogs.slice(-20),
    errors: (session.pageErrors ?? []).slice(-10),
    /** 浏览器级日志（CSP 违规 / 被拦请求）：console 里看不到，但它们同样让页面坏掉。 */
    logs: (session.logEntries ?? []).slice(-5),
    /** 诊断计数；断言与"这轮有没有新问题"看它。clear 见 ipsenav_devtools。 */
    counts: { ...(session.counters ?? {}) },
  };
}

async function listTabs(session) {
  try {
    const response = await fetch(`http://127.0.0.1:${session.chrome.port}/json/list`);
    if (!response.ok) return [];
    const targets = await response.json();
    return targets
      .filter((target) => target.type === 'page' && target.id !== session.recorderTargetId)
      .map((target) => ({ targetId: target.id, title: target.title, url: target.url, active: target.id === session.targetId }));
  } catch {
    return [];
  }
}

/** 等待网络空闲（用于 waitFor 的 networkIdle 条件）。返回实际等待毫秒数。 */
export async function waitNetworkIdle(session, { timeout = 10000, idleMs = 500 } = {}) {
  if (!session.network.enabled) {
    await session.send('Network.enable').catch(() => {});
    session.network.enabled = true;
  }

  const startedAt = nowUs();
  const deadline = startedAt + timeout * 1000;
  const idleUs = idleMs * 1000;

  while (nowUs() < deadline) {
    const quietUs = nowUs() - session.network.lastActivityAt;
    if (session.network.inflight === 0 && quietUs >= idleUs) {
      return (nowUs() - startedAt) / 1000;
    }
    await sleep(100);
  }
  return -1;
}
