/**
 * Turns one of the sound pack's AIFF files into the 16-bit PCM WAV the game commits.
 *
 * The pack ships 2-channel 24-bit AIFF only, and every sting task demands a `RIFF….WAVE` at 16-bit PCM,
 * so no pack original can ever be committed verbatim. The sandbox has no ffmpeg or sox, so the header and
 * the sample conversion are written here — stdlib only, the same species as `png.ts`.
 *
 * Not wired into `npm run assets`: the pack's zip is not committed (6.8 MB of audio the game never reads),
 * so this runs by hand once per sting from a downloaded copy, and the byte-check in `test/audio.test.ts`
 * grades the committed file rather than the source.
 *
 *   npx tsx packages/client/tools/remint-aiff.ts <in.aif> <out.wav>
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface Aiff {
  channels: number;
  frames: number;
  sampleRate: number;
  /** interleaved 16-bit samples, already sign-extended and narrowed */
  samples: number[];
}

/** The 80-bit IEEE extended float the AIFF `COMM` chunk stores its sample rate in. */
function extendedFloat(bytes: Buffer): number {
  const exponent = bytes.readUInt16BE(0);
  const mantissa = bytes.subarray(2, 10).reduce((acc, byte) => acc * 256 + byte, 0);
  if (exponent === 0 || mantissa === 0) return 0;
  return mantissa * Math.pow(2, exponent - 16383 - 63);
}

/** Reads `COMM` and `SSND` and nothing else: the pack carries no other chunk the game would care about.
 * Exported for the byte-check in `test/audio.test.ts`, which mints an AIFF and puts it through the tool. */
export function readAiff(bytes: Buffer, from: string): Aiff {
  if (bytes.subarray(0, 4).toString('latin1') !== 'FORM') fail(`${from} is not an IFF file`);
  if (bytes.subarray(8, 12).toString('latin1') !== 'AIFF') fail(`${from} is not AIFF`);

  let channels = 0;
  let frames = 0;
  let bits = 0;
  let sampleRate = 0;
  let soundAt = 0;

  for (let off = 12; off + 8 <= bytes.length;) {
    const id = bytes.subarray(off, off + 4).toString('latin1');
    const size = bytes.readUInt32BE(off + 4);
    const body = off + 8;
    if (id === 'COMM') {
      channels = bytes.readInt16BE(body);
      frames = bytes.readUInt32BE(body + 2);
      bits = bytes.readInt16BE(body + 6);
      sampleRate = Math.round(extendedFloat(bytes.subarray(body + 8, body + 18)));
    }
    if (id === 'SSND') {
      // the chunk body carries its own 4-byte offset (and a seek field) before the samples
      soundAt = body + 8 + bytes.readUInt32BE(body);
    }
    off = body + size + (size % 2); // chunks are word-aligned
  }

  if (!channels || !frames || !bits || !sampleRate || !soundAt)
    fail(`${from} has no usable COMM/SSND`);
  if (bits !== 24) fail(`${from} is ${bits}-bit; this tool only narrows the pack's 24-bit files`);

  // AIFF samples are big-endian two's complement, 3 bytes each, interleaved by channel
  const samples: number[] = [];
  for (let i = 0; i < frames * channels; i++) {
    const at = soundAt + i * 3;
    const twentyFour = bytes.readUIntBE(at, 3);
    // a signed left shift then an arithmetic right shift keeps the sign through the narrowing
    samples.push((twentyFour << 8) >> 16);
  }
  return { channels, frames, sampleRate, samples };
}

export function wav(aiff: Aiff): Buffer {
  const bytesPerSample = 2;
  const blockAlign = aiff.channels * bytesPerSample;
  const data = Buffer.alloc(aiff.samples.length * bytesPerSample);
  for (const [i, value] of aiff.samples.entries()) data.writeInt16LE(value, i * 2);

  const out = Buffer.alloc(44 + data.length);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + data.length, 4);
  out.write('WAVE', 8, 'latin1');
  out.write('fmt ', 12, 'latin1');
  out.writeUInt32LE(16, 16); // the fmt chunk's own body
  out.writeUInt16LE(1, 20); // 1 = uncompressed PCM
  out.writeUInt16LE(aiff.channels, 22);
  out.writeUInt32LE(aiff.sampleRate, 24);
  out.writeUInt32LE(aiff.sampleRate * blockAlign, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(8 * bytesPerSample, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(data.length, 40);
  data.copy(out, 44);
  return out;
}

function fail(message: string): never {
  process.stderr.write(`remint-aiff: ${message}\n`);
  process.exit(1);
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) fail('usage: remint-aiff.ts <in.aif> <out.wav>');
  const aiff = readAiff(readFileSync(input), input);
  writeFileSync(output, wav(aiff));
  process.stdout.write(
    `${path.basename(input)} → ${path.basename(output)}: ${aiff.channels}ch ${aiff.sampleRate}Hz 16-bit, ${(aiff.frames / aiff.sampleRate).toFixed(3)}s\n`,
  );
}
