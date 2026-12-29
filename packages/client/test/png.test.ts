import { describe, expect, it } from 'vitest';
import { decodePng, encodePng } from '../tools/png';

// The PNG signature: 137 then "PNG\r\n\x1a\n".
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const WIDTH = 2;
const HEIGHT = 2;
const PIXELS = [
  255,
  0,
  0,
  255,
  0,
  255,
  0,
  128, // opaque red, half-alpha green
  0,
  0,
  255,
  0,
  1,
  2,
  3,
  254, // fully transparent blue, near-opaque something
];

function chunkTypes(png: Buffer): string[] {
  const types: string[] = [];
  for (let offset = SIGNATURE.length; offset + 8 <= png.length;) {
    const length = png.readUInt32BE(offset);
    types.push(png.toString('ascii', offset + 4, offset + 8));
    offset += 12 + length;
  }
  return types;
}

describe('png', () => {
  it('round-trips every pixel through encodePng and decodePng', () => {
    const png = encodePng(WIDTH, HEIGHT, Uint8Array.from(PIXELS));
    const decoded = decodePng(png);
    expect(decoded.width).toBe(WIDTH);
    expect(decoded.height).toBe(HEIGHT);
    expect(Array.from(decoded.rgba)).toEqual(PIXELS);
  });

  it('emits the signature and then only IHDR, IDAT and IEND', () => {
    const png = encodePng(WIDTH, HEIGHT, Uint8Array.from(PIXELS));
    expect(Array.from(png.subarray(0, SIGNATURE.length))).toEqual(SIGNATURE);
    expect(chunkTypes(png)).toEqual(['IHDR', 'IDAT', 'IEND']);
  });

  it('rejects a chunk whose CRC no longer matches its bytes', () => {
    const png = encodePng(WIDTH, HEIGHT, Uint8Array.from(PIXELS));
    png[16] = (png[16] as number) ^ 255; // a byte of IHDR's image height
    expect(() => decodePng(png)).toThrow(/CRC/);
  });

  it('rejects a buffer that is not the size it claims', () => {
    expect(() => encodePng(WIDTH, HEIGHT, new Uint8Array(WIDTH * HEIGHT * 3))).toThrow(RangeError);
  });
});
