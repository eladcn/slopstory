// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HERO_SETS, MOB_SETS, frameAt, heroSet, mobSet } from '../src/heroFrames';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** The committed art contract: order is cadence, so the frames are read from the file, never retyped. */
const manifest = JSON.parse(
  readFileSync(path.join(repoRoot, 'packages/client/public/assets/atlas-manifest.json'), 'utf8'),
) as {
  sets: Record<string, string[]>;
  frameMs: Record<string, number>;
  heroScale: { w: number; h: number };
};

const frameMs = manifest.frameMs;

/** The manifest's frames for one set: a set the manifest does not ship is a broken contract. */
function framesOf(set: string): string[] {
  const frames = manifest.sets[set];
  if (frames === undefined) throw new Error(`the manifest ships no ${set} set`);
  return frames;
}

/**
 * Every anim string the two-tab smoke samples (`s.anim === 'run'`, `anim).toBe('idle')`, the climb
 * window, the death's `dead`). The sim has no `walk` and no `hurt`: RUN_SPEED is its only speed and
 * nothing stamps a hurt anim. Keep this in step with the samples there — the smoke file has no
 * constant to import, so this array and `heroSet` are the pair that says which anims need art.
 */
const SMOKE_ANIMS = ['idle', 'run', 'jump', 'climb', 'attack', 'dead'];

describe('heroSet', () => {
  it('wears a set for every anim the game can be in and nothing else', () => {
    expect(heroSet('idle')).toBe('idle');
    expect(heroSet('run')).toBe('walk');
    expect(heroSet('jump')).toBe('jump');
    expect(heroSet('climb')).toBe('climb');
    expect(heroSet('attack')).toBe('attack');
    expect(heroSet('dead')).toBe('idle'); // worn flat, but it is still the idle art
  });

  it('refuses an anim the sim never says, rather than standing the body on a guessed set', () => {
    for (const anim of ['walk', 'hurt', '', 'Idle', 'run ', 'climb_0', 'undefined']) {
      expect(() => heroSet(anim), anim).toThrow();
    }
    expect(() => heroSet(undefined as unknown as string)).toThrow();
    expect(() => heroSet(null as unknown as string)).toThrow();
  });

  it('maps every anim the smoke file samples onto a set the atlas ships', () => {
    expect([...SMOKE_ANIMS].sort()).toEqual(
      ['attack', 'climb', 'dead', 'idle', 'jump', 'run'].sort(),
    );
    const consumed = new Set<string>(HERO_SETS);
    for (const anim of SMOKE_ANIMS) expect(consumed.has(heroSet(anim)), anim).toBe(true);
    expect([...HERO_SETS]).toEqual(['idle', 'walk', 'jump', 'climb', 'attack']);
  });
});

