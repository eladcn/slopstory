import { MAIN_WORLD, MAX_CHANNELS } from '@slopstory/shared';
import { statements } from './auth/store';

/** The numbers a seat comes back with; everything else about the row is the routes' business. */
export interface SaveSnapshot {
  level: number;
  hp: number;
  maxHp: number;
  exp: number;
  map: string;
  channel: number;
  x: number;
  y: number;
}

/** What the world tells a signed-in tab about its character — the nine fields of `GET /character`. */
export interface CharacterSummary {
  name: string;
  look: string;
  level: number;
  hp: number;
  maxHp: number;
  exp: number;
  map: string;
  channel: number;
  savedAt: number;
}

/** The only writer of the saved columns. Synchronous better-sqlite3, so the tick can call it inline. */
export function saveCharacter(accountId: number, snapshot: SaveSnapshot): void {
  statements().saveCharacter.run(
    snapshot.level,
    snapshot.hp,
    snapshot.maxHp,
    snapshot.exp,
    snapshot.map,
    snapshot.channel,
    snapshot.x,
    snapshot.y,
    Date.now(),
    accountId,
  );
}

/**
 * The only reader of the saved columns behind a seat. A row that cannot be placed on the map — a
 * channel that does not exist, a coordinate off it, a number that is not a number — is an absent
 * character, never a crash: the join goes to spawn exactly as a guest's does.
 */
export function loadCharacter(accountId: number): SaveSnapshot | undefined {
  const row = seatRow(accountId);
  if (!row) return undefined;
  const { level, hp, maxHp, exp, channel, x, y } = row;
  if (![level, hp, maxHp, exp, channel, x, y].every(Number.isFinite)) return undefined;
  if (channel < 1 || channel > MAX_CHANNELS) return undefined;
  if (x < 0 || x > MAIN_WORLD.width || y < 0 || y > MAIN_WORLD.height) return undefined;
  return row;
}

/** The one read behind `GET /character`. */
export function characterSummary(accountId: number): CharacterSummary | undefined {
  return statements().characterSummary.get(accountId);
}

// a row the database cannot answer at all — a broken file, a table that is gone — is also an absent
// character: the seat goes to spawn and the join stands
function seatRow(accountId: number): SaveSnapshot | undefined {
  try {
    return statements().characterSeat.get(accountId);
  } catch {
    return undefined;
  }
}
