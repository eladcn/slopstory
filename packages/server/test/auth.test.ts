import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { HANDLE_INVALID, MAIN_WORLD, PASSWORD_WEAK } from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

function issuedToken(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  const match = /slop_session=([^;]*)/.exec(raw);
  const token = match?.[1];
  if (!token) throw new Error(`no slop_session in set-cookie: ${raw}`);
  return token;
}

describe('session', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('registers, remembers the visitor, and forgets them on logout', async () => {
    const res = await post(base, '/auth/register', { handle: 'pilgrim', password: 'longenough' });
    expect(res.status).toBe(201);
    const raw = res.headers.get('set-cookie') ?? '';
    expect(raw).toContain('slop_session=');
    expect(raw).toContain('HttpOnly');
    expect(raw).toContain('SameSite=Lax');
    expect(raw).toContain('Path=/');

    const cookie = held(issuedToken(res));
    const me = await get(base, '/auth/me', cookie);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ handle: 'pilgrim' });

    expect((await post(base, '/auth/logout', {}, cookie)).status).toBe(204);
    const after = await get(base, '/auth/me', cookie);
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual({});
  });

  it('logs a known handle in, and answers the same for a wrong password or no such account', async () => {
    const ok = await post(base, '/auth/login', { handle: 'pilgrim', password: 'longenough' });
    expect(ok.status).toBe(200);
    const me = await get(base, '/auth/me', held(issuedToken(ok)));
    expect(me.status).toBe(200);

    const wrong = await post(base, '/auth/login', { handle: 'pilgrim', password: 'wrongenough' });
    const absent = await post(base, '/auth/login', { handle: 'nobody', password: 'longenough' });
    expect(wrong.status).toBe(401);
    expect(absent.status).toBe(401);
    expect(await wrong.json()).toEqual(await absent.json());
  });
});

describe('duplicate handle', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('answers 409 for `pip`, `Pip ` and the exact duplicate, and stores one account', async () => {
    const first = await post(base, '/auth/register', { handle: 'pip', password: 'longenough' });
    expect(first.status).toBe(201);

    for (const handle of ['Pip ', 'pip', 'PIP']) {
      const again = await post(base, '/auth/register', { handle, password: 'longenough' });
      expect(again.status).toBe(409);
      expect(await again.text()).toBe('{"error":"That name is taken"}');
    }

    // exactly one row: the name is still taken and it still logs in
    const dup = await post(base, '/auth/register', { handle: 'pip', password: 'otherpassword' });
    expect(dup.status).toBe(409);
    const login = await post(base, '/auth/login', { handle: 'PiP', password: 'longenough' });
    expect(login.status).toBe(200);
  });
});

describe('validation', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('refuses a bad handle and a short password with the shared copy', async () => {
    const badHandle = await post(base, '/auth/register', {
      handle: 'pi x',
      password: 'longenough',
    });
    expect(badHandle.status).toBe(400);
    expect(await badHandle.json()).toEqual({ error: HANDLE_INVALID });

    const short = await post(base, '/auth/register', { handle: 'goodname', password: 'sh0rt' });
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({ error: PASSWORD_WEAK });

    const badLogin = await post(base, '/auth/login', { handle: '-', password: 'longenough' });
    expect(badLogin.status).toBe(400);
    expect(await badLogin.json()).toEqual({ error: HANDLE_INVALID });
  });
});

