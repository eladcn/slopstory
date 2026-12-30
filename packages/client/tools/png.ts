/**
 * The whole PNG codec the atlas needs: an 8-bit RGBA writer and its inverse for what
 * the writer emits (filter-0 scanlines). Deterministic bytes — one IDAT at a fixed
 * deflate level, filter byte 0 on every row, no timestamps and no chunk we did not ask for.
 */
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Fixed, so the same pixels always produce the same bytes. */
const DEFLATE_LEVEL = 9;
const BYTES_PER_PIXEL = 4;

const CRC_TABLE = buildCrcTable();

function buildCrcTable(): Int32Array {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
}

function crc32(bytes: Buffer): number {
  let crc = -1;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`bad PNG size ${width}x${height}`);
  }
  const expected = width * height * BYTES_PER_PIXEL;
  if (rgba.length !== expected) {
    throw new RangeError(
      `expected ${expected} bytes for a ${width}x${height} RGBA image, got ${rgba.length}`,
    );
  }
  const stride = width * BYTES_PER_PIXEL;
  const scanlines = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    scanlines[row] = 0; // filter 0: none
    scanlines.set(rgba.subarray(y * stride, (y + 1) * stride), row + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // no interlace
  const idat = deflateSync(scanlines, { level: DEFLATE_LEVEL });
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** The inverse of encodePng, for filter-0 RGBA output only — that is what the tests read the atlas back with. */
export function decodePng(png: Buffer): DecodedPng {
  if (!png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new Error('not a PNG: bad signature');
  }
  let width = 0;
  let height = 0;
  const compressed: Buffer[] = [];
  for (let offset = PNG_SIGNATURE.length; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const crc = png.readUInt32BE(offset + 8 + length);
    if (crc32(Buffer.concat([png.subarray(offset + 4, offset + 8), data])) !== crc) {
      throw new Error(`bad CRC in the ${type} chunk`);
    }
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) {
        throw new Error('only 8-bit, non-interlaced RGBA PNGs can be decoded');
      }
    } else if (type === 'IDAT') {
      compressed.push(Buffer.from(data));
    } else if (type !== 'IEND') {
      throw new Error(`cannot decode the ${type} chunk`);
    }
    offset += 12 + length;
  }
  const stride = width * BYTES_PER_PIXEL;
  const scanlines = inflateSync(Buffer.concat(compressed));
  if (scanlines.length !== height * (stride + 1)) {
    throw new Error(`truncated image data: ${scanlines.length} bytes for ${height} rows`);
  }
  const rgba = new Uint8Array(width * height * BYTES_PER_PIXEL);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    if (scanlines[row] !== 0) throw new Error(`row ${y} uses filter ${scanlines[row]}, not 0`);
    rgba.set(scanlines.subarray(row + 1, row + 1 + stride), y * stride);
  }
  return { width, height, rgba };
}
