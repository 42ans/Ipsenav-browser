/**
 * 极简 WebM 封装器：把 Chrome WebCodecs 编出来的 VP8 帧（含时间戳）封成可播放的 .webm。
 *
 * 为什么要自己封：MediaRecorder 产出的 WebM 是"流式"的，没有 Duration，播放器把时长当 ∞，
 * 拖动进度条失效；WebCodecs 只给裸帧，容器由我们写，时长/关键帧索引都准确。
 *
 * 结构（够 Chrome / VLC / ffmpeg 正常播放与拖动）：
 *   EBML header → Segment { Info, Tracks, Cluster*, Cues }
 */

const ID = {
  ebml: 0x1a45dfa3,
  ebmlVersion: 0x4286,
  ebmlReadVersion: 0x42f7,
  ebmlMaxIdLength: 0x42f2,
  ebmlMaxSizeLength: 0x42f3,
  docType: 0x4282,
  docTypeVersion: 0x4287,
  docTypeReadVersion: 0x4285,
  segment: 0x18538067,
  info: 0x1549a966,
  timecodeScale: 0x2ad7b1,
  muxingApp: 0x4d80,
  writingApp: 0x5741,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  trackUid: 0x73c5,
  trackType: 0x83,
  codecId: 0x86,
  defaultDuration: 0x23e383,
  video: 0xe0,
  pixelWidth: 0xb0,
  pixelHeight: 0xba,
  cluster: 0x1f43b675,
  timecode: 0xe7,
  simpleBlock: 0xa3,
  cues: 0x1c53bb6b,
  cuePoint: 0xbb,
  cueTime: 0xb3,
  cueTrackPositions: 0xb7,
  cueTrack: 0xf7,
  cueClusterPosition: 0xf1,
};

