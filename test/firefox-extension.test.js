/**
 * Firefox 原生 WebExtension：真实 Firefox 通过 BiDi webExtension.install 加载本地
 * 未打包目录，content script 立即生效，卸载后不再注入。默认跳过，需真实运行时。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { listenSafe } from '../test-support/listen.js';

const firefoxPath = process.env.IPSENAV_FIREFOX;
const driverPath = process.env.IPSENAV_GECKODRIVER;
const supported = process.platform === 'linux' && process.arch === 'x64';
const available = supported && Boolean(firefoxPath && driverPath && existsSync(firefoxPath) && existsSync(driverPath));
const skip = available ? false : supported ? '需要设置 IPSENAV_FIREFOX 与 IPSENAV_GECKODRIVER 指向真实 Firefox 与 geckodriver' : 'Firefox 后端当前仅支持 Linux x64';

const HOME = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-firefox-ext-'));
process.env.IPSENAV_HOME = HOME;
process.env.IPSENAV_BROWSER_MODE = 'firefox';
const { Session } = available ? await import('../src/session.js') : {};

let server;
let origin;
test.before(async () => {
  if (!available) return;
  server = http.createServer((_request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Extension Probe</title><p>probe</p>');
  });
  origin = `http://127.0.0.1:${await listenSafe(server)}`;
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(HOME, { recursive: true, force: true }).catch(() => {});
});

test('Firefox：本地未打包 WebExtension 安装、content script 生效与卸载', { skip }, async () => {
  const dir = path.join(HOME, 'probe-extension');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: 2,
    name: 'Ipsenav Firefox Probe',
    version: '1.0.0',
    browser_specific_settings: { gecko: { id: 'probe@ipsenav.test' } },
    permissions: ['storage'],
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'], run_at: 'document_start' }],
  }));
  await writeFile(path.join(dir, 'content.js'), "document.documentElement.dataset.ipsenavProbe = 'yes';");

  const session = await Session.open({ mode: 'headless' });
  let id;
  try {
    await session.navigate(origin + '/');
    assert.equal(await session.eval('document.documentElement.dataset.ipsenavProbe ?? null'), null);
    const installed = await session.installExtension(dir);
    id = installed.id;
    assert.equal(id, 'probe@ipsenav.test');
    assert.equal(installed.source, 'directory');
    assert.equal(installed.permanent, false);
    assert.equal((await session.listExtensions()).length, 1);

    await session.navigate(origin + '/');
    assert.equal(await session.eval('document.documentElement.dataset.ipsenavProbe'), 'yes');

    await session.uninstallExtension(id);
    id = null;
    assert.equal((await session.listExtensions()).length, 0);
    await session.navigate(origin + '/');
    assert.equal(await session.eval('document.documentElement.dataset.ipsenavProbe ?? null'), null);

    await assert.rejects(
      session.installExtension('https://addons.mozilla.org/firefox/downloads/latest/example/latest.xpi'),
      (error) => error.code === 'UNSUPPORTED' && /只安装本地/.test(error.message),
    );
    await assert.rejects(
      session.installExtension('aaaaaaaabbbbbbbbccccccccdddddddd'),
      (error) => error.code === 'UNSUPPORTED',
    );
    const crx = path.join(HOME, 'chrome-only.crx');
    await writeFile(crx, 'not-a-crx');
    await assert.rejects(
      session.installExtension(crx),
      (error) => error.code === 'UNSUPPORTED' && /Chrome CRX/.test(error.message) && /Chromium/.test(error.message),
    );
  } finally {
    if (id) await session.uninstallExtension(id).catch(() => {});
    await session.close().catch(() => {});
  }
});
