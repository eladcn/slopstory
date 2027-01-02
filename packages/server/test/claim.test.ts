import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

const PASSWORD = 'longenough';
const json = { 'content-type': 'application/json' };

const dirs: string[] = [];
const servers: TestServer[] = [];

function dbFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-claim-'));
  dirs.push(dir);
  return path.join(dir, name);
}

/** startTestServer copies process.env, so the file is named before the boot, never passed to it. */
async function boot(file: string): Promise<TestServer> {
  process.env.DB_PATH = file;
  const server = await startTestServer();
  servers.push(server);
  return server;
}

afterAll(async () => {
  for (const server of servers) await server.stop().catch(() => undefined);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function post(base: string, route: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = { ...json };
  if (cookie) headers.cookie = cookie;
  return fetch(`${base}${route}`, { method: 'POST', headers, body: '{}' });
}

function get(base: string, route: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  return fetch(`${base}${route}`, { headers });
}

const held = (token: string): string => `slop_session=${token}`;
const tokenHash = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

function issuedToken(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  const token = /slop_session=([^;]*)/.exec(raw)?.[1];
  if (!token) throw new Error(`no slop_session in set-cookie: ${raw}`);
  return token;
}

async function register(base: string, handle: string): Promise<string> {
  const res = await fetch(`${base}/auth/register`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ handle, password: PASSWORD }),
  });
  expect(res.status, `register ${handle}`).toBe(201);
  return held(issuedToken(res));
}

/** A sign-in is what retires every cookie the account held, so each one mints a fresh tab cookie. */
async function signIn(base: string, handle: string): Promise<string> {
  const res = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ handle, password: PASSWORD }),
  });
  expect(res.status, `login ${handle}`).toBe(200);
  return held(issuedToken(res));
}

describe('claim from a retired tab', () => {
  let server: TestServer;
  let base: string;
  let file: string;

  it('opens the door for a cookie /auth/me has already retired, and only for a real row', async () => {
    server = await boot((file = dbFile('claim.sqlite')));
    base = BASE_URL(server.port);

    const retired = await register(base, 'claimant'); // held() already wraps the cookie
    const tokenA = retired.slice('slop_session='.length);
    const live = await signIn(base, 'claimant'); // this is what retires the register cookie

    // the retirement is real: the old cookie is answered exactly as a stranger's
    expect((await get(base, '/auth/me', retired)).status).toBe(401);

    const claim = await post(base, '/auth/claim', retired);
    expect(claim.status).toBe(200);
    const tokenC = issuedToken(claim);
    expect(tokenC).not.toBe(tokenA);

    // the claimed cookie is a full session at once, and it retired the tab that had been live
    expect(await (await get(base, '/auth/me', held(tokenC))).json()).toEqual({
      handle: 'claimant',
    });
    expect((await get(base, '/auth/me', live)).status).toBe(401);

    // the row exists at the account's current generation, read off the file the child has open
    const db = new Database(file, { readonly: true, fileMustExist: true });
    const row = db
      .prepare<[string], { generation: number; active: number }>(
        `SELECT s.generation AS generation, a.generation AS active
           FROM sessions s JOIN accounts a ON a.id = s.account_id
          WHERE s.token_hash = ?`,
      )
      .get(tokenHash(tokenC));
    db.close();
    expect(row).toBeDefined();
    expect(row?.generation).toBe(row?.active);
  });

  it('answers every cookie that is not a row with the same 401 as no cookie at all', async () => {
    const stranger = await post(base, '/auth/claim');
    expect(stranger.status).toBe(401);
    expect(await stranger.json()).toEqual({});

    const neverIssued = await post(
      base,
      '/auth/claim',
      held(crypto.randomBytes(32).toString('hex')),
    );
    expect(neverIssued.status).toBe(401);
    expect(await neverIssued.json()).toEqual({});

    const garbage = await post(base, '/auth/claim', 'slop_session=not-a-token');
    expect(garbage.status).toBe(401);
    expect(await garbage.json()).toEqual({});

    const shapeless = await fetch(`${base}/auth/claim`, {
      method: 'POST',
      headers: { ...json, cookie: 'garbage' },
      body: '{}',
    });
    expect(shapeless.status).toBe(401);
  });
});

describe('claim war', () => {
  let server: TestServer;
  let base: string;
  let file: string;

  it('two cookies alternate six clicks and the war terminates', async () => {
    server = await boot((file = dbFile('war.sqlite')));
    base = BASE_URL(server.port);

    let cookieA = await register(base, 'warring');
    let cookieB = await signIn(base, 'warring');

    // each side answers with the cookie its own last click handed back, as a browser would
    for (let click = 0; click < 6; click++) {
      const aSide = click % 2 === 0;
      const res = await post(base, '/auth/claim', aSide ? cookieA : cookieB);
      expect(res.status, `click ${click}`).toBe(200);
      const fresh = held(issuedToken(res));
      if (aSide) cookieA = fresh;
      else cookieB = fresh;
    }

    // the last click is the live one and the other is retired: the war has an ending
    expect((await get(base, '/auth/me', cookieB)).status).toBe(200);
    expect((await get(base, '/auth/me', cookieA)).status).toBe(401);

    // no crash (the server just answered) and no rows stranded: every click left its row behind,
    // register and login included
    const db = new Database(file, { readonly: true, fileMustExist: true });
    const rows = db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM sessions').get()?.n;
    db.close();
    expect(rows).toBe(8);
  });
});
