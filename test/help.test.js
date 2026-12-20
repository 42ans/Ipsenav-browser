/**
 * `ipsenav help` 的章节索引、单章读取、错误处理与离线特性。
 * 这些用例不启动浏览器，也不访问外部网络。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { MANUAL_TEXT } from '../src/help-content.js';
import { runHelp } from '../src/help.js';
import { formatManualChapter, formatManualIndex, parseManual } from '../src/manual.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'src', 'cli.js');
const manual = parseManual(readFileSync(path.join(ROOT, 'MANUAL.md'), 'utf8').replace(/\r\n?/g, '\n'));

function capture(args) {
  let stdout = '';
  let stderr = '';
  const code = runHelp(args, {
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: (chunk) => { stderr += chunk; } },
  });
  return { code, stdout, stderr };
}

test('MANUAL.md 的章节结构与随包帮助数据一致', () => {
  assert.equal(MANUAL_TEXT, readFileSync(path.join(ROOT, 'MANUAL.md'), 'utf8').replace(/\r\n?/g, '\n'));
  assert.ok(manual.sections.length >= 40);
  const ids = manual.sections.map((section) => section.id);
  assert.equal(new Set(ids).size, ids.length, '章节 ID 不重复');
  for (const section of manual.sections) {
    assert.match(section.id, /^[a-z][A-Za-z0-9.-]*$/);
    assert.ok(section.content.length > 0, `${section.id} 有正文`);
  }
});

test('动作原语各自拥有章节', () => {
  const ops = [
    'mouse.move', 'mouse.down', 'mouse.up', 'mouse.wheel',
    'key.text', 'key.down', 'key.up',
    'navigate', 'reload', 'back', 'forward',
    'viewport.set', 'waitFor', 'delay', 'eval', 'dialog', 'upload',
    'tab.list', 'tab.open', 'tab.switch', 'tab.close',
    'frame.list', 'frame.select',
    'script.add', 'script.remove', 'script.list',
    'locate', 'assert', 'devtools', 'moveTo', 'clickAndWait',
    'runUntil', 'waitForStable', 'download',
    'click', 'fill', 'hover', 'drag', 'scrollTo',
  ];
  const ids = new Set(manual.sections.map((section) => section.id));
  for (const op of ops) assert.ok(ids.has(op), `缺少 ${op} 章节`);
});

test('环境检查、模型接口与参考客户端各自拥有章节', () => {
  const ids = new Set(manual.sections.map((section) => section.id));
  for (const id of ['doctor', 'llm', 'sdk']) assert.ok(ids.has(id), `缺少 ${id} 章节`);
  const llm = manual.sections.find((section) => section.id === 'llm').content;
  for (const field of ['IPSENAV_LLM_API_KEY', 'IPSENAV_LLM_HEADERS', 'IPSENAV_LLM_TIMEOUT_MS', 'reasoningEffort', 'fallback:true']) {
    assert.ok(llm.includes(field), `llm 章节包含 ${field}`);
  }
  const sdk = manual.sections.find((section) => section.id === 'sdk').content;
  for (const method of ['call(', 'profileImportCookies(', 'recordStop(', 'stop()']) {
    assert.ok(sdk.includes(method), `sdk 章节包含 ${method}`);
  }
});

test('help 无参数输出完整章节索引', () => {
  const result = capture([]);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, formatManualIndex(manual));
  assert.match(result.stdout, /ipsenav help <paramid>/);
  for (const section of manual.sections) {
    assert.ok(result.stdout.includes(`  ${section.id} `), `索引包含 ${section.id}`);
    assert.ok(result.stdout.includes(section.title), `索引包含 ${section.title}`);
  }
});

test('help 带 paramid 输出单个章节正文', () => {
  for (const id of ['click', 'key.text', 'firefox', 'pitfalls', 'doctor', 'llm', 'sdk']) {
    const section = manual.sections.find((item) => item.id === id);
    const result = capture([id]);
    assert.equal(result.code, 0);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, formatManualChapter(section));
    assert.ok(result.stdout.startsWith(`## ${id} · ${section.title}\n\n`));
    assert.ok(!result.stdout.includes('用法:\n  ipsenav help'));
  }
});

test('未知章节与多余参数返回状态码 2 和下一步提示', () => {
  const missing = capture(['not-a-chapter']);
  assert.equal(missing.code, 2);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /未知章节: not-a-chapter/);
  assert.match(missing.stderr, /运行 ipsenav help 查看可用章节/);

  const extra = capture(['click', 'fill']);
  assert.equal(extra.code, 2);
  assert.match(extra.stderr, /用法: ipsenav help \[paramid\]/);

  const flag = capture(['--help']);
  assert.equal(flag.code, 2);
  assert.match(flag.stderr, /用法: ipsenav help \[paramid\]/);
});

test('CLI help 不读取配置、不创建状态目录，且不受损坏配置影响', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ipsenav-help-'));
  try {
    const state = path.join(home, '.ipsenav');
    mkdirSync(state, { recursive: true });
    writeFileSync(path.join(state, 'config.json'), '{invalid', 'utf8');
    const env = { ...process.env, IPSENAV_HOME: home };
    const index = spawnSync(process.execPath, [CLI, 'help'], { cwd: home, encoding: 'utf8', env });
    assert.equal(index.status, 0, index.stderr);
    assert.match(index.stdout, /^Ipsenav 浏览器核心用户手册/);
    assert.match(index.stdout, /\n  click\s+点击\n/);

    const chapter = spawnSync(process.execPath, [CLI, 'help', 'click'], { cwd: home, encoding: 'utf8', env });
    assert.equal(chapter.status, 0, chapter.stderr);
    assert.match(chapter.stdout, /^## click · 点击\n\n/);

    rmSync(state, { recursive: true, force: true });
    const clean = spawnSync(process.execPath, [CLI, 'help', 'firefox'], { cwd: home, encoding: 'utf8', env });
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(existsSync(state), false, 'help 不创建状态目录');

    const unknown = spawnSync(process.execPath, [CLI, 'help', 'missing'], { cwd: home, encoding: 'utf8', env });
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /未知章节: missing/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('CLI --help 列出 help 命令入口', () => {
  const result = spawnSync(process.execPath, [CLI, '--help'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ipsenav help \[paramid\]\s+输出用户手册索引或单个章节/);
});
