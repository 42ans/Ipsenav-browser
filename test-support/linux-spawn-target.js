// Integration helper: leave an isolated session alive until the parent test kills this process.
import { launchChrome } from '../src/chrome.js';

const chrome = await launchChrome({ chromePath: process.env.IPSENAV_TEST_CHROME });
process.stdout.write(`${JSON.stringify({
  profileDir: chrome.profileDir,
  hostPid: chrome.host?.hostPid,
  xvfbPid: chrome.host?.xvfbPid,
})}\n`);
setInterval(() => {}, 1 << 30);