describe('stored secrets', () => {
  const PASSWORD = 'correct horse battery staple';
  let dir: string;
  let file: string;
  let server: TestServer;
  let token = '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-auth-'));
    file = path.join(dir, 'accounts.db');
    server = await boot(file);
    const res = await post(BASE_URL(server.port), '/auth/register', {
      handle: 'stored',
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    token = issuedToken(res);
    const me = await get(BASE_URL(server.port), '/auth/me', held(token));
    expect(me.status).toBe(200);
    await server.stop();
    await wait(200); // let the killed writer's WAL land on disk before reading it back
  }, 60_000);

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stores an scrypt hash and no token or password a reader could use', () => {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const row = db
        .prepare<[string], { handle: string; pass_hash: string }>(
          'SELECT handle, pass_hash FROM accounts WHERE handle = ?',
        )
        .get('stored');
      expect(row?.handle).toBe('stored');
      expect(row?.pass_hash.startsWith('scrypt$')).toBe(true);
      expect(JSON.stringify(row)).not.toContain(PASSWORD);
      expect(JSON.stringify(row)).not.toContain(PASSWORD.replace(/ /g, ''));

      const sessions = db
        .prepare<[], { token_hash: string }>('SELECT token_hash FROM sessions')
        .all();
      expect(sessions.length).toBe(1);
      // a session row holds a hash of the token, never the token the browser was handed
      const dump = JSON.stringify(sessions);
      expect(dump).not.toContain(PASSWORD);
      expect(dump).not.toContain(token);
      expect(/^[0-9a-f]{64}$/.test(sessions[0]?.token_hash ?? '')).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe('throttle', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('lets ten attempts through and answers the eleventh and twelfth with 429 before the database', async () => {
    const taken = { handle: 'burst', password: 'longenough' };
    const opened = await post(base, '/auth/register', taken);
    expect(opened.status).toBe(201);

    for (let attempt = 0; attempt < 9; attempt++) {
      const miss = await post(base, '/auth/login', { handle: 'nobody', password: 'longenough' });
      expect(miss.status).toBe(401);
    }

    // the eleventh and twelfth: this input is a duplicate handle, so pre-throttle it would be 409
    const waits: number[] = [];
    for (const handle of ['burst', 'Burst ']) {
      const throttled = await post(base, '/auth/register', { handle, password: 'longenough' });
      expect(throttled.status).toBe(429);
      const body = (await throttled.json()) as { error?: unknown; retryAfterSeconds?: unknown };
      expect(body.error).toMatch(/^Too many attempts\. You can try again in \d+ seconds\.$/);
      expect(Number.isInteger(body.retryAfterSeconds)).toBe(true);
      expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(body.retryAfterSeconds).toBeLessThanOrEqual(60);
      waits.push(body.retryAfterSeconds as number);
    }
    // one window, so the wait only ever counts down; equal to the second would ride a ceil boundary
    const [first, second] = waits as [number, number];
    expect(second).toBeLessThanOrEqual(first);
    expect(first - second).toBeLessThanOrEqual(1);
  });
});

const PASSWORD = 'longenough';
const SAVE_BODY = {
  level: 3,
  hp: 5,
  maxHp: 40,
  exp: 100,
  map: MAIN_WORLD.name,
  channel: 1,
  x: 120,
  y: 120,
};

async function register(base: string, handle: string): Promise<string> {
  const res = await post(base, '/auth/register', { handle, password: PASSWORD });
  expect(res.status, `register ${handle}`).toBe(201);
  return held(issuedToken(res));
}

/** A fresh sign-in for a handle already in this database: it retires every cookie issued before it. */
async function signIn(base: string, handle: string): Promise<string> {
  const res = await post(base, '/auth/login', { handle, password: PASSWORD });
  expect(res.status, `login ${handle}`).toBe(200);
  return held(issuedToken(res));
}

/** Every column of the row, read whole so a refused write can be compared against itself. */
interface Row {
  account_id: number;
  name: string;
  look: string;
  created_at: number;
  saved_at: number;
  level: number;
  hp: number;
  max_hp: number;
  exp: number;
  map: string;
  channel: number;
  x: number;
  y: number;
}

function readRows<T>(file: string, sql: string, bind?: unknown): T[] {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return (bind === undefined ? db.prepare(sql).all() : db.prepare(sql).all(bind)) as T[];
  } finally {
    db.close();
  }
}

function rowByName(file: string, name: string): Row {
  const row = readRows<Row>(file, 'SELECT * FROM characters WHERE name = ?', name)[0];
  if (!row) throw new Error(`no characters row named ${name}`);
  return row;
}

