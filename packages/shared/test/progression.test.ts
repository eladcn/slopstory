import { describe, expect, it } from 'vitest';
import {
  EXP_BASE,
  HP_BASE,
  HP_PER_LEVEL,
  MAX_LEVEL,
  applyExp,
  baseMaxHp,
  expToNext,
  maxHpForLevel,
  type ExpState,
} from '../src/index';

const at = (level: number, exp = 0, hp = HP_BASE): ExpState => ({
  level,
  exp,
  hp,
  maxHp: maxHpForLevel(level),
});

describe('progression', () => {
  it('derives max HP from the authored knobs', () => {
    expect(baseMaxHp()).toBe(HP_BASE);
    expect(maxHpForLevel(1)).toBe(HP_BASE);
    expect(maxHpForLevel(4)).toBe(HP_BASE + HP_PER_LEVEL * 3);
    expect(maxHpForLevel(MAX_LEVEL)).toBe(HP_BASE + HP_PER_LEVEL * (MAX_LEVEL - 1));
  });

  it('derives the EXP a level costs from EXP_BASE', () => {
    for (const level of [1, 2, 7, MAX_LEVEL]) expect(expToNext(level)).toBe(EXP_BASE * level);
  });

  it('carries the remainder across a threshold instead of spending it twice', () => {
    const next = applyExp(at(1), expToNext(1) + 10);
    expect(next).toEqual({ level: 2, exp: 10, maxHp: maxHpForLevel(2), hp: maxHpForLevel(2) });
  });

  it('raises several levels from one grant and lands on the right leftover', () => {
    const grant = 3 * expToNext(1); // 40 + 80 spent, nothing left over
    expect(grant).toBe(120);
    expect(applyExp(at(1), grant)).toEqual({
      level: 3,
      exp: 0,
      maxHp: maxHpForLevel(3),
      hp: maxHpForLevel(3),
    });

    const withLeftover = applyExp(at(1), 3 * expToNext(1) + 15);
    expect(withLeftover).toEqual({
      level: 3,
      exp: 15,
      maxHp: maxHpForLevel(3),
      hp: maxHpForLevel(3),
    });
  });

  it('refills HP on a level-up and never lets HP exceed max HP', () => {
    const hurt = applyExp(at(1, 0, 7), expToNext(1));
    expect(hurt.hp).toBe(maxHpForLevel(2));
    expect(hurt.hp).toBe(hurt.maxHp);

    const healedBeyondCap = applyExp({ level: 1, exp: 0, hp: HP_BASE + 999, maxHp: HP_BASE }, 0);
    expect(healedBeyondCap.hp).toBe(HP_BASE);
    expect(healedBeyondCap.hp).toBeLessThanOrEqual(healedBeyondCap.maxHp);
  });

  it('stops at MAX_LEVEL and stops accumulating EXP there', () => {
    const capped = applyExp(at(MAX_LEVEL - 1), Number.MAX_SAFE_INTEGER);
    expect(capped.level).toBe(MAX_LEVEL);
    expect(capped.exp).toBe(0);
    expect(capped.hp).toBe(maxHpForLevel(MAX_LEVEL));

    expect(applyExp(capped, 500)).toEqual(capped);
  });

  it('never mutates the state it was handed', () => {
    const cur = at(2, 12, 20);
    const before = { ...cur };
    const next = applyExp(cur, 1000);
    expect(cur).toEqual(before);
    expect(next).not.toBe(cur);
  });
});
