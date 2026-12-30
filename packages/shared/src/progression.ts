import { EXP_BASE, HP_BASE, HP_PER_LEVEL, MAX_LEVEL } from './constants';

/** The four numbers the server owns and the strip shows. Pure data: no wire types, no engine. */
export interface ExpState {
  level: number;
  exp: number;
  maxHp: number;
  hp: number;
}

export function baseMaxHp(): number {
  return HP_BASE;
}

export function maxHpForLevel(level: number): number {
  return HP_BASE + HP_PER_LEVEL * (level - 1);
}

export function expToNext(level: number): number {
  return EXP_BASE * level;
}

/**
 * Apply an EXP grant and return a new state; `cur` is never mutated.
 *
 * The loop carries the remainder across thresholds, so one grant can raise several levels.
 * Two decisions at the top: `level` stops at MAX_LEVEL and EXP stops accumulating there — past the
 * cap there is no next level to fill, so the bar reads empty rather than holding a number that can
 * never be spent. A level-up refills HP to the new max, and HP never exceeds max HP.
 */
export function applyExp(cur: ExpState, gained: number): ExpState {
  let level = cur.level;
  let exp = cur.exp + gained;
  let maxHp = maxHpForLevel(level);
  let hp = Math.min(cur.hp, maxHp);

  while (level < MAX_LEVEL && exp >= expToNext(level)) {
    exp -= expToNext(level);
    level += 1;
    maxHp = maxHpForLevel(level);
    hp = maxHp;
  }
  if (level >= MAX_LEVEL) exp = 0;

  return { level, exp, maxHp, hp };
}
