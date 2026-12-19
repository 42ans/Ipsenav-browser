import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { chmod, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { ocrImage, probeOcr, resolveOcrEngine } from '../src/ocr.js';

const fixture = fileURLToPath(new URL('../test-support/fake-ocr.js', import.meta.url));
const linuxOnly = { skip: process.platform !== 'linux' };

test.after(() => {
  delete process.env.IPSENAV_OCR_ENGINE;
  delete process.env.IPSENAV_OCR_CMD;
  delete process.env.IPSENAV_OCR_LANG;
});

test('Linux 外部 OCR：命令契约、中文结果与语言参数', linuxOnly, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipsenav-ocr-'));
  const tool = path.join(dir, 'ocr-tool');
  try {
    await copyFile(fixture, tool);
    await chmod(tool, 0o755);
    process.env.IPSENAV_OCR_ENGINE = 'command';
    process.env.IPSENAV_OCR_CMD = tool;
    process.env.IPSENAV_OCR_LANG = 'zh-CN';
    assert.equal(resolveOcrEngine().engine, 'command');
    assert.equal((await probeOcr({ fresh: true })).available, true);
    const result = await ocrImage(Buffer.from('fake image'));
    assert.equal(result.engine, 'command');
    assert.equal(result.lines.length, 2);
    assert.equal(result.lines[0].text, '开始');
    assert.deepEqual(result.lines[0].box, [10, 20, 40, 16]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Linux 未配置 OCR_CMD 时明确报告不可用，而不是调用 PowerShell', linuxOnly, async () => {
  delete process.env.IPSENAV_OCR_ENGINE;
  delete process.env.IPSENAV_OCR_CMD;
  const probe = await probeOcr({ fresh: true });
  assert.equal(probe.available, false);
  assert.match(probe.error, /IPSENAV_OCR_CMD/);
});
