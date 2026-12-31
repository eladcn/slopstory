import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MAIN_WORLD, baseMaxHp } from '@slopstory/shared';

export type Db = Database.Database;
type Statement<Bind extends unknown[], Result = unknown> = Database.Statement<Bind, Result>;

export interface AccountRow {
  id: number;
  handle: string;
  pass_hash: string;
}

export interface CharacterRow {
  name: string;
  look: string;
}

/** What `GET /character` answers for a signed-in account: the nine fields, no coordinates. */
export interface CharacterSummaryRow {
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

/** The numbers a seat is restored with — the columns `saves.ts` alone reads and writes. */
export interface CharacterSeatRow {
  level: number;
  hp: number;
  maxHp: number;
  exp: number;
  map: string;
  channel: number;
  x: number;
  y: number;
}

/**
 * The session behind a token and the generation its account is on. A token is live only while the
 * two agree, so every cookie read carries both — the id is what the character routes key on.
 */
export interface SessionRow {
  account_id: number;
  handle: string;
  generation: number;
  active_generation: number;
}

/** The one generation column, shared by both tables' `CREATE` and their `ALTER`. */
const GENERATION_COLUMN: [string, string] = ['generation', 'generation INTEGER NOT NULL DEFAULT 0'];

/**
 * One list feeds the `CREATE` and the `ALTER`, so the DDL and the column migration cannot drift.
 * The DEFAULT clauses exist for the ALTER: SQLite refuses a NOT NULL column it has no way to fill.
 */
const CHARACTER_COLUMNS: [string, string][] = [
  ['level', 'level INTEGER NOT NULL DEFAULT 1'],
  ['hp', `hp INTEGER NOT NULL DEFAULT ${baseMaxHp()}`],
  ['max_hp', `max_hp INTEGER NOT NULL DEFAULT ${baseMaxHp()}`],
  ['exp', 'exp INTEGER NOT NULL DEFAULT 0'],
  ['map', `map TEXT NOT NULL DEFAULT '${MAIN_WORLD.name}'`],
  ['channel', 'channel INTEGER NOT NULL DEFAULT 1'],
  ['x', `x REAL NOT NULL DEFAULT ${MAIN_WORLD.spawn.x}`],
  ['y', `y REAL NOT NULL DEFAULT ${MAIN_WORLD.spawn.y}`],
  ['saved_at', 'saved_at INTEGER NOT NULL DEFAULT 0'],
];

interface Prepared {
  insertAccount: Statement<[string, string, number]>;
  accountByHandle: Statement<[string], AccountRow>;
  insertSession: Statement<[string, number, number, number]>;
  sessionByToken: Statement<[string], SessionRow>;
  bumpGeneration: Statement<[number], { generation: number }>;
  deleteSession: Statement<[string]>;
  insertCharacter: Statement<[number, string, string, number, number]>;
  characterByAccount: Statement<[number], CharacterRow>;
  deleteCharacterByAccount: Statement<[number]>;
  characterSummary: Statement<[number], CharacterSummaryRow>;
  characterSeat: Statement<[number], CharacterSeatRow>;
  saveCharacter: Statement<
    [number, number, number, number, string, number, number, number, number, number]
  >;
}

// ponytail: one in-process singleton connection — correct for the single container the brief ships,
// the day there is more than one the driver swaps for a server-side database.
let db: Db | undefined;
let prepared: Prepared | undefined;

export function getStore(): Db {
  if (db) return db;
  const file = process.env.DB_PATH ?? '.data/slop.db';
  const parent = path.dirname(file);
  if (file !== ':memory:' && parent !== '.') fs.mkdirSync(parent, { recursive: true });
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  migrate(db);
  prepared = {
    insertAccount: db.prepare(
      'INSERT INTO accounts(handle, pass_hash, created_at) VALUES(?, ?, ?)',
    ),
    accountByHandle: db.prepare<[string], AccountRow>(
      'SELECT id, handle, pass_hash FROM accounts WHERE handle = ?',
    ),
    insertSession: db.prepare(
      'INSERT INTO sessions(token_hash, account_id, created_at, generation) VALUES(?, ?, ?, ?)',
    ),
    // the ONE cookie read: it carries both generations, so staleness is decided in exactly one place
    sessionByToken: db.prepare<[string], SessionRow>(
      `SELECT s.account_id AS account_id, a.handle AS handle, s.generation AS generation,
              a.generation AS active_generation
         FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?`,
    ),
    bumpGeneration: db.prepare<[number], { generation: number }>(
      'UPDATE accounts SET generation = generation + 1 WHERE id = ? RETURNING generation',
    ),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    // the numbers are seeded here, beside the columns that own them: a row is never half a character
    insertCharacter: db.prepare(
      `INSERT INTO characters(
         account_id, name, look, created_at, saved_at,
         level, hp, max_hp, exp, map, channel, x, y)
       VALUES(?, ?, ?, ?, ?,
         1, ${baseMaxHp()}, ${baseMaxHp()}, 0, '${MAIN_WORLD.name}', 1,
         ${MAIN_WORLD.spawn.x}, ${MAIN_WORLD.spawn.y})`,
    ),
    characterByAccount: db.prepare<[number], CharacterRow>(
      'SELECT name, look FROM characters WHERE account_id = ?',
    ),
    deleteCharacterByAccount: db.prepare('DELETE FROM characters WHERE account_id = ?'),
    characterSummary: db.prepare<[number], CharacterSummaryRow>(
      `SELECT name, look, level, hp, max_hp AS maxHp, exp, map, channel, saved_at AS savedAt
         FROM characters WHERE account_id = ?`,
    ),
    characterSeat: db.prepare<[number], CharacterSeatRow>(
      `SELECT level, hp, max_hp AS maxHp, exp, map, channel, x, y
         FROM characters WHERE account_id = ?`,
    ),
    saveCharacter: db.prepare(
      `UPDATE characters SET
         level = ?, hp = ?, max_hp = ?, exp = ?, map = ?, channel = ?, x = ?, y = ?, saved_at = ?
       WHERE account_id = ?`,
    ),
  };
  return db;
}

export function statements(): Prepared {
  getStore();
  if (!prepared) throw new Error('auth store is not open');
  return prepared;
}

export function migrate(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts(
      id INTEGER PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      ${GENERATION_COLUMN[1]}
    );
    CREATE TABLE IF NOT EXISTS sessions(
      token_hash TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      ${GENERATION_COLUMN[1]}
    );
    CREATE TABLE IF NOT EXISTS characters(
      account_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      look TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      ${CHARACTER_COLUMNS.map(([, ddl]) => ddl).join(',\n      ')}
    );
  `);
  addMissingColumns(db, 'characters', CHARACTER_COLUMNS);
  addMissingColumns(db, 'accounts', [GENERATION_COLUMN]);
  addMissingColumns(db, 'sessions', [GENERATION_COLUMN]);
}

/**
 * `CREATE TABLE IF NOT EXISTS` never touches a table that already exists, so a database written
 * before these columns were invented would throw on every query that names one: add what the live
 * file lacks, idempotently.
 */
function addMissingColumns(db: Db, table: string, columns: [string, string][]): void {
  const live = db.pragma(`table_info(${table})`) as { name: string }[];
  const have = new Set(live.map((column) => column.name));
  for (const [name, ddl] of columns) {
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}
