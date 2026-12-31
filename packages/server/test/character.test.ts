import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CHARACTER_NAME_INVALID, LOOK_INVALID, MAIN_WORLD, baseMaxHp } from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getStore, statements } from '../src/auth/store';
import { MoveInputSchema } from '../src/state';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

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

/** The nine fields #73 added to the 200 body: the pair the row always had, plus the saved numbers. */
const characterBody = (name: string, look: string): Record<string, unknown> => ({
  name,
  look,
  level: 1,
  hp: baseMaxHp(),
  maxHp: baseMaxHp(),
  exp: 0,
  map: MAIN_WORLD.name,
  channel: 1,
  savedAt: expect.any(Number),
});

function issuedToken(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  const match = /slop_session=([^;]*)/.exec(raw);
  const token = match?.[1];
  if (!token) throw new Error(`no slop_session in set-cookie: ${raw}`);
  return token;
}

async function register(base: string, handle: string): Promise<string> {
  const res = await post(base, '/auth/register', { handle, password: 'longenough' });
  expect(res.status).toBe(201);
  return held(issuedToken(res));
}

const create = (base: string, name: string, look: string, cookie: string): Promise<Response> =>
  post(base, '/character', { name, look }, cookie);

describe('character creation', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('creates a character and reads back the same pair', async () => {
    const cookie = await register(base, 'maker');

    const created = await create(base, 'Pip', 'Hollow', cookie);
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ name: 'Pip', look: 'Hollow' });

    const fetched = await get(base, '/character', cookie);
    expect(fetched.status).toBe(200);
    const body = (await fetched.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'channel',
      'exp',
      'hp',
      'level',
      'look',
      'map',
      'maxHp',
      'name',
      'savedAt',
    ]);
    expect(body).toEqual(characterBody('Pip', 'Hollow'));
  });

  it('refuses a name that is already one, and a second character for the same account', async () => {
    const cookie = held(await registerOf(base, 'maker'));

    for (const name of [' pip ', 'PIP']) {
      const taken = await create(base, name, 'Vesper', cookie);
      expect(taken.status).toBe(409);
      expect(await taken.json()).toEqual({ error: 'That name is taken' });
    }

    // the account already holds its one character: the primary key refuses a fresh name too
    const second = await create(base, 'Ember', 'Ash', cookie);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'That name is taken' });

    // whatever the re-POST sent, nothing changed
    const still = await get(base, '/character', cookie);
    expect(still.status).toBe(200);
    expect(await still.json()).toEqual(characterBody('Pip', 'Hollow'));
  });

  it('refuses a bad name or a bad look with the shared copy', async () => {
    const cookie = held(await registerOf(base, 'maker'));

    const tooShort = await create(base, 'p', 'Hollow', cookie);
    expect(tooShort.status).toBe(400);
    expect(await tooShort.json()).toEqual({ error: CHARACTER_NAME_INVALID });

    const punctuation = await create(base, 'bad!name', 'Hollow', cookie);
    expect(punctuation.status).toBe(400);
    expect(await punctuation.json()).toEqual({ error: CHARACTER_NAME_INVALID });

    const wrongLook = await create(base, 'Pippin', 'Gold', cookie);
    expect(wrongLook.status).toBe(400);
    expect(await wrongLook.json()).toEqual({ error: LOOK_INVALID });
  });

  it('answers 401 without a session and 404 for an account with no character row', async () => {
    const noCookie = await get(base, '/character');
    expect(noCookie.status).toBe(401);
    expect(await noCookie.json()).toEqual({});

    const refused = await post(base, '/character', { name: 'Pip', look: 'Hollow' });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({});

    const cookie = await register(base, 'passerby');
    const gate = await get(base, '/character', cookie);
    expect(gate.status).toBe(404);
    expect(await gate.json()).toEqual({});
  });
});

/** Re-issue a session for a handle already registered in this describe's database. */
async function registerOf(base: string, handle: string): Promise<string> {
  const res = await post(base, '/auth/login', { handle, password: 'longenough' });
  expect(res.status).toBe(200);
  return issuedToken(res);
}

