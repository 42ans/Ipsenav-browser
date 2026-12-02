/**
 * 图片头解析：只读前几十字节拿宽高，不解码像素。
 * 截图结果要回 width/height（调用方拿到的是一段 buffer），这里统一处理 PNG / JPEG。
 */

/** @param {Buffer} buffer @returns {{format: 'png'|'jpeg', width: number, height: number}|null} */
export function imageSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;

  // PNG：8 字节签名 + 4 字节长度 + "IHDR" + 宽 + 高
  if (buffer.readUInt32BE(0) === 0x89504e47) {
    if (buffer.readUInt32BE(4) !== 0x0d0a1a0a) return null;
    return { format: 'png', width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }

  // JPEG：逐段跳到 SOFn
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      let marker = buffer[offset + 1];
      // 填充字节
      while (marker === 0xff) {
        offset += 1;
        marker = buffer[offset + 1];
      }
      // 没有长度字段的标记
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        offset += 2;
        continue;
      }
      const length = buffer.readUInt16BE(offset + 2);
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        return { format: 'jpeg', width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      if (length < 2) return null;
      offset += 2 + length;
    }
  }

  return null;
}

/** 图片格式对应的 MIME。 */
export function imageMime(format) {
  return format === 'jpeg' ? 'image/jpeg' : 'image/png';
}