describe('frameAt', () => {
  it('blinks for its own 120 ms and no longer', () => {
    // the manifest's own cadence: three 240 ms frames and one 120 ms blink over an 840 ms cycle
    expect([frameMs.idle_0, frameMs.idle_1, frameMs.idle_2, frameMs.idle_3_blink]).toEqual([
      240, 240, 240, 120,
    ]);
    expect(manifest.sets.idle).toEqual(['idle_0', 'idle_1', 'idle_2', 'idle_3_blink']);

    const at = (tick: number): string => frameAt('idle', tick, framesOf('idle'), frameMs);
    expect(at(0)).toBe('idle_0');
    expect(at(239)).toBe('idle_0');
    expect(at(240)).toBe('idle_1');
    expect(at(479)).toBe('idle_1');
    expect(at(480)).toBe('idle_2');
    expect(at(719)).toBe('idle_2');
    expect(at(720)).toBe('idle_3_blink');
    // the two boundaries a per-SET 240 ms would get wrong: the blink ends at 840, not at 960
    expect(at(839)).toBe('idle_3_blink');
    expect(at(840)).toBe('idle_0');
    expect(at(900)).toBe('idle_0');
    expect(at(959)).toBe('idle_0');
  });

  it('snaps through the attack at its own 90/70/70/100 ms', () => {
    expect([
      frameMs.attack_0_windup,
      frameMs.attack_1_swing,
      frameMs.attack_2_hold,
      frameMs.attack_3_recover,
    ]).toEqual([90, 70, 70, 100]);
    expect(manifest.sets.attack).toEqual([
      'attack_0_windup',
      'attack_1_swing',
      'attack_2_hold',
      'attack_3_recover',
    ]);

    const at = (tick: number): string => frameAt('attack', tick, framesOf('attack'), frameMs);
    // both sides of each of the four boundaries at 90, 160, 230 and 330
    expect(at(89)).toBe('attack_0_windup');
    expect(at(90)).toBe('attack_1_swing');
    expect(at(159)).toBe('attack_1_swing');
    expect(at(160)).toBe('attack_2_hold');
    expect(at(229)).toBe('attack_2_hold');
    expect(at(230)).toBe('attack_3_recover');
    expect(at(329)).toBe('attack_3_recover');
    expect(at(330)).toBe('attack_0_windup');
    // one number for the whole set would land all of these on the same frame
    expect(at(95)).toBe('attack_1_swing');
    expect(at(170)).toBe('attack_2_hold');
    expect(at(300)).toBe('attack_3_recover');
  });

  it('counts the ms each frame declares, never an even share of the cycle', () => {
    const frames = ['a', 'b', 'c'];
    const ms = { a: 10, b: 20, c: 30 }; // 60 ms cycle; an even share would be 20 ms each
    expect(frameAt('idle', 5, frames, ms)).toBe('a');
    expect(frameAt('idle', 10, frames, ms)).toBe('b');
    expect(frameAt('idle', 25, frames, ms)).toBe('b'); // an even share says 'c' here
    expect(frameAt('idle', 30, frames, ms)).toBe('c');
    expect(frameAt('idle', 59, frames, ms)).toBe('c');
  });

  it('repeats the cycle off the tick alone', () => {
    for (const set of ['idle', 'attack'] as const) {
      const frames = framesOf(set);
      const total = frames.reduce((sum, name) => sum + (frameMs[name] ?? 0), 0);
      for (const tick of [0, 1, 137, 239, 839, 1_000, 61_000]) {
        expect(frameAt(set, tick, frames, frameMs), `${set} at ${tick}`).toBe(
          frameAt(set, tick + total, frames, frameMs),
        );
      }
    }
  });

  it('says so for a set, a frame list or a tick it cannot answer', () => {
    expect(() => frameAt('hurt', 0, ['hurt_0', 'hurt_1'], frameMs)).toThrow();
    expect(() => frameAt('mob:nonsense', 0, framesOf('mob:walk'), frameMs)).toThrow();
    expect(() => frameAt('nonsense', 0, framesOf('idle'), frameMs)).toThrow();
    expect(() => frameAt('idle', 0, [], frameMs)).toThrow();
    expect(() => frameAt('idle', -1, framesOf('idle'), frameMs)).toThrow();
    // a frame the manifest does not time is a broken contract, not a zero-length frame
    expect(() => frameAt('idle', 0, ['idle_0', 'idle_9'], frameMs)).toThrow();
  });

  // The mob's own cadence, pinned at the boundaries rather than in the middle: a set timed off another
  // set's ms — or a per-SET number where the manifest declares a per-frame one — reddens here alone.
  it('steps the mob walk at its own 90 ms and the mob idle at its own 260 ms', () => {
    expect(manifest.sets['mob:walk']).toEqual([
      'bramble_walk_0',
      'bramble_walk_1',
      'bramble_walk_2',
      'bramble_walk_3',
    ]);
    expect(
      [0, 90, 180, 270].map((tick) => frameAt('mob:walk', tick, framesOf('mob:walk'), frameMs)),
    ).toEqual(['bramble_walk_0', 'bramble_walk_1', 'bramble_walk_2', 'bramble_walk_3']);
    // both sides of each of the four boundaries of the 360 ms cycle
    expect(frameAt('mob:walk', 89, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_0');
    expect(frameAt('mob:walk', 90, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_1');
    expect(frameAt('mob:walk', 91, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_1');
    expect(frameAt('mob:walk', 179, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_1');
    expect(frameAt('mob:walk', 180, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_2');
    expect(frameAt('mob:walk', 181, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_2');
    expect(frameAt('mob:walk', 269, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_2');
    expect(frameAt('mob:walk', 270, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_3');
    expect(frameAt('mob:walk', 271, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_3');
    expect(frameAt('mob:walk', 359, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_3');
    expect(frameAt('mob:walk', 360, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_0');
    expect(frameAt('mob:walk', 361, framesOf('mob:walk'), frameMs)).toBe('bramble_walk_0');

    // the idle is the other cadence, so a mob timed off the walk (or one number for every set) fails here
    expect(frameAt('mob:idle', 259, framesOf('mob:idle'), frameMs)).toBe('bramble_idle_0');
    expect(frameAt('mob:idle', 260, framesOf('mob:idle'), frameMs)).toBe('bramble_idle_1');
    expect(frameAt('mob:idle', 261, framesOf('mob:idle'), frameMs)).toBe('bramble_idle_1');
  });
});

describe('mobSet', () => {
  it('wears a mob set for the two anims a patrol can be in and nothing else', () => {
    expect(mobSet('idle')).toBe('mob:idle');
    expect(mobSet('run')).toBe('mob:walk');
    expect([...MOB_SETS]).toEqual(['mob:idle', 'mob:walk', 'mob:hurt', 'mob:die']);
  });

  it('refuses an anim the mob sim never says, rather than standing it on a guessed set', () => {
    for (const anim of ['jump', 'climb', 'attack', 'dead', 'walk', '']) {
      expect(() => mobSet(anim), anim).toThrow();
    }
    expect(() => mobSet(undefined as unknown as string)).toThrow();
  });

  it('maps its two anims onto sets the atlas ships, and never onto a hero set', () => {
    for (const anim of ['idle', 'run']) {
      expect(framesOf(mobSet(anim)).length, anim).toBeGreaterThan(0);
      expect(HERO_SETS as readonly string[], anim).not.toContain(mobSet(anim));
    }
    // the hero's vocabulary is not the mob's: no mob anim reaches a hero set, and no hero anim a mob's
    expect(() => heroSet('mob:idle')).toThrow();
  });
});
