/**
 * The one place an anim string becomes art, for either body. Pure and Phaser-free: the frame list
 * and every per-frame duration come from the committed atlas manifest, so nothing here names a
 * frame, a cadence or a size, and the tick alone — never an accumulator — decides which frame is
 * worn.
 */

/** The hero sets the game actually wears; `hurt` ships in the atlas but no sim state asks for it. */
export const HERO_SETS = ['idle', 'walk', 'jump', 'climb', 'attack'] as const;

/** The mob sets the atlas ships; nothing wears `mob:hurt` or `mob:die`, whose frames stay unworn. */
export const MOB_SETS = ['mob:idle', 'mob:walk', 'mob:hurt', 'mob:die'] as const;

/**
 * The sim's own anim strings (`packages/shared` playerAnim) to set keys. There is no `walk` and no
 * `hurt` state to map: RUN_SPEED is the only player speed. `dead` is worn flat, but it is still the
 * idle art, so it takes the idle set.
 */
const SET_OF_ANIM: Record<string, string> = {
  idle: 'idle',
  run: 'walk',
  jump: 'jump',
  climb: 'climb',
  attack: 'attack',
  dead: 'idle',
};

/** The set this anim wears; anything the sim does not say is a bug, and says so. */
export function heroSet(anim: string): string {
  const set = SET_OF_ANIM[anim];
  if (set === undefined)
    throw new Error(`heroFrames: no hero set for anim ${JSON.stringify(anim)}`);
  return set;
}

// the mob's vocabulary is its own: it patrols or it stands, and a killed mob leaves the wire rather than dying on screen

const MOB_SET_OF_ANIM: Record<string, string> = {
  idle: 'mob:idle',
  run: 'mob:walk',
};

/** The set this mob anim wears; anything the sim does not say is a bug, and says so. */
export function mobSet(anim: string): string {
  const set = MOB_SET_OF_ANIM[anim];
  if (set === undefined) throw new Error(`heroFrames: no mob set for anim ${JSON.stringify(anim)}`);
  return set;
}

function isSet(set: string): boolean {
  return (
    (HERO_SETS as readonly string[]).includes(set) || (MOB_SETS as readonly string[]).includes(set)
  );
}

function msOf(set: string, name: string, frameMs: Record<string, number>): number {
  const ms = frameMs[name];
  if (ms === undefined || !(ms > 0)) {
    throw new Error(`heroFrames: ${set} ships ${name} with no declared ms`);
  }
  return ms;
}

/**
 * Which frame of `set` a body wears at `tick`, hero or mob: the set's frames are walked in the order
 * given — the manifest's authored order, which is not the atlas's alphabetical one — each carrying
 * its OWN declared ms, and `tick % total` lands inside exactly one of those intervals.
 */
export function frameAt(
  set: string,
  tick: number,
  frames: string[],
  frameMs: Record<string, number>,
): string {
  if (!isSet(set)) throw new Error(`heroFrames: ${set} is no set the atlas ships`);
  if (!Number.isFinite(tick) || tick < 0) {
    throw new Error(`heroFrames: ${set} has no frame at tick ${tick}`);
  }
  if (frames.length === 0) throw new Error(`heroFrames: ${set} ships no frames`);

  let total = 0;
  for (const name of frames) total += msOf(set, name, frameMs);

  const left = tick % total;
  let start = 0;
  for (const name of frames) {
    const ms = msOf(set, name, frameMs);
    if (left < start + ms) return name;
    start += ms;
  }
  throw new Error(`heroFrames: ${set} fell outside its own ${total} ms cycle at tick ${tick}`);
}