/** EBML 元素 ID 的原始字节（ID 自带长度标记位，按数值大小取字节数即可）。 */
function idBytes(id) {
  if (id <= 0xff) return Buffer.from([id]);
  if (id <= 0xffff) return Buffer.from([(id >>> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) return Buffer.from([(id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
  return Buffer.from([(id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
}

/** EBML 变长整数（用于元素长度）。全 1 是"未知长度"的保留值，不能命中。 */
function sizeBytes(value) {
  for (let length = 1; length <= 8; length += 1) {
    const capacity = 2 ** (7 * length) - 1;
    if (value < capacity) {
      const buffer = Buffer.alloc(length);
      let rest = value;
      for (let index = length - 1; index >= 0; index -= 1) {
        buffer[index] = rest & 0xff;
        rest = Math.floor(rest / 256);
      }
      buffer[0] |= 0x80 >> (length - 1);
      return buffer;
    }
  }
  throw new Error(`WebM 元素过大: ${value}`);
}

function element(id, payload) {
  return Buffer.concat([idBytes(id), sizeBytes(payload.length), payload]);
}

function uintBytes(value) {
  if (!Number.isFinite(value) || value < 0) throw new Error(`WebM uint 不合法: ${value}`);
  let length = 1;
  while (value >= 2 ** (8 * length)) length += 1;
  const buffer = Buffer.alloc(length);
  buffer.writeUIntBE(Math.floor(value), 0, length);
  return buffer;
}

const uintElement = (id, value) => element(id, uintBytes(value));
const floatElement = (id, value) => {
  const buffer = Buffer.alloc(8);
  buffer.writeDoubleBE(value);
  return element(id, buffer);
};
const stringElement = (id, value) => element(id, Buffer.from(value, 'utf8'));

function simpleBlock(chunk, timecode) {
  const payload = Buffer.alloc(4 + chunk.data.length);
  payload[0] = 0x81; // 轨道号 1（vint）
  payload.writeInt16BE(timecode, 1);
  payload[3] = chunk.keyframe ? 0x80 : 0x00;
  chunk.data.copy(payload, 4);
  return element(ID.simpleBlock, payload);
}

/**
 * 按关键帧分簇：每簇以关键帧开头，方便拖动；同时不让簇内相对时间戳超过 int16。
 * @param {Array<{timestampMs: number, keyframe: boolean, data: Buffer}>} chunks
 */
function buildClusters(chunks) {
  const clusters = [];
  let current = null;

  for (const chunk of chunks) {
    const time = Math.max(0, Math.round(chunk.timestampMs));
    const needNew = current === null
      || chunk.keyframe
      || time - current.timecode > 30000
      || time < current.timecode;
    if (needNew) {
      current = { timecode: time, blocks: [] };
      clusters.push(current);
    }
    current.blocks.push(simpleBlock(chunk, time - current.timecode));
  }

  return clusters.map((cluster) => ({
    timecode: cluster.timecode,
    buffer: element(ID.cluster, Buffer.concat([
      uintElement(ID.timecode, cluster.timecode),
      ...cluster.blocks,
    ])),
  }));
}

/**
 * 把 VP8 分块封成 WebM。
 * @param {{width: number, height: number, chunks: Array<{timestampMs: number, keyframe: boolean, data: Buffer}>, durationMs?: number, fps?: number}} options
 * @returns {Buffer}
 */
export function muxWebm({ width, height, chunks, durationMs, fps = 10 }) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`WebM 尺寸不合法: ${width}x${height}`);
  }
  const frames = (chunks ?? [])
    .filter((chunk) => chunk?.data?.length)
    .map((chunk) => ({ ...chunk, timestampMs: Number(chunk.timestampMs) || 0 }))
    .sort((a, b) => a.timestampMs - b.timestampMs);
  if (frames.length === 0) throw new Error('WebM 没有视频帧');

  const frameDurationMs = fps > 0 ? 1000 / fps : 100;
  const last = frames[frames.length - 1];
  const totalMs = Number.isFinite(durationMs) && durationMs > 0
    ? durationMs
    : last.timestampMs + frameDurationMs;

  const header = element(ID.ebml, Buffer.concat([
    uintElement(ID.ebmlVersion, 1),
    uintElement(ID.ebmlReadVersion, 1),
    uintElement(ID.ebmlMaxIdLength, 4),
    uintElement(ID.ebmlMaxSizeLength, 8),
    stringElement(ID.docType, 'webm'),
    uintElement(ID.docTypeVersion, 4),
    uintElement(ID.docTypeReadVersion, 2),
  ]));

  const info = element(ID.info, Buffer.concat([
    uintElement(ID.timecodeScale, 1_000_000), // 1ms
    stringElement(ID.muxingApp, 'ipsenav'),
    stringElement(ID.writingApp, 'ipsenav'),
    floatElement(ID.duration, totalMs),
  ]));

  const tracks = element(ID.tracks, element(ID.trackEntry, Buffer.concat([
    uintElement(ID.trackNumber, 1),
    uintElement(ID.trackUid, 1),
    uintElement(ID.trackType, 1), // 1 = video
    uintElement(ID.defaultDuration, Math.round(1e9 / (fps > 0 ? fps : 10))),
    stringElement(ID.codecId, 'V_VP8'),
    element(ID.video, Buffer.concat([
      uintElement(ID.pixelWidth, width),
      uintElement(ID.pixelHeight, height),
    ])),
  ])));

  const clusters = buildClusters(frames);

  const body = [];
  let position = 0;
  const append = (buffer) => {
    body.push(buffer);
    position += buffer.length;
  };

  append(info);
  append(tracks);

  const cuePoints = [];
  for (const cluster of clusters) {
    cuePoints.push({ time: cluster.timecode, position });
    append(cluster.buffer);
  }

  append(element(ID.cues, Buffer.concat(cuePoints.map((point) => element(ID.cuePoint, Buffer.concat([
    uintElement(ID.cueTime, point.time),
    element(ID.cueTrackPositions, Buffer.concat([
      uintElement(ID.cueTrack, 1),
      uintElement(ID.cueClusterPosition, point.position),
    ])),
  ]))))));

  return Buffer.concat([header, element(ID.segment, Buffer.concat(body))]);
}
