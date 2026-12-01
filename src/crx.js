/**
 * CRX 容器解析：CRX = 头（版本 / 公钥 / 签名）+ 内嵌 ZIP。
 * 我们只剥头，然后交给零依赖的 src/zip.js 解包；签名/公钥不做校验（来源可信由调用方负责）。
 */

import { IpsenavError, Codes } from './errors.js';

/** @param {Buffer} buffer @returns {{version: number, zip: Buffer, header: Buffer}} */
export function stripCrxHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, '不是合法的 CRX：文件过短');
  }
  if (buffer.subarray(0, 4).toString('latin1') !== 'Cr24') {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, '不是合法的 CRX：缺少 Cr24 魔数');
  }

  const version = buffer.readUInt32LE(4);
  let offset;
  if (version === 3) {
    const headerSize = buffer.readUInt32LE(8);
    offset = 12 + headerSize;
  } else if (version === 2) {
    if (buffer.length < 16) throw new IpsenavError(Codes.INVALID_ARGUMENT, 'CRX v2 头不完整');
    const publicKeySize = buffer.readUInt32LE(8);
    const signatureSize = buffer.readUInt32LE(12);
    offset = 16 + publicKeySize + signatureSize;
  } else {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `不支持的 CRX 版本: ${version}`);
  }

  if (offset >= buffer.length) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, `CRX 头越界（offset ${offset}，文件 ${buffer.length} 字节）`);
  }
  const zip = buffer.subarray(offset);
  if (zip.length < 4 || zip[0] !== 0x50 || zip[1] !== 0x4b) {
    throw new IpsenavError(Codes.INVALID_ARGUMENT, 'CRX 内不是 ZIP（可能下载到错误页面）');
  }
  return { version, zip, header: buffer.subarray(12, offset) };
}
