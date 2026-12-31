import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AUTOSAVE_MS, MAIN_WORLD, baseMaxHp } from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// The cookie joins and the socket teardown below ride `ws`, the socket the SDK hands the transport
// (the same swap reap.test.ts and identity.test.ts make).
delete (globalThis as { WebSocket?: unknown }).WebSocket;
const { Client } = await import('@colyseus/sdk');
import type { Room } from '@colyseus/sdk';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, probe: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(20);
  }
}

/** The store the booted child opens; set BEFORE startTestServer, which copies process.env. */
async function boot(dbPath: string): Promise<TestServer> {
  process.env.DB_PATH = dbPath;
  return startTestServer();
}

const json = { 'content-type': 'application/json' };

function post(base: string, route: string, body: unknown, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = { ...json };
  if (cookie) headers.cookie = cookie;
  return fetch(`${base}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

function get(base: string, route: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  return fetch(`${base}${route}`, { headers });
}

const held = (token: string): string => `slop_session=${token}`;

const tokenHash = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

const PASSWORD = 'longenough';

async function register(base: string, handle: string): Promise<string> {
  const res = await post(base, '/auth/register', { handle, password: PASSWORD });
  expect(res.status).toBe(201);
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`register handed back no session cookie for ${handle}`);
  return held(token);
}

const create = (base: string, name: string, look: string, cookie: string): Promise<Response> =>
  post(base, '/character', { name, look }, cookie);

interface Seat {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  level: number;
  exp: number;
}

const seatOf = (room: Room): Seat | undefined =>
  room.state?.players?.get(room.sessionId) as Seat | undefined;

interface Frame {
  moveX: number;
  jump: boolean;
  up: boolean;
  down: boolean;
  attack: boolean;
}

/** The authority.test.ts idiom: real frames with moveX = 1 until the seat has clearly travelled. */
async function walkRight(room: Room, past: number): Promise<void> {
  const input = room.input<Frame>({ mode: 'reliable' });
  const deadline = Date.now() + 20_000;
  while ((seatOf(room)?.x ?? -1) < past && Date.now() < deadline) {
    Object.assign(input.data, { moveX: 1, jump: false, up: false, down: false, attack: false });
    input.send();
    await wait(30);
  }
  expect(seatOf(room)!.x, 'the server never moved this seat').toBeGreaterThanOrEqual(past);
}

interface Socket {
  terminate?: () => void;
}

function socketOf(room: Room): Socket {
  const socket = (room as unknown as { connection: { transport: { ws?: Socket } } }).connection
    .transport.ws;
  if (!socket) throw new Error('client has no ws socket to kill');
  return socket;
}

/** One mkdtemp dir for the file; each case's DB lives inside it. */
let dir: string;
let file: string;
let server: TestServer | undefined;
let base: string;
const joined: Room[] = [];

/** Sequential boots only — this box never holds two servers at once. */
async function serve(dbPath: string): Promise<void> {
  await server?.stop();
  server = await boot(dbPath);
  base = BASE_URL(server.port);
}

async function joinSignedIn(cookie: string, channel?: number): Promise<Room> {
  const client = new Client(base, { headers: { cookie } });
  const room = await client.joinOrCreate('map', channel === undefined ? {} : { channel });
  joined.push(room);
  await until('the seat to be seated', () => !!seatOf(room));
  return room;
}

/** Harness-side row reads/writes: the same file, opened directly (the way character.test.ts does). */
function withDb<T>(run: (db: Database.Database) => T, which: () => string = () => file): T {
  const db = new Database(which());
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const savedRow = (handle: string, dbFile = file): Record<string, number | string> | undefined =>
  withDb(
    (db) =>
      db
        .prepare<[string], Record<string, number | string>>(
          `SELECT c.* FROM characters c JOIN accounts a ON a.id = c.account_id WHERE a.handle = ?`,
        )
        .get(handle),
    () => dbFile,
  );

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-saves-'));
  file = path.join(dir, 'saves.db');
}, 30_000);

afterAll(async () => {
  await Promise.allSettled(joined.map((room) => room.leave(true)));
  await server?.stop(); // always: a stray tsx holding a port OOM-kills the sandbox
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('character saves', () => {
  it('brings the same character back over the real socket after a full server restart', async () => {
    await serve(file);
    const cookie = await register(base, 'rosie');
    expect((await create(base, 'Rosalina', 'Hollow', cookie)).status).toBe(201);

    const first = await joinSignedIn(cookie, 2);
    expect(first.state.channel).toBe(2);
    const started = seatOf(first)!.x;
    await walkRight(first, started + 120);
    expect(seatOf(first)!.x).toBeGreaterThan(started);
    await first.leave(true);

    // the row the leave just wrote is the promise the restart must keep (poll: the write rides the close event)
    await until('the leave to write the row', () => Number(savedRow('rosie')?.channel) === 2);
    const row = savedRow('rosie')!;

    await serve(file); // stop, then boot a second server on the same file
    const second = await joinSignedIn(cookie, 2);
    expect(second.state.channel).toBe(2);
    const back = seatOf(second)!;
    // the wire carries float32, so the place is compared at the precision the wire can actually speak
    expect(back.x).toBeCloseTo(Number(row.x), 2);
    expect(back.y).toBeCloseTo(Number(row.y), 2);
    expect(back.level).toBe(Number(row.level));
    expect(back.hp).toBe(Number(row.hp));
    expect(back.maxHp).toBe(Number(row.max_hp));
    expect(back.exp).toBe(Number(row.exp));
    await second.leave(true);
  }, 60_000);

  it('writes on a clean leave, on a hard disconnect, and on the idle tick', async () => {
    const cookie = await register(base, 'tardy');
    expect((await create(base, 'Timekeeper', 'Ash', cookie)).status).toBe(201);

    const created = Number(savedRow('tardy')!.saved_at);
    expect(created).toBeGreaterThan(0);

    // a clean leave moves the stamp
    const clean = await joinSignedIn(cookie);
    await wait(100); // let a few ticks run so the leave write is not a same-millisecond echo
    await clean.leave(true);
    const left = Number(savedRow('tardy')!.saved_at);
    expect(left).toBeGreaterThan(created);

    // a hard disconnect — the socket dies without a goodbye, the way a killed tab's does
    const doomed = await joinSignedIn(cookie);
    await wait(100);
    socketOf(doomed).terminate!();
    await until(
      'the hard disconnect to move the stamp',
      () => Number(savedRow('tardy')!.saved_at) > left,
    );

    // and an idle seat is written again by the existing tick alone, within AUTOSAVE_MS plus a grace of ticks
    const before = Number(savedRow('tardy')!.saved_at);
    const idle = await joinSignedIn(cookie);
    await until(
      'the idle autosave to write',
      () => Number(savedRow('tardy')!.saved_at) > before,
      AUTOSAVE_MS + 2_000,
    );
    await idle.leave(true);
  }, 60_000);

  it('POST /auth/save answers 204 and refuses every lying body without writing', async () => {
    const cookie = await register(base, 'clerk');
    expect((await create(base, 'Ledger', 'Vesper', cookie)).status).toBe(201);
    const untouched = savedRow('clerk')!;
    const validBody = {
      level: 2,
      hp: 30,
      maxHp: baseMaxHp(),
      exp: 100,
      map: MAIN_WORLD.name,
      channel: 1,
      x: 500,
      y: 300,
    };

    const noCookie = await post(base, '/auth/save', validBody);
    expect(noCookie.status).toBe(401);
    expect(await noCookie.json()).toEqual({});
    expect(savedRow('clerk')).toEqual(untouched);

    const saved = await post(base, '/auth/save', validBody, cookie);
    expect(saved.status).toBe(204);
    const written = savedRow('clerk')!;
    expect(Number(written.level)).toBe(2);
    expect(Number(written.hp)).toBe(30);
    expect(Number(written.exp)).toBe(100);
    expect(Number(written.x)).toBe(500);
    expect(Number(written.y)).toBe(300);
    expect(Number(written.saved_at)).toBeGreaterThan(Number(untouched.saved_at));

    // each refusal leaves the row byte-identical, saved_at included — valid apart from the one lie
    const settled = savedRow('clerk')!;
    const refusals: Record<string, unknown>[] = [
      { ...validBody, channel: 999 },
      { ...validBody, x: MAIN_WORLD.width + 500 },
      { ...validBody, level: 'three' },
    ];
    for (const body of refusals) {
      const refused = await post(base, '/auth/save', body, cookie);
      expect(refused.status).toBe(400);
      expect(typeof (await refused.json()).error).toBe('string');
      expect(savedRow('clerk')).toEqual(settled);
    }
  }, 30_000);

  it('GET /character answers with exactly the nine Continue fields', async () => {
    const cookie = await register(base, 'exhibit');
    expect((await create(base, 'Vitrine', 'Hollow', cookie)).status).toBe(201);

    const res = await get(base, '/character', cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: 'Vitrine',
      look: 'Hollow',
      level: 1,
      hp: baseMaxHp(),
      maxHp: baseMaxHp(),
      exp: 0,
      map: MAIN_WORLD.name,
      channel: 1,
      savedAt: expect.any(Number),
    });
  }, 30_000);

  it('treats a corrupt row as an absent character — the seat spawns like a guest and nothing throws', async () => {
    const cookie = await register(base, 'braced');
    expect((await create(base, 'Brace', 'Ash', cookie)).status).toBe(201);

    for (const [column, value] of [
      ['channel', 999],
      ['x', MAIN_WORLD.width + 500],
    ] as [string, number][]) {
      withDb((db) => {
        db.prepare(
          `UPDATE characters SET ${column} = ? WHERE account_id = (SELECT id FROM accounts WHERE handle = 'braced')`,
        ).run(value);
      });
      const room = await joinSignedIn(cookie);
      const seat = seatOf(room)!;
      // the seat is alone, so the guest's offset is 40 * 0: exactly the spawn the guest gets
      expect(room.state.players.size).toBe(1);
      expect(seat.x).toBeCloseTo(MAIN_WORLD.spawn.x, 2);
      expect(seat.y).toBeCloseTo(MAIN_WORLD.spawn.y, 2);
      await room.leave(true);
    }
  }, 30_000);

  it('writes nothing for a guest', async () => {
    const count = (table: string): number =>
      withDb(
        (db) =>
          (
            db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).all()[0] ?? {
              n: -1,
            }
          ).n,
      );
    const beforeAccounts = count('accounts');
    const beforeCharacters = count('characters');

    const guest = await joinSignedIn('slop_session=definitely-not-a-session');
    await walkRight(guest, seatOf(guest)!.x + 80);
    await guest.leave(true);

    const refused = await post(base, '/auth/save', {
      level: 2,
      hp: 30,
      maxHp: baseMaxHp(),
      exp: 100,
      map: MAIN_WORLD.name,
      channel: 1,
      x: 500,
      y: 300,
    });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({});

    expect(count('accounts')).toBe(beforeAccounts);
    expect(count('characters')).toBe(beforeCharacters);
  }, 30_000);

  it('adds the columns to a pre-existing four-character-column table', async () => {
    // the shipped schema, written here by hand: CREATE TABLE IF NOT EXISTS must not be relied on to grow it
    const oldFile = path.join(dir, 'old.db');
    withDb(
      (db) => {
        db.exec(`
        CREATE TABLE accounts(id INTEGER PRIMARY KEY, handle TEXT NOT NULL UNIQUE,
          pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL,
          created_at INTEGER NOT NULL);
        CREATE TABLE characters(account_id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
          look TEXT NOT NULL, created_at INTEGER NOT NULL);
      `);
        const now = Date.now();
        db.prepare('INSERT INTO accounts(handle, pass_hash, created_at) VALUES(?, ?, ?)').run(
          'oldtimer',
          'not-a-real-hash',
          now,
        );
        const id = Number(
          db.prepare<[], { id: number }>('SELECT id AS id FROM accounts').get()!.id,
        );
        db.prepare(
          'INSERT INTO characters(account_id, name, look, created_at) VALUES(?, ?, ?, ?)',
        ).run(id, 'Relic', 'Hollow', now);
        db.prepare('INSERT INTO sessions(token_hash, account_id, created_at) VALUES(?, ?, ?)').run(
          tokenHash('veteran-token'),
          id,
          now,
        );
      },
      () => oldFile,
    );

    await serve(oldFile);
    const res = await get(base, '/character', held('veteran-token'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe('Relic');
    expect(body.look).toBe('Hollow');

    const columns = withDb(
      (db) => db.pragma('table_info(characters)') as { name: string; dflt_value: unknown }[],
      () => oldFile,
    );
    const added = Object.fromEntries(columns.map((c) => [c.name, c]));
    for (const column of ['level', 'hp', 'max_hp', 'exp', 'map', 'channel', 'x', 'y', 'saved_at'])
      expect(added[column], column).toBeDefined();

    const relic = savedRow('oldtimer', oldFile)!;
    expect(Number(relic.level)).toBe(1);
    expect(Number(relic.exp)).toBe(0);
    expect(Number(relic.hp)).toBe(baseMaxHp());
    expect(Number(relic.max_hp)).toBe(baseMaxHp());
    expect(relic.map).toBe(MAIN_WORLD.name);
    expect(Number(relic.channel)).toBe(1);
    expect(Number(relic.x)).toBe(MAIN_WORLD.spawn.x);
    expect(Number(relic.y)).toBe(MAIN_WORLD.spawn.y);
  }, 60_000);

  it('keeps the world running when the autosave throws', async () => {
    await serve(file);
    const cookie = await register(base, 'stalwart');
    expect((await create(base, 'Bulwark', 'Ash', cookie)).status).toBe(201);

    const room = await joinSignedIn(cookie);
    withDb((db) => db.exec('DROP TABLE characters')); // harness-forced: the disk's failure, not the code's

    const input = room.input<Frame>({ mode: 'reliable' });
    const mobX = (): number | undefined => {
      let x: number | undefined;
      (room.state.monsters as { forEach(cb: (mob: { x: number }) => void): void }).forEach(
        (mob) => (x = mob.x),
      );
      return x;
    };
    const watch = mobX();
    const started = seatOf(room)!.x;
    const until2 = Date.now() + 2 * AUTOSAVE_MS + 1_500;
    while (Date.now() < until2) {
      Object.assign(input.data, { moveX: 1, jump: false, up: false, down: false, attack: false });
      input.send();
      await wait(30);
    }
    expect(seatOf(room)!.x).toBeGreaterThan(started); // the player kept moving
    expect(mobX()).not.toBe(watch); // and the tick kept running — the ambient mob kept patrolling

    // a plain join during that window is still seated
    const late = await new Client(base).joinOrCreate('map');
    joined.push(late);
    await until('the plain join to be seated', () => !!late.state?.players?.get(late.sessionId));
    await late.leave(true);
    socketOf(room).terminate!(); // no clean leave: the save would only throw anyway
  }, 60_000);
});
