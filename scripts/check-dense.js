import path from 'node:path';
import { Session } from '../src/session.js';
import { OUT_DIR, FIXTURES_DIR } from '../src/paths.js';
import { writeJson } from '../src/util.js';

const url = new URL(`file:///${path.join(FIXTURES_DIR, 'dense.html').replace(/\\/g, '/')}`).href;
const session = await Session.open({ headless: true });
try {
  await session.navigate(url);
  const snapshot = await session.observe();
  const bytes = JSON.stringify(snapshot).length;
  await writeJson(path.join(OUT_DIR, 'dense-snapshot.json'), snapshot);
  console.log(`nodes=${snapshot.page.nodes.length} bytes=${bytes} truncated=${snapshot.truncated} count=${await session.eval('window.__count')}`);
} finally {
  await session.close();
}
