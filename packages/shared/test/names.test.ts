import { describe, expect, it } from 'vitest';
import { MAX_PLAYERS, PLAYER_NAMES, pickPlayerName } from '../src/index';

const PIP = PLAYER_NAMES[0]!;
const JO = PLAYER_NAMES[1]!;
const ASH = PLAYER_NAMES[2]!;
const WREN = PLAYER_NAMES[3]!;

describe('player names', () => {
  it('hands out the authored names in order, skipping the ones already held', () => {
    expect(pickPlayerName(new Set())).toBe(PIP);
    expect(pickPlayerName(new Set([PIP]))).toBe(JO);
    expect(pickPlayerName(new Set([PIP, JO, ASH]))).toBe(WREN);
  });

  it('appends the smallest free counter once the authored list is spent', () => {
    const spent = new Set(PLAYER_NAMES);
    const next = pickPlayerName(spent);
    expect(next).toBe(`${PIP}-2`);
    expect(spent.has(next)).toBe(false);
    expect(pickPlayerName(new Set([...spent, `${PIP}-2`]))).toBe(`${PIP}-3`);
  });

  it(`deals a full map of ${MAX_PLAYERS} players ${MAX_PLAYERS} distinct names`, () => {
    const taken = new Set<string>();
    for (let seat = 0; seat < MAX_PLAYERS; seat++) {
      const name = pickPlayerName(taken);
      expect(taken.has(name)).toBe(false); // the counter path is what keeps a full map distinct
      taken.add(name);
    }
    expect(taken.size).toBe(MAX_PLAYERS);
  });

  it('authors every name as one short word a tag can carry', () => {
    expect(new Set(PLAYER_NAMES).size).toBe(PLAYER_NAMES.length);
    for (const name of PLAYER_NAMES) {
      expect(name).toBe(name.trim());
      expect(name).not.toMatch(/\s/);
      expect(name.length).toBeGreaterThan(0);
      expect(name.length).toBeLessThanOrEqual(12); // over a 24 px body, a tag is one short word
    }
  });
});
