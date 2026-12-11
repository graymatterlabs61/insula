import { deflateSync, inflateSync } from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Encode RGBA pixels as a PNG. */
/** 8-bit PNG from RGBA (channels 4) or grayscale (channels 1) bytes. */
export function encodePng(width: number, height: number, px: Uint8Array, channels: 1 | 4 = 4): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 1 ? 0 : 6;
  const row = width * channels;
  const raw = Buffer.alloc((row + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (row + 1)] = 0;
    Buffer.from(px.buffer, px.byteOffset + y * row, row).copy(raw, y * (row + 1) + 1);
  }
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function isPng(buf: Buffer): boolean {
  return buf.length > 8 && buf.subarray(0, 8).equals(SIG);
}

export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (!isPng(buf)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * Insert text chunks right after IHDR. Plain ASCII keys/values go in tEXt; anything else
 * (and XMP, which readers expect in iTXt under "XML:com.adobe.xmp") goes in uncompressed iTXt.
 */
export function addTextChunks(png: Buffer, entries: Record<string, string>): Buffer {
  if (!isPng(png)) throw new Error('not a PNG');
  const ihdrEnd = 8 + 8 + png.readUInt32BE(8) + 4;
  const chunks = Object.entries(entries).map(([k, v]) => {
    const ascii = /^[\x20-\x7e\n]*$/.test(v) && k !== 'XML:com.adobe.xmp';
    return ascii
      ? chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v, 'latin1')]))
      : chunk('iTXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0, 0, 0, 0, 0]), Buffer.from(v, 'utf8')]));
  });
  return Buffer.concat([png.subarray(0, ihdrEnd), ...chunks, png.subarray(ihdrEnd)]);
}

export function readTextChunks(png: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let o = 8;
  while (o + 8 <= png.length) {
    const len = png.readUInt32BE(o);
    const type = png.toString('latin1', o + 4, o + 8);
    const data = png.subarray(o + 8, o + 8 + len);
    if (type === 'tEXt') {
      const z = data.indexOf(0);
      out[data.toString('latin1', 0, z)] = data.toString('latin1', z + 1);
    } else if (type === 'iTXt') {
      const z = data.indexOf(0);
      const key = data.toString('latin1', 0, z);
      const compressed = data[z + 1] === 1;
      let p = z + 3;
      p = data.indexOf(0, p) + 1;
      p = data.indexOf(0, p) + 1;
      const body = data.subarray(p);
      out[key] = (compressed ? inflateSync(body) : body).toString('utf8');
    }
    if (type === 'IEND') break;
    o += 12 + len;
  }
  return out;
}

export const MAX_DECODE_SIDE = 8192;

/**
 * Decodes 8-bit, non-interlaced PNGs (gray, gray+alpha, RGB, RGBA, palette) to RGBA. Anything else throws with a
 * reason a person can act on. Browsers export exactly this kind, so the UI re-encodes uploads before sending them.
 */
export function decodePng(buf: Buffer): { width: number; height: number; rgba: Uint8Array } {
  if (!isPng(buf) || buf.length < 33) throw new Error('Not a PNG image.');
  let pos = 8;
  let width = 0, height = 0, depth = 0, color = 0, interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  const idat: Buffer[] = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (data.length < len) throw new Error('PNG is cut off.');
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      color = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!width || !height) throw new Error('PNG has no size.');
  if (width > MAX_DECODE_SIDE || height > MAX_DECODE_SIDE) throw new Error(`PNG is larger than ${MAX_DECODE_SIDE} px on a side.`);
  if (depth !== 8) throw new Error('Only 8-bit PNGs are supported.');
  if (interlace !== 0) throw new Error('Interlaced PNGs are not supported.');
  const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color];
  if (!ch) throw new Error('Unsupported PNG color type.');
  if (color === 3 && !palette) throw new Error('PNG palette is missing.');
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    throw new Error('PNG data is corrupt.');
  }
  const stride = width * ch;
  if (raw.length < (stride + 1) * height) throw new Error('PNG data is cut off.');
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[dst + x - ch] : 0;
      const b = y > 0 ? px[dst - stride + x] : 0;
      const c = x >= ch && y > 0 ? px[dst - stride + x - ch] : 0;
      const v = raw[src + x];
      let out: number;
      if (f === 0) out = v;
      else if (f === 1) out = v + a;
      else if (f === 2) out = v + b;
      else if (f === 3) out = v + ((a + b) >> 1);
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        out = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error('PNG data is corrupt.');
      px[dst + x] = out & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (color === 6) rgba.set(px.subarray(i * 4, i * 4 + 4), o);
    else if (color === 2) rgba.set([px[i * 3], px[i * 3 + 1], px[i * 3 + 2], 255], o);
    else if (color === 0) rgba.set([px[i], px[i], px[i], 255], o);
    else if (color === 4) rgba.set([px[i * 2], px[i * 2], px[i * 2], px[i * 2 + 1]], o);
    else {
      const k = px[i];
      rgba.set([palette![k * 3] ?? 0, palette![k * 3 + 1] ?? 0, palette![k * 3 + 2] ?? 0, trns && k < trns.length ? trns[k] : 255], o);
    }
  }
  return { width, height, rgba };
}
