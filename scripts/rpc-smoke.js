/**
 * JSON-RPC / SDK 手动冒烟：起 serve 子进程，走一遍 version → open → observe → act → screenshot → close。
 *   node scripts/rpc-smoke.js
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { IpsenavClient } from '../src/sdk.js';
import { FIXTURES_DIR } from '../src/paths.js';

const hit = pathToFileURL(path.join(FIXTURES_DIR, 'hit-test.html')).href;
const client = await new IpsenavClient().start();
const log = (label, value) => process.stdout.write(`${label}: ${value}\n`);

try {
  const version = await client.version();
  log('version', JSON.stringify(version));

  const opened = await client.open({ headless: true, url: hit });
  log('open', JSON.stringify({ sessionId: opened.sessionId, browser: opened.browser.product }));

  const snapshot = await client.observe(opened.sessionId);
  log('observe', `${snapshot.page.nodes.length} 节点 / ${JSON.stringify(snapshot).length}B`);

  const act = await client.act(opened.sessionId, [
    { op: 'mouse.move', to: [580, 330], duration: 300 },
    { op: 'mouse.down' },
    { op: 'mouse.up' },
  ]);
  log('act', JSON.stringify({ ok: act.ok, p95: act.timing.deviationMs.p95 }));

  const shot = await client.screenshot(opened.sessionId, { saveTo: path.join('out', 'rpc-shot.png') });
  log('screenshot', `${shot.bytes}B -> ${shot.path}`);

  log('close', JSON.stringify(await client.close(opened.sessionId)));
} finally {
  await client.stop();
}