function tempFile(name: string): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-one-session-'));
  return { dir, file: path.join(dir, name) };
}

describe('one session per account', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  // criteria 1 and 3's read half
  it('retires the first cookie on both read paths when the account signs in again', async () => {
    const first = await register(base, 'solo');
    expect((await post(base, '/character', { name: 'Solo', look: 'Hollow' }, first)).status).toBe(
      201,
    );

    const second = await signIn(base, 'solo');

    const staleMe = await get(base, '/auth/me', first);
    expect(staleMe.status).toBe(401);
    expect(await staleMe.text()).toBe('{}');

    const liveMe = await get(base, '/auth/me', second);
    expect(liveMe.status).toBe(200);
    expect(await liveMe.json()).toEqual({ handle: 'solo' });

    const staleCharacter = await get(base, '/character', first);
    expect(staleCharacter.status).toBe(401);
    expect(await staleCharacter.text()).toBe('{}');

    const liveCharacter = await get(base, '/character', second);
    expect(liveCharacter.status).toBe(200);
    expect(((await liveCharacter.json()) as { name: string }).name).toBe('Solo');
  });

  // criterion 2
  it('keeps the same browser working and loses only the token its previous sign-in held', async () => {
    await register(base, 'browser');
    const first = await signIn(base, 'browser');
    const second = await signIn(base, 'browser');
    const third = await signIn(base, 'browser');

    // each sign-in handed this browser a different token, so the refused ones are named, not guessed
    expect(second).not.toBe(first);
    expect(third).not.toBe(second);
    expect((await get(base, '/auth/me', third)).status).toBe(200);
    expect((await get(base, '/auth/me', second)).status).toBe(401);
    expect((await get(base, '/auth/me', first)).status).toBe(401);
  });
});

describe('a stale cookie writes nothing', () => {
  const NAME = 'Writ';
  let dir: string;
  let file: string;
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    ({ dir, file } = tempFile('stale-writes.db'));
    server = await boot(file);
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // criterion 3's write half
  it('refuses a retired cookie on the save and character routes without touching the row', async () => {
    const stale = await register(base, 'writer');
    expect((await post(base, '/character', { name: NAME, look: 'Ash' }, stale)).status).toBe(201);
    expect((await post(base, '/auth/save', SAVE_BODY, stale)).status).toBe(204);

    const live = await signIn(base, 'writer');
    const before = rowByName(file, NAME);
    expect(before.level).toBe(3); // the save above landed, so "unchanged" below means something

    const refusedSave = await post(base, '/auth/save', { ...SAVE_BODY, level: 9 }, stale);
    expect(refusedSave.status).toBe(401);
    expect(await refusedSave.text()).toBe('{}');

    const refusedCreate = await post(base, '/character', { name: 'Ghost', look: 'Ash' }, stale);
    expect(refusedCreate.status).toBe(401);
    expect(await refusedCreate.text()).toBe('{}');

    expect(rowByName(file, NAME)).toEqual(before);
    expect(readRows(file, 'SELECT * FROM characters')).toHaveLength(1);

    // the live cookie still writes both routes, so the equality above is not a route that never writes
    expect((await post(base, '/auth/save', SAVE_BODY, live)).status).toBe(204);
    expect((await post(base, '/character', { name: 'Ghost', look: 'Ash' }, live)).status).toBe(409);
    expect(rowByName(file, NAME).saved_at).toBeGreaterThan(before.saved_at);
  });
});

