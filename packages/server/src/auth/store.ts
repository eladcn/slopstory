import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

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

/** The account behind a session cookie — the id is what the character routes resolve against. */
export interface SessionAccountRow {
  id: number;
  handle: string;
}

interface Prepared {
  insertAccount: Statement<[string, string, number]>;
  accountByHandle: Statement<[string], AccountRow>;
  insertSession: Statement<[string, number, number]>;
  handleByToken: Statement<[string], SessionAccountRow>;
  deleteSession: Statement<[string]>;
  insertCharacter: Statement<[number, string, string, number]>;
  characterByAccount: Statement<[number], CharacterRow>;
  deleteCharacterByAccount: Statement<[number]>;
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
      'INSERT INTO sessions(token_hash, account_id, created_at) VALUES(?, ?, ?)',
    ),
    handleByToken: db.prepare<[string], SessionAccountRow>(
      'SELECT a.id AS id, a.handle AS handle FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?',
    ),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    insertCharacter: db.prepare(
      'INSERT INTO characters(account_id, name, look, created_at) VALUES(?, ?, ?, ?)',
    ),
    characterByAccount: db.prepare<[number], CharacterRow>(
      'SELECT name, look FROM characters WHERE account_id = ?',
    ),
    deleteCharacterByAccount: db.prepare('DELETE FROM characters WHERE account_id = ?'),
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
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions(
      token_hash TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS characters(
      account_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      look TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
}
