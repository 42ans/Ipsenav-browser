/**
 * 极简 ZIP 解压（零依赖）。
 *
 * 只做 Chromium 归档需要的子集：store(0) 与 deflate(8)，不处理 ZIP64 / 加密。
 * 解压前做路径穿越校验，解压后校验 CRC。
 */

import { inflateRawSync, crc32 } from 'node:zlib';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export function extractZip(buffer, destDir) {
  const eocd = findEocd(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  if (entryCount === 0xffff || centralOffset === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 归档');
  }

  let cursor = centralOffset;
  let extracted = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (buffer.readUInt32LE(cursor) !== SIG_CENTRAL) throw new Error('ZIP 中央目录损坏');
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const madeBy = buffer.readUInt16LE(cursor + 4) >> 8;
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);

    cursor += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`ZIP64 条目暂不支持: ${name}`);
    }

    const target = safeJoin(destDir, name);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);

    let content;
    if (method === 0) {
      content = data;
    } else if (method === 8) {
      content = inflateRawSync(data);
    } else {
      throw new Error(`不支持的压缩方式 ${method}: ${name}`);
    }

    if (content.length !== uncompressedSize) {
      throw new Error(`条目大小不一致: ${name}`);
    }
    if (expectedCrc !== 0 && crc32(content) !== expectedCrc) {
      throw new Error(`CRC 校验失败: ${name}`);
    }

    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
    // Unix 归档的权限位在外部属性的高 16 位。只取普通权限位，
    // 明确不恢复 setuid/setgid；Windows 上 chmod 的语义不同，跳过。
    if (process.platform !== 'win32' && madeBy === 3) {
      const mode = (externalAttributes >>> 16) & 0o777;
      if (mode) chmodSync(target, mode);
    }
    extracted += 1;
  }

  return { extracted };
}

function findEocd(buffer) {
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIG_EOCD) return offset;
  }
  throw new Error('不是有效的 ZIP（找不到 EOCD）');
}

function safeJoin(root, entryName) {
  const target = path.resolve(root, entryName);
  const normalizedRoot = path.resolve(root) + path.sep;
  if (!target.startsWith(normalizedRoot)) {
    throw new Error(`ZIP 条目越界: ${entryName}`);
  }
  return target;
}

/** 测试与自检用：读取归档里的条目名。 */
export function listZip(buffer) {
  const eocd = findEocd(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < entryCount; i += 1) {
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    names.push(buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}