describe('a database written before the generation columns', () => {
  const TOKEN = crypto.randomBytes(32).toString('hex');
  let dir: string;
  let file: string;
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    ({ dir, file } = tempFile('legacy.db'));
    // the schema exactly as it shipped before #80: neither table has a generation column
    const db = new Database(file);
    db.exec(`
      CREATE TABLE accounts(
        id INTEGER PRIMARY KEY,
        handle TEXT NOT NULL UNIQUE,
        pass_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE sessions(
        token_hash TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    db.prepare('INSERT INTO accounts(id, handle, pass_hash, created_at) VALUES(1, ?, ?, ?)').run(
      'legacy',
      'scrypt$not-a-real-hash',
      1,
    );
    db.prepare('INSERT INTO sessions(token_hash, account_id, created_at) VALUES(?, 1, ?)').run(
      crypto.createHash('sha256').update(TOKEN).digest('hex'),
      1,
    );
    db.close();
    server = await boot(file);
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // criterion 4: the upgrade boots the old file and logs nobody out
  it('boots, keeps the session it had already issued, and gains both columns at 0', async () => {
    const me = await get(base, '/auth/me', held(TOKEN));
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ handle: 'legacy' });

    for (const table of ['accounts', 'sessions']) {
      const columns = readRows<{ name: string; dflt_value: unknown }>(
        file,
        `PRAGMA table_info(${table})`,
      );
      const generation = columns.find((column) => column.name === 'generation');
      expect(String(generation?.dflt_value), `${table}.generation default`).toBe('0');
    }
    expect(readRows<{ generation: number }>(file, 'SELECT generation FROM accounts')[0]).toEqual({
      generation: 0,
    });
    expect(readRows<{ generation: number }>(file, 'SELECT generation FROM sessions')[0]).toEqual({
      generation: 0,
    });
  });
});

describe('one session does not reach across accounts', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  // criterion 5
  it('leaves the other account working, and the guest path byte-identical', async () => {
    const alice = await register(base, 'alice');
    const bob = await register(base, 'bob');
    const aliceAgain = await signIn(base, 'alice');

    expect((await get(base, '/auth/me', aliceAgain)).status).toBe(200);

    const retired = await get(base, '/auth/me', alice);
    expect(retired.status).toBe(401);
    const retiredBody = await retired.text();

    const untouched = await get(base, '/auth/me', bob);
    expect(untouched.status).toBe(200);
    expect(await untouched.json()).toEqual({ handle: 'bob' });
    expect((await post(base, '/character', { name: 'Bobo', look: 'Ash' }, bob)).status).toBe(201);
    expect((await get(base, '/character', bob)).status).toBe(200);

    const guest = await get(base, '/auth/me');
    expect(guest.status).toBe(401);
    expect(await guest.text()).toBe(retiredBody);
  });
});

describe('logout of a retired cookie', () => {
  let dir: string;
  let file: string;
  let server: TestServer;
  let base: string;

  /** The rows are named by hash, so "deleted nothing" names which row it means. register and
   * signIn hand back the cookie header, so the token is what the store hashed, not that string. */
  const hash = (cookie: string): string =>
    crypto.createHash('sha256').update(cookie.replace('slop_session=', '')).digest('hex');
  const heldTokens = (): string[] =>
    readRows<{ token_hash: string }>(file, 'SELECT token_hash FROM sessions')
      .map((row) => row.token_hash)
      .sort();

  beforeAll(async () => {
    ({ dir, file } = tempFile('logout.db'));
    server = await boot(file);
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // criterion 3's write half at the route that carries it today: a retired cookie logs nobody out
  it('deletes no row for a retired cookie, and still deletes the live one that does', async () => {
    const retired = await register(base, 'leaver');
    const live = await signIn(base, 'leaver');
    expect(heldTokens()).toEqual([hash(retired), hash(live)].sort());

    // a live logout is a logout: without this, "the row survived" below proves nothing
    expect((await post(base, '/auth/logout', {}, retired)).status).toBe(204);
    expect(heldTokens()).toEqual([hash(retired), hash(live)].sort());
    expect((await get(base, '/auth/me', live)).status).toBe(200);

    expect((await post(base, '/auth/logout', {}, live)).status).toBe(204);
    expect(heldTokens()).toEqual([hash(retired)]);
    expect((await get(base, '/auth/me', live)).status).toBe(401);
  });
});
