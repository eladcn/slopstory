// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  createAudio,
  loopPoints,
  SOUND_MUTE_KEY,
  storedMute,
  storeMute,
  type LoopPoints,
} from '../src/audio';
import { readAiff, wav } from '../tools/remint-aiff';
import { deathStingFor } from '../src/scenes/GameScene';

// the rule lives on the scene module, which pulls Phaser in with it; the rule itself touches no engine
vi.mock('phaser', () => ({ default: { Scene: class {} } }));
import { FakeManager, FakeStorage } from './sound-fakes';

const LOOP: LoopPoints = { startSec: 100, fadeSec: 0.4 };

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const clientDir = path.join(repoRoot, 'packages/client');

/** The scene's own rule, in one line, so a blocked context is exercised the way the scene meets it. */
function startTheme(eng: ReturnType<typeof createAudio>): void {
  if (eng.muted() || eng.blocked()) return;
  eng.playTheme('theme', LOOP);
}

function build(
  opts: {
    volume?: number;
    storedMuted?: boolean;
    missing?: string[];
    storage?: FakeStorage;
  } = {},
): {
  mgr: FakeManager;
  eng: ReturnType<typeof createAudio>;
  persisted: boolean[];
  storage: FakeStorage;
} {
  const mgr = new FakeManager();
  mgr.missing = opts.missing ?? [];
  const persisted: boolean[] = [];
  const storage = opts.storage ?? new FakeStorage();
  if (opts.storedMuted) storage.values.set(SOUND_MUTE_KEY, 'true');
  const eng = createAudio(mgr, {
    volume: opts.volume ?? 0.6,
    isMuted: () => storedMute(() => storage),
    persist: (muted) => {
      storeMute(() => storage, muted);
      persisted.push(muted);
    },
  });
  return { mgr, eng, persisted, storage };
}

describe('loopPoints', () => {
  it('cuts the fade window off the end of the file, and clamps a file shorter than the fade', () => {
    const theme = loopPoints(107.663, 400);
    expect(theme.startSec.toFixed(3)).toBe('107.263');
    expect(theme.fadeSec.toFixed(3)).toBe('0.400');

    // a 3 s jingle handed the map's 400 ms fade still fits inside itself, and so does a 200 ms sting
    const jingle = loopPoints(0.2, 400);
    expect(jingle.fadeSec).toBeCloseTo(0.2, 3);
    expect(jingle.startSec).toBe(0);
    expect(loopPoints(3, 400).startSec.toFixed(3)).toBe('2.600');
  });
});

