/**
 * 开发用冒烟测试：跑通"启动 → 导航 → 点击 → 观察 → 关闭"。
 * 与正式测试的区别：它会把关键中间结果打到 stdout，方便人看。
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { Session } from '../src/session.js';
import { FIXTURES_DIR } from '../src/paths.js';

const url = pathToFileURL(path.join(FIXTURES_DIR, 'hit-test.html')).href;

const session = await Session.open({
  mode: process.argv.includes('--headed')
    ? 'visible'
    : process.argv.includes('--headless')
      ? 'headless'
      : undefined,
});
try {
  console.log('browser:', session.browser.product);
  console.log('mode:', session.mode, 'desktop:', session.chrome.desktop ?? '(none)');
  console.log('viewport:', session.viewport);

  await session.navigate(url);
  const started = Date.now();
  const result = await session.act([
    { op: 'mouse.move', to: [580, 330] },
    { op: 'mouse.down' },
    { op: 'mouse.up' },
  ]);
  console.log('act ok:', result.ok, 'duration(ms):', result.durationMs);
  console.log('timing:', JSON.stringify(result.timing));

  const events = await session.eval('window.__events');
  const types = events.map((e) => e.type);
  console.log('events:', events.length, 'types:', [...new Set(types)].join(','));
  console.log('trusted:', events.every((e) => e.isTrusted));
  console.log('clicks:', await session.eval('document.getElementById("target").dataset.clicked ?? "0"'));

  const snapshot = await session.observe();
  console.log('nodes:', snapshot.page.nodes.length, 'bytes:', JSON.stringify(snapshot).length);
  console.log('first nodes:', snapshot.page.nodes.slice(0, 5).map((n) => `${n.ref}:${n.role}:${n.name}`).join(' | '));

  console.log('elapsed(ms):', Date.now() - started);
} finally {
  await session.close();
  console.log('closed');
}
