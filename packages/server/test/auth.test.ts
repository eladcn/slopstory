import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { HANDLE_INVALID, PASSWORD_WEAK } from '@slopstory/shared';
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