describe('character rows on disk', () => {
  let dir: string;
  let file: string;
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-character-'));
    file = path.join(dir, 'characters.db');
    server = await boot(file);
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const rowsOnDisk = (): { name: string; look: string }[] => {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return db
        .prepare<[], { name: string; look: string }>('SELECT name, look FROM characters')
        .all()
        .sort((a, b) => a.name.localeCompare(b.name));
    } finally {
      db.close();
    }
  };

  it('stores one normalised row per account', async () => {
    const first = await register(base, 'keeper');
    const second = await register(base, 'warden');

    expect((await create(base, '  Pip  ', 'Hollow', first)).status).toBe(201);
    expect((await create(base, ' Ash ', 'Ash', second)).status).toBe(201);

    expect(rowsOnDisk()).toEqual([
      { name: 'Ash', look: 'Ash' },
      { name: 'Pip', look: 'Hollow' },
    ]);
  });

  // A fresh account: its primary key cannot refuse it, so only the UNIQUE name index can answer 409.
  it('refuses a name another account holds, whatever the case or the padding, and writes nothing', async () => {
    const latecomer = await register(base, 'latecomer');

    for (const name of ['PIP', '  pip  ']) {
      const taken = await create(base, name, 'Ember', latecomer);
      expect(taken.status).toBe(409);
      expect(await taken.json()).toEqual({ error: 'That name is taken' });
    }

    expect(rowsOnDisk()).toEqual([
      { name: 'Ash', look: 'Ash' },
      { name: 'Pip', look: 'Hollow' },
    ]);
    expect((await get(base, '/character', latecomer)).status).toBe(404);
  });

  it('answers 404 once the row is gone from the file', async () => {
    const cookie = held(await registerOf(base, 'warden'));
    expect((await get(base, '/character', cookie)).status).toBe(200);

    const harness = getStore(); // same file: DB_PATH was set before this describe booted the server
    const row = harness
      .prepare<[string], { id: number }>('SELECT id AS id FROM accounts WHERE handle = ?')
      .get('warden');
    statements().deleteCharacterByAccount.run(row!.id);

    const gone = await get(base, '/character', cookie);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({});
    expect(rowsOnDisk()).toEqual([{ name: 'Pip', look: 'Hollow' }]);
  });
});

describe('character throttle', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await boot(':memory:');
    base = BASE_URL(server.port);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('lets ten attempts through and answers the eleventh and twelfth with 429', async () => {
    const cookie = await register(base, 'flood'); // attempt 1

    for (let attempt = 0; attempt < 9; attempt++) {
      const res = await create(base, 'Pip', 'Hollow', cookie);
      expect(res.status === 201 || res.status === 409).toBe(true);
      // a GET shares the key but is no attempt: nine of these still leave room for the tenth POST
      expect((await get(base, '/character', cookie)).status).toBe(200);
    }

    const waits: number[] = [];
    for (const name of ['Pip', 'Pip ']) {
      const throttled = await create(base, name, 'Hollow', cookie);
      expect(throttled.status).toBe(429);
      const body = (await throttled.json()) as { error?: unknown; retryAfterSeconds?: unknown };
      expect(body.error).toMatch(/^Too many attempts\. You can try again in \d+ seconds\.$/);
      expect(Number.isInteger(body.retryAfterSeconds)).toBe(true);
      expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(body.retryAfterSeconds).toBeLessThanOrEqual(60);
      waits.push(body.retryAfterSeconds as number);
    }
    const [first, second] = waits as [number, number];
    expect(second).toBeLessThanOrEqual(first);
  });
});

describe('the move wire', () => {
  it('carries no name string — the look and kind fields are task #71', () => {
    expect(Object.keys(Object.getPrototypeOf(new MoveInputSchema())).sort()).toEqual([
      'attack',
      'down',
      'jump',
      'moveX',
      'up',
    ]);
  });
});
