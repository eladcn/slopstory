// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createAudio,
  loopPoints,
  SOUND_MUTE_KEY,
  storedMute,
  storeMute,
  type LoopPoints,
} from '../src/audio';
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
  { file: 'hit.wav', size: 274_476, sha1: 'e59692869d20cfaae29aa5c71c292d769868dbf8' },
  { file: 'kill.wav', size: 294_956, sha1: '4a6baefb1c14dfe6aa37b213abda6b591046de61' },
] as const;

interface Wav {
  format: number;
  channels: number;
  sampleRate: number;
  bits: number;
  dataBytes: number;
  dataEnd: number;
  /** one int16 per sample, both channels counted, which is how the decay is measured */
  samples: number;
  durationSec: number;
  min: number;
  max: number;
  firstQuarterMean: number;
  lastQuarterMean: number;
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
  for (let i = 0; i < samples; i++) {
    const v = sample(i);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return {
    format,
    channels,
    sampleRate,
    bits,
    dataBytes,
    dataEnd: dataAt + dataBytes,
    samples,
    durationSec: samples / channels / sampleRate,
    min,
    max,
    firstQuarterMean: mean(0, samples / 4),
    lastQuarterMean: mean((samples * 3) / 4, samples),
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
      expect(wav.firstQuarterMean, `${sting.file} opens on silence`).toBeGreaterThan(0);
      expect(
        wav.lastQuarterMean,
        `${sting.file} ends as flat as it began, so it is a tone bed and not a sting`,
      ).toBeLessThan(wav.firstQuarterMean);
      expect(wav.durationSec, `${sting.file} is too long to sit over a hit`).toBeLessThan(2);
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
