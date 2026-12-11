// PNG pHYs（物理像素尺寸）分段处理。
// pHYs 载荷 9 字节：x 像素每米（u32）、y 像素每米（u32）、单位（1 = 米）。
// 见 https://www.w3.org/TR/png/#11pHYs

export const PHYS_CHUNK = 'pHYs';
const IHDR_CHUNK = 'IHDR';
const IEND_CHUNK = 'IEND';
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let crc = n;
    for (let k = 0; k < 8; k += 1) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[n] = crc >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function ascii(text) {
  return Uint8Array.from(text, char => char.charCodeAt(0));
}

// 构造一个完整 PNG 分段：4 字节长度 + 类型 + 载荷 + 4 字节 CRC
export function encodeChunk(type, payload) {
  const typeBytes = ascii(type);
  const body = new Uint8Array(typeBytes.length + payload.length);
  body.set(typeBytes, 0);
  body.set(payload, typeBytes.length);
  // 总长 = 4 长度 + body（类型+载荷）+ 4 CRC
  const chunk = new Uint8Array(8 + body.length);
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  view.setUint32(0, payload.length);
  chunk.set(body, 4);
  view.setUint32(4 + body.length, crc32(body));
  return chunk;
}

export function physPayload(phys) {
  const payload = new Uint8Array(9);
  const view = new DataView(payload.buffer);
  view.setUint32(0, phys.x);
  view.setUint32(4, phys.y);
  view.setUint8(8, phys.unit ?? 1);
  return payload;
}

// 扫描分段边界，返回各分段的类型与字节范围
export function listChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let position = 8; // 跳过 8 字节 PNG 签名
  while (position + 12 <= bytes.byteLength) {
    const length = view.getUint32(position);
    const type = String.fromCharCode(...bytes.subarray(position + 4, position + 8));
    // 分段 = 4 长度 + 4 类型 + length 载荷 + 4 CRC，共 12 + length
    const next = position + 12 + length;
    if (next > bytes.byteLength) {
      throw new Error('PNG 分段在文件结束前未读完');
    }
    chunks.push({ type, start: position, end: next });
    position = next;
    if (type === IEND_CHUNK) {
      break;
    }
  }
  return chunks;
}

// 在 IHDR 之后插入（或替换已有的）pHYs 分段，返回带物理密度声明的新 PNG
export function withPhysicalDensity(png, phys) {
  const bytes = png instanceof Uint8Array ? png : new Uint8Array(png);
  const chunks = listChunks(bytes);
  const ihdr = chunks.find(chunk => chunk.type === IHDR_CHUNK);
  if (!ihdr) {
    throw new Error('PNG 缺少 IHDR 分段，无法写入物理密度');
  }
  const physChunk = encodeChunk(PHYS_CHUNK, physPayload(phys));
  const existing = chunks.filter(chunk => chunk.type === PHYS_CHUNK);
  const removed = existing.reduce((sum, chunk) => sum + (chunk.end - chunk.start), 0);
  const output = new Uint8Array(bytes.length - removed + physChunk.length);
  let cursor = 0;
  // PNG 签名 + IHDR 原样保留
  output.set(bytes.subarray(0, ihdr.end), cursor);
  cursor += ihdr.end;
  output.set(physChunk, cursor);
  cursor += physChunk.length;
  // 其余分段（跳过任何旧 pHYs）依次接在后面
  for (const chunk of chunks) {
    if (chunk.type === IHDR_CHUNK || chunk.type === PHYS_CHUNK) {
      continue;
    }
    output.set(bytes.subarray(chunk.start, chunk.end), cursor);
    cursor += chunk.end - chunk.start;
  }
  return output;
}
