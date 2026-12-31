import { MAIN_WORLD, MAX_CHANNELS } from '@slopstory/shared';
import { statements, type Db } from './auth/store';

/** The numbers the room restores and re-saves; everything else about the row is the routes' business. */
export interface CharacterSnapshot {
  level: number;
  hp: number;
  maxHp: number;
  exp: number;
  map: string;
  channel: number;
  x: number;
  y: number;
}

/** The only writer of the saved columns. Synchronous better-sqlite3 — the tick calls it directly. */
export function saveCharacter(_store: Db, accountId: number, snap: CharacterSnapshot): void {
  statements().saveCharacter.run(
    snap.level,
    snap.hp,
    snap.maxHp,
    snap.exp,
    snap.map,
    snap.channel,
    snap.x,
    snap.y,
    Date.now(),
    accountId,
  );
}

/**
 * The only reader of the saved columns. A row that cannot be trusted — an off-map coordinate, a
 * channel that does not exist, a number that is not a number — is an absent character, never a crash.
 */
export function loadCharacter(_store: Db, accountId: number): CharacterSnapshot | undefined {
  try {
    const row = statements().characterSummary.get(accountId);
    if (!row) return undefined;
    const { level, hp, maxHp, exp, channel, x, y } = row;
    if (![level, hp, maxHp, exp, channel, x, y].every(Number.isFinite)) return undefined;
    if (channel < 1 || channel > MAX_CHANNELS) return undefined;
    if (x < 0 || x > MAIN_WORLD.width || y < 0 || y > MAIN_WORLD.height) return undefined;
    return { level, hp, maxHp, exp, map: row.map, channel, x, y };
  } catch {
    return undefined;
  }
}
