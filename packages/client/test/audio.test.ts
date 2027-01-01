// @vitest-environment node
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

  // the sfx ledger: the same refusals as everywhere else, but no idempotence and a capped play order
  it('hands the manager one sfx play and keeps its key once in the ledger', () => {
    const { mgr, eng } = build();

    eng.playSfx('hit');
    expect(mgr.plays).toEqual([{ key: 'hit', loop: false }]);
    expect(eng.sfxKeys()).toEqual(['hit']);
    expect(eng.playCount()).toBe(1);

    // the bed is a play, never a sting: it raises the count and stays out of the ledger
    eng.playTheme('fernhollow-glade', LOOP);
    expect(eng.sfxKeys()).toEqual(['hit']);
    expect(eng.playCount()).toBe(2);
  });

  it('repeats an sfx key as often as it is asked: no theme-style idempotence on stings', () => {
    const { mgr, eng } = build();

    eng.playSfx('hit');
    eng.playSfx('hit');
    eng.playSfx('hit');
    expect(mgr.plays).toHaveLength(3);
    expect(eng.sfxKeys()).toEqual(['hit', 'hit', 'hit']);
    expect(eng.playCount()).toBe(3);
  });

  it('a muted engine and a suspended context each keep neither the ledger nor the count', () => {
    const muted = build({ storedMuted: true });
    muted.eng.playSfx('hit');
    muted.eng.playSfx('kill');
    expect(muted.mgr.plays).toEqual([]);
    expect(muted.eng.sfxKeys()).toEqual([]);
    expect(muted.eng.playCount()).toBe(0);

    const suspended = build();
    suspended.mgr.state = 'suspended';
    suspended.eng.playSfx('hit');
    suspended.eng.playSfx('kill');
    expect(suspended.mgr.plays).toEqual([]);
    expect(suspended.eng.sfxKeys()).toEqual([]);
    expect(suspended.eng.playCount()).toBe(0);
  });

  it('a manager that throws for a key leaves nothing in either account', () => {
    const { mgr, eng } = build({ missing: ['hit'] });

    eng.playSfx('hit');
    expect(mgr.plays).toEqual([]);
    expect(eng.sfxKeys()).toEqual([]);
    expect(eng.playCount()).toBe(0);

    // the throw is the key's, not the engine's: the next sting is booked as usual
    eng.playSfx('kill');
    expect(eng.sfxKeys()).toEqual(['kill']);
    expect(eng.playCount()).toBe(1);
  });

  it('keeps the ledger in play order and drops only the 5 oldest of 25 plays, the count still 25', () => {
    const { eng } = build();

    for (let i = 0; i < 25; i++) eng.playSfx(`sfx-${i}`);
    expect(eng.sfxKeys()).toEqual(Array.from({ length: 20 }, (_, i) => `sfx-${i + 5}`));
    expect(eng.playCount()).toBe(25); // the cap trims the ledger, never the every-call-ever count
  });
});
