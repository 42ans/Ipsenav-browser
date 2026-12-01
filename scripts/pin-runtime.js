/**
 * 跨平台 pin：在目标平台装一次固定版本 Chromium，把它真实的 sha256 写回 runtime.json。
 *
 * 为什么需要它：runtime.json 目前只 pin 了 win64。其它平台首次安装走 TOFU（信任首次），
 * 这不是"固定版本"，只是"首次见到什么就记什么"。在 linux64 / mac-arm64 / win32 上各跑一次
 * 本脚本并提交 runtime.json，才谈得上可复现。
 *
 *   node scripts/pin-runtime.js                # 只打印，不改文件
 *   node scripts/pin-runtime.js --write        # 写回当前平台条目
 *   node scripts/pin-runtime.js --from <zip>   # 用离线归档（归档必须与 pin 版本一致）
 *   node scripts/pin-runtime.js --write --force # 覆盖已有的、不同的 sha256
 */
import { writeFile } from 'node:fs/promises';
import { ensureChromium, MANIFEST_PATH, platformKey, readManifest } from '../src/runtime.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

const manifest = await readManifest();
const platform = platformKey();
const entry = manifest.platforms?.[platform];

if (!entry) {
  process.stderr.write(`✗ runtime.json 里没有 ${platform} 条目，先补 URL 再 pin。\n`);
  process.exit(1);
}

process.stdout.write(`平台      ${platform}（${process.platform} ${process.arch}）\n`);
process.stdout.write(`版本      ${manifest.version}\n`);

const info = await ensureChromium({ from: value('--from') });
const sha256 = info.sha256;
const size = info.size;

if (!sha256) {
  process.stderr.write('✗ 安装信息里没有 sha256；缓存可能来自旧版本，删掉缓存重跑。\n');
  process.exit(1);
}

process.stdout.write(`可执行    ${info.path}\n`);
process.stdout.write(`sha256    ${sha256}\n`);
process.stdout.write(`大小      ${size ?? '(未知)'}${info.cached ? '（复用缓存安装）' : '（本次安装记录）'}\n`);

if (!flag('--write')) {
  process.stdout.write('\n未写回（加 --write 才会改 runtime.json）。\n');
  process.exit(0);
}

if (entry.sha256 && entry.sha256 !== sha256 && !flag('--force')) {
  process.stderr.write(
    `\n✗ 与 runtime.json 里已有的 sha256 不一致：\n  清单: ${entry.sha256}\n  实测: ${sha256}\n` +
      '  如果不是你主动换版本，说明下载物不对；确认无误后加 --force。\n',
  );
  process.exit(1);
}

if (entry.sha256 === sha256 && entry.size === size) {
  process.stdout.write('\nruntime.json 已经是这个值，无需改动。\n');
  process.exit(0);
}

entry.sha256 = sha256;
entry.size = size ?? entry.size;
await writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
process.stdout.write(`\n✓ 已写回 ${MANIFEST_PATH} 的 platforms.${platform}\n`);
process.stdout.write('  建议提交这个改动，并在该平台跑一次 node --test test/runtime.test.js。\n');