describe('createAudio', () => {
  it('hands the manager one play per key and remembers the theme it was given', () => {
    const { mgr, eng } = build();

    eng.playTheme('fernhollow-glade', LOOP);
    eng.playTheme('fernhollow-glade', LOOP);
    eng.playTheme('fernhollow-glade', LOOP);
    expect(mgr.plays).toEqual([{ key: 'fernhollow-glade', loop: true }]);
    expect(eng.theme()).toBe('fernhollow-glade');
    expect(eng.playCount()).toBe(1);
    expect(eng.loop()).toEqual(LOOP);

    eng.playTheme('other-map', LOOP);
    expect(mgr.plays.map((p) => p.key)).toEqual(['fernhollow-glade', 'other-map']);
    expect(eng.playCount()).toBe(2);
    expect(eng.theme()).toBe('other-map');
    expect(mgr.plays.every((p) => p.loop === true)).toBe(true);
  });

  it('refuses every play while muted, touching neither the manager nor the count', () => {
    const { mgr, eng } = build({ storedMuted: true });

    eng.playTheme('fernhollow-glade', LOOP);
    eng.playSfx('hit');
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);
    expect(eng.theme()).toBeUndefined();
    expect(eng.loop()).toBeUndefined();
  });

  it('mutes once and persists once per setMuted, and never plays on the way', () => {
    const { mgr, eng, persisted } = build();

    eng.setMuted(true);
    expect(mgr.mutes).toEqual([true]);
    expect(persisted).toEqual([true]);
    expect(eng.muted()).toBe(true);

    eng.setMuted(true); // the same value asked for again is still one call to each, and no play
    expect(mgr.mutes).toEqual([true, true]);
    expect(persisted).toEqual([true, true]);
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);

    eng.setMuted(false);
    expect(mgr.mutes).toEqual([true, true, false]);
    expect(persisted).toEqual([true, true, false]);
    expect(eng.muted()).toBe(false);
  });

  it('reads blocked off the context, and stays silent while the browser withholds audio', () => {
    const { mgr, eng } = build();
    expect(eng.blocked()).toBe(false);

    mgr.state = 'suspended';
    expect(eng.blocked()).toBe(true);
    startTheme(eng);
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);

    // the read is live, not latched: the moment the context runs, the same cue reaches the manager
    mgr.state = 'running';
    expect(eng.blocked()).toBe(false);
    startTheme(eng);
    expect(mgr.plays.map((p) => p.key)).toEqual(['theme']);
    expect(eng.playCount()).toBe(1);
  });

  it('refuses a suspended context through play itself, touching neither the manager nor the count', () => {
    // the scene asks for the bed unconditionally now, so the refusal has to live here to be a refusal at all
    const { mgr, eng } = build();
    mgr.state = 'suspended';

    eng.playTheme('fernhollow-glade', LOOP);
    eng.playSfx('hit');
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);
    expect(eng.theme()).toBeUndefined();
    expect(eng.loop()).toBeUndefined();
  });

  it('comes back muted from storage before a single call has been made', () => {
    const { mgr, eng } = build({ storedMuted: true });
    expect(eng.muted()).toBe(true);
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);
  });

  it('boots unmuted and still mutes in memory when the storage throws on both ends', () => {
    const storage = new FakeStorage();
    storage.throws = true;
    const { mgr, eng } = build({ storage });

    // the locked-down browser is not allowed to be a fault: it boots, and boots unmuted
    expect(eng.muted()).toBe(false);
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);
    expect(storage.reads).toBe(1);

    eng.setMuted(true);
    expect(eng.muted()).toBe(true);
    expect(mgr.mutes).toEqual([true]);
    expect(storage.writes).toBe(1);
    expect(storage.values.has(SOUND_MUTE_KEY)).toBe(false); // attempted, then lost with the storage

    eng.setMuted(false); // the mute rule still holds here (a muted engine plays nothing), so lift it to be heard
    eng.playSfx('hit'); // the game is still playable after both throws
    expect(mgr.plays.map((p) => p.key)).toEqual(['hit']);
  });

  // #107's two halves of the same rule: a muted engine is a silent one on the way in and on the way out,
  // and the silence the player chose is the storage's, not the engine's.
  it('takes neither the theme nor an sfx while muted, and unmuting hands the manager one bed, never two', () => {
    const { mgr, eng } = build();

    eng.setMuted(true);
    eng.playTheme('fernhollow-glade', LOOP);
    eng.playSfx('hit');
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);

    // the mute's own answer is the word in the column, never a confirmation sound on either press
    eng.setMuted(false);
    expect(mgr.plays).toEqual([]);
    expect(eng.playCount()).toBe(0);

    eng.playTheme('fernhollow-glade', LOOP);
    eng.playSfx('hit');
    // the scene asks for the bed again on the next frame: the engine's own idempotence keeps it one bed
    eng.playTheme('fernhollow-glade', LOOP);
    expect(mgr.plays.filter((p) => p.loop)).toHaveLength(1);
    expect(mgr.plays.map((p) => p.key)).toEqual(['fernhollow-glade', 'hit']);
    expect(eng.playCount()).toBe(2);
    expect(eng.theme()).toBe('fernhollow-glade');
  });

  it('outlives the engine it was set in, so a rebuild from the same storage comes back silent', () => {
    const storage = new FakeStorage();
    const first = build({ storage });

    first.eng.setMuted(true);
    expect(storage.values.get(SOUND_MUTE_KEY)).toBe('true');

    // the boot main.ts performs: a new engine over the same storage, muted before a single call was made
    const second = build({ storage });
    expect(second.eng.muted()).toBe(true);
    second.eng.playTheme('fernhollow-glade', LOOP);
    expect(second.mgr.plays).toEqual([]);
    expect(second.eng.playCount()).toBe(0);
    expect(second.eng.theme()).toBeUndefined();
    expect(second.eng.loop()).toBeUndefined();
  });

  it('writes the master volume to the manager exactly once, at construction', () => {
    const { mgr, eng } = build({ volume: 0.6 });
    expect(mgr.volumeWrites).toBe(1);
    expect(mgr.volume).toBe(0.6);

    eng.playTheme('fernhollow-glade', LOOP);
    eng.setMuted(true);
    eng.setMuted(false);
    eng.resume();
    expect(mgr.volumeWrites).toBe(1);
  });

  it('passes the one gesture resume straight through to the manager', () => {
    const { mgr, eng } = build();
    eng.resume();
    eng.resume();
    expect(mgr.resumes).toBe(2);
  });

  it('counts no play for a key the manager has no bytes for, and remembers no theme', () => {
    const { mgr, eng } = build({ missing: ['fernhollow-glade'] });

    eng.playTheme('fernhollow-glade', LOOP);
    expect(eng.playCount()).toBe(0);
    expect(eng.theme()).toBeUndefined();
    expect(eng.loop()).toBeUndefined();

    // and the refusal is not an idempotence in disguise: bytes arriving later still plays the bed
    mgr.missing = [];
    eng.playTheme('fernhollow-glade', LOOP);
    expect(mgr.plays.map((p) => p.key)).toEqual(['fernhollow-glade']);
    expect(eng.playCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The sting memory: what the engine has really been handed for the two events, read rather than heard.
// ---------------------------------------------------------------------------
describe("the engine's sting memory", () => {
  it('records the one sfx it was handed, and leaves the bed and the count to themselves', () => {
    const { mgr, eng } = build();

    eng.playTheme('fernhollow-glade', LOOP);
    eng.playSfx('hit');
    expect(eng.sfxKeys()).toEqual(['hit']);
    expect(mgr.plays).toEqual([
      { key: 'fernhollow-glade', loop: true },
      { key: 'hit', loop: false },
    ]);
    expect(eng.playCount()).toBe(2);

    // the bed keeps its own one-play-per-key rule beside it, and a refused bed adds nothing to the list
    eng.playTheme('fernhollow-glade', LOOP);
    expect(mgr.plays.filter((p) => p.loop)).toHaveLength(1);
    expect(eng.playCount()).toBe(2);
    expect(eng.sfxKeys()).toEqual(['hit']);
  });

  it('remembers nothing while muted or while the context is withheld, the same silence as the bed', () => {
    const muted = build({ storedMuted: true });
    muted.eng.playTheme('fernhollow-glade', LOOP);
    muted.eng.playSfx('hit');
    muted.eng.playSfx('kill');
    expect(muted.mgr.plays).toEqual([]);
    expect(muted.eng.playCount()).toBe(0);
    expect(muted.eng.sfxKeys()).toEqual([]);

    const blocked = build();
    blocked.mgr.state = 'suspended';
    blocked.eng.playTheme('fernhollow-glade', LOOP);
    blocked.eng.playSfx('hit');
    blocked.eng.playSfx('kill');
    expect(blocked.mgr.plays).toEqual([]);
    expect(blocked.eng.playCount()).toBe(0);
    expect(blocked.eng.sfxKeys()).toEqual([]);
  });

  it('remembers nothing for a key the manager holds no bytes for, and takes it once they answer', () => {
    const { mgr, eng } = build({ missing: ['hit'] });

    eng.playSfx('hit');
    expect(eng.playCount()).toBe(0);
    expect(eng.sfxKeys()).toEqual([]);

    mgr.missing = [];
    eng.playSfx('hit');
    expect(eng.playCount()).toBe(1);
    expect(eng.sfxKeys()).toEqual(['hit']);
  });

  it('keeps the last twenty in play order and drops the oldest off the front', () => {
    const { eng } = build();

    for (let i = 0; i < 25; i++) eng.playSfx(`sting-${i}`);
    expect(eng.sfxKeys()).toEqual(Array.from({ length: 20 }, (_, i) => `sting-${i + 5}`));
    expect(eng.playCount()).toBe(25);
  });

  it('never lets the theme into the list, whatever key it wears', () => {
    const { eng } = build();

    eng.playTheme('hit', LOOP); // a bed named for an event is still a bed, and stays out of the list
    eng.playTheme('fernhollow-glade', LOOP);
    eng.playSfx('kill');
    expect(eng.theme()).toBe('fernhollow-glade');
    expect(eng.sfxKeys()).toEqual(['kill']);
  });
});

// ---------------------------------------------------------------------------
// The two committed stings, checked the way the map's theme is: off the bytes in the repo, off the
// credit that names where they came from, and off who is allowed to name them.
// ---------------------------------------------------------------------------

/** One committed sting: the file, the bytes the item recorded for it, and their digest. */
const STINGS = [
  { file: 'hit.wav', size: 282_668, sha1: 'd3705d7235ed120df303f963e68b1e611990c8ea' },
  { file: 'kill.wav', size: 450_604, sha1: '7247e3b31001de65531361ddbd9ac74c149a8878' },
  { file: 'death.wav', size: 294_956, sha1: '23c474732895f111e982cba05541eaf9aa58bb88' },
  { file: 'respawn.wav', size: 454_700, sha1: '10e16f70526ace394fe9fce00a98fcb336f1da75' },
] as const;

interface Wav {
  format: number;
  channels: number;
  sampleRate: number;
  bits: number;
  dataEnd: number;
  min: number;
  max: number;
  /**
   * The cue, not the file: every pack original pads silence after its cue (0.72–2.26 s of it), so what is
   * heard is the span between the first and last sample above 1% of the file's own peak, and a whole-file
   * measure grades the padding. `spanSec` divides by channels because the samples are interleaved.
   */
  spanSec: number;
  /** mean |sample| over the first and last eighth of that span — a sting leaves, a bed does not */
  spanHeadMean: number;
  spanTailMean: number;
}

/** The canonical PCM WAV header, walked chunk by chunk — no library, the way the Ogg length is read. */
function readWav(bytes: Buffer): Wav {
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataBytes = 0;
  let dataAt = 0;
  for (let off = 12; off + 8 <= bytes.length;) {
    const id = bytes.subarray(off, off + 4).toString('latin1');
    const size = bytes.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      format = bytes.readUInt16LE(body);
      channels = bytes.readUInt16LE(body + 2);
      sampleRate = bytes.readUInt32LE(body + 4);
      bits = bytes.readUInt16LE(body + 14);
    }
    if (id === 'data') {
      dataBytes = size;
      dataAt = body;
    }
    off = body + size + (size % 2); // chunks are word-aligned
  }
  if (format === 0 || channels === 0 || sampleRate === 0 || bits === 0 || dataAt === 0) {
    throw new Error('the committed bytes carry no fmt and data chunk');
  }
  const sample = (i: number): number => bytes.readInt16LE(dataAt + i * 2);
  const mean = (from: number, to: number): number => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += Math.abs(sample(i));
    return sum / (to - from);
  };
  const samples = dataBytes / (bits / 8);
  let min = 0;
  let max = 0;
  let peak = 0;
  for (let i = 0; i < samples; i++) {
    const v = sample(i);
    if (v < min) min = v;
    if (v > max) max = v;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  const quiet = peak / 100; // the floor below which a sample is the padding rather than the cue
  let first = 0;
  let last = samples - 1;
  while (first < samples && Math.abs(sample(first)) <= quiet) first++;
  while (last > first && Math.abs(sample(last)) <= quiet) last--;
  const eighth = Math.max(1, Math.floor((last - first + 1) / 8));
  return {
    format,
    channels,
    sampleRate,
    bits,
    dataEnd: dataAt + dataBytes,
    min,
    max,
    spanSec: (last - first) / channels / sampleRate,
    spanHeadMean: mean(first, first + eighth),
    spanTailMean: mean(last - eighth + 1, last + 1),
  };
}

/** Every source under a directory, recursively — the same net the atlas rule casts. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourcesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
  );
}

describe('the committed stings', () => {
  const audioDir = path.join(clientDir, 'public/assets/audio');
  const credits = readFileSync(path.join(repoRoot, 'CREDITS.md'), 'utf8');

  for (const sting of STINGS) {
    it(`ships ${sting.file} as the bytes recorded for it, decaying rather than droning`, () => {
      const bytes = readFileSync(path.join(audioDir, sting.file));
      expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(bytes.subarray(8, 12).toString('latin1')).toBe('WAVE');
      expect(bytes.length).toBe(sting.size);
      expect(createHash('sha1').update(bytes).digest('hex')).toBe(sting.sha1);

      const wav = readWav(bytes);
      expect(wav.format, `${sting.file} is not uncompressed PCM`).toBe(1);
      expect(wav.channels, `${sting.file} is not stereo`).toBe(2);
      expect(wav.sampleRate, `${sting.file} names no sample rate`).toBeGreaterThan(0);
      expect(wav.bits, `${sting.file} is not the 16-bit re-mint`).toBe(16);
      expect(wav.dataEnd, `${sting.file}'s data chunk outgrows its own header`).toBe(bytes.length);

      // silence and a flat bed are both failures: the samples have to move, and the tail has to leave
      expect(wav.min, `${sting.file} never goes below the centre line`).toBeLessThan(0);
      expect(wav.max, `${sting.file} never goes above the centre line`).toBeGreaterThan(0);
      expect(wav.spanHeadMean, `${sting.file} opens on silence`).toBeGreaterThan(0);
      expect(
        wav.spanTailMean,
        `${sting.file} ends as loud as it began, so it is a tone bed and not a sting`,
      ).toBeLessThan(wav.spanHeadMean);
      expect(wav.spanSec, `${sting.file} is too long to sit over a hit`).toBeLessThan(2);
    });

    it(`credits ${sting.file} to the person who released it, from the page they released it from`, () => {
      const line = credits.split('\n').find((candidate) => candidate.includes(sting.file));
      expect(line, `CREDITS.md never names ${sting.file}`).toBeDefined();
      expect(line).toContain('wobbleboxx');
      expect(line).toContain('CC0');
      expect(line).toContain(
        'https://opengameart.org/content/level-up-power-up-coin-get-13-sounds',
      );
    });
  }

  it('is named by the load table alone, so no scene can hard-code a path to a sting', () => {
    const scenes = path.join(clientDir, 'src/scenes');
    for (const { file } of STINGS) {
      const named = sourcesUnder(scenes)
        .filter((source) => readFileSync(source, 'utf8').includes(file))
        .map((source) => path.basename(source));
      // BootScene's own table is the one place a sting file is named, as the map alone names its bed
      expect(named, `${file} is named outside the load table`).toEqual(['BootScene.ts']);
    }
  });
});

// ---------------------------------------------------------------------------
// The tool the committed bytes come from: the pack ships 24-bit AIFF only, so every sting in the repo is
// `remint-aiff.ts`'s output. Its teeth are pinned here on a file minted in this test, not on a download.
// ---------------------------------------------------------------------------

/** The 80-bit IEEE extended sample rate the AIFF `COMM` chunk carries, built rather than hard-coded. */
function extendedRate(rate: number): Buffer {
  const exponent = Math.floor(Math.log2(rate));
  const out = Buffer.alloc(10);
  out.writeUInt16BE(16383 + exponent, 0);
  out.writeBigUInt64BE(BigInt(rate) << BigInt(63 - exponent), 2);
  return out;
}

/** An IFF chunk: four bytes of id, a big-endian body length, the body. */
function iffChunk(id: string, body: Buffer): Buffer {
  const out = Buffer.alloc(8 + body.length);
  out.write(id, 0, 'latin1');
  out.writeUInt32BE(body.length, 4);
  body.copy(out, 8);
  return out;
}

/** A 2-channel 24-bit AIFF in the pack's own shape: `COMM` then `SSND`, big-endian 3-byte samples. */
function mintAiff(frames: number[][], sampleRate = 44100): Buffer {
  const channels = 2;
  const comm = Buffer.alloc(8);
  comm.writeInt16BE(channels, 0);
  comm.writeUInt32BE(frames.length, 2);
  comm.writeInt16BE(24, 6);
  const sound = Buffer.alloc(frames.length * channels * 3);
  let at = 0;
  for (const frame of frames)
    for (const value of frame) {
      sound.writeUIntBE(value < 0 ? value + 2 ** 24 : value, at, 3); // 24-bit two's complement
      at += 3;
    }
  const body = Buffer.concat([
    iffChunk('COMM', Buffer.concat([comm, extendedRate(sampleRate)])),
    iffChunk('SSND', Buffer.concat([Buffer.alloc(8), sound])), // the chunk's own offset and seek, both zero
  ]);
  const form = Buffer.alloc(12);
  form.write('FORM', 0, 'latin1');
  form.writeUInt32BE(4 + body.length, 4);
  form.write('AIFF', 8, 'latin1');
  return Buffer.concat([form, body]);
}

describe('the re-mint tool', () => {
  it('narrows a 24-bit AIFF to a 16-bit PCM WAV and keeps every sample its own sign', () => {
    const frames = [
      [0, 0],
      [8_388_607, -8_388_608], // the 24-bit extremes, one per channel
      [256, -256], // one full 16-bit step up and one down
      [1, -1], // sub-LSB noise: the positive lands on the centre line, the negative stays under it
      [-300, 300],
    ];

    const out = wav(readAiff(mintAiff(frames), 'synthetic.aif'));

    expect(out.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(out.subarray(8, 12).toString('latin1')).toBe('WAVE');
    expect(out.readUInt16LE(20), 'the tool wrote something other than uncompressed PCM').toBe(1);
    expect(out.readUInt16LE(22), 'the channel count did not survive the re-mint').toBe(2);
    expect(out.readUInt32LE(24), 'the sample rate did not survive the re-mint').toBe(44100);
    expect(out.readUInt16LE(34), 'the tool did not narrow the file to 16-bit').toBe(16);
    const dataBytes = out.readUInt32LE(40);
    expect(out.length, 'the data chunk outgrew its own header').toBe(44 + dataBytes);

    const samples: number[] = [];
    for (let i = 0; i < dataBytes; i += 2) samples.push(out.readInt16LE(44 + i));
    expect(samples, 'the narrowing moved a sample or lost its sign').toEqual([
      0, 0, 32_767, -32_768, 1, -1, 0, -1, -2, 1,
    ]);
  });
});

// ---------------------------------------------------------------------------
// The two edges of one flag. The scene keeps the rule; these are the states a driven smoke leg cannot
// reach on its own — chiefly a fresh attach whose first patch is already flat, which is a death the tab
// already heard and must not ring again.
// ---------------------------------------------------------------------------

describe("which life sting the wire's `dead` word owes", () => {
  for (const [wasDead, dead, owed, why] of [
    [false, true, 'death', 'the touch that laid the body flat'],
    [true, false, 'respawn', 'the body standing at spawn again'],
    [true, true, undefined, 'another frame of the same flat body'],
    [false, false, undefined, 'an ordinary standing frame'],
    [undefined, true, undefined, 'a fresh attach whose first patch is still flat'],
    [undefined, false, undefined, 'a fresh attach of a standing body'],
  ] as const) {
    it(`${why ?? 'nothing'} rings ${owed ?? 'nothing'}`, () => {
      expect(deathStingFor(wasDead, dead)).toBe(owed);
    });
  }
});
