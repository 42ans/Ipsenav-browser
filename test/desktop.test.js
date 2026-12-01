/**
 * 隔离桌面宿主：只测不启动浏览器的部分。
 *
 * 隐藏桌面上"真的起了有头 Chrome"属于集成行为，由 scripts/self-check.js 覆盖；
 * 这里保证宿主脚本存在、编码安全、配置序列化不丢路径（含空格/中文）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  DESKTOP_SCRIPT,
  buildDesktopConfig,
  desktopHostSupport,
  desktopName,
  readDesktopScript,
} from '../src/desktop.js';
import { DESKTOP_PREFIX } from '../src/identity.js';

test('宿主脚本随包分发，且为纯 ASCII（PowerShell 5.1 无 BOM 时可解析）', async () => {
  assert.ok(existsSync(DESKTOP_SCRIPT));
  const source = await readDesktopScript();
  assert.ok(source.includes('CreateDesktop'));
  assert.ok(source.includes('lpDesktop'));
  assert.ok(!/[^\x00-\x7F]/.test(source), '宿主脚本必须保持 ASCII，避免 PowerShell 5.1 编码问题');
});

test('宿主可用性：非 Windows 明确不可用而不是静默失败', () => {
  const support = desktopHostSupport({ force: true });
  assert.equal(typeof support.available, 'boolean');
  assert.equal(typeof support.powershell, 'string');
  assert.equal(support.script, DESKTOP_SCRIPT);
  if (process.platform !== 'win32') {
    assert.equal(support.available, false);
    assert.match(support.reason, /Windows/);
  }
});

test('启动配置保留含空格/中文的路径，字段与宿主协议一致', () => {
  const config = buildDesktopConfig({
    binary: 'C:\\Program Files\\Ipsenav 浏览器\\chrome.exe',
    args: ['--user-data-dir=C:\\Users\\张三\\AppData\\Local\\Temp\\run-1', 'about:blank'],
    desktop: 'ipsenav-test',
    profileDir: 'C:\\Users\\张三\\AppData\\Local\\Temp\\run-1',
  });
  assert.equal(config.exe, 'C:\\Program Files\\Ipsenav 浏览器\\chrome.exe');
  assert.equal(config.cwd, 'C:\\Program Files\\Ipsenav 浏览器');
  assert.deepEqual(JSON.parse(JSON.stringify(config.args)), config.args);
});

test('桌面名可辨识、不重复', () => {
  const names = new Set(Array.from({ length: 20 }, () => desktopName()));
  assert.equal(names.size, 20);
  const pattern = new RegExp(`^${DESKTOP_PREFIX}-[a-z0-9]+$`);
  for (const name of names) assert.match(name, pattern);
  assert.match(desktopName('custom'), /^custom-[a-z0-9]+$/, '显式前缀应被尊重');
});
