import crypto from 'node:crypto';
import express from 'express';
import {
  LOOK_INVALID,
  NAME_TAKEN,
  isLook,
  normalizeCharacterName,
  normalizeHandle,
  validateCharacterName,
  validateHandle,
  validatePassword,
} from '@slopstory/shared';
import { passwordHash, passwordVerify } from './passwords';
import { statements, type SessionAccountRow } from './store';
import { allow } from './throttle';

const COOKIE = 'slop_session';
const MAX_AGE = 2_592_000; // 30 days
const UNKNOWN_ACCOUNT = 'We could not find that account';
const tooMany = (seconds: number): string =>
  `Too many attempts. You can try again in ${seconds} seconds.`;
const TOKEN_BYTES = 32;

// Same work for a handle that does not exist as for one that does, so timing cannot enumerate names.
const DUMMY_HASH = passwordHash('decoy-password');

function parseCookies(header: string | null | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const pair of (header ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0) cookies[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  return cookies;
}

/**
 * The signed-in identity behind a raw `Cookie` header value — the handle the pill wears plus the
 * character the world calls them by. A guest, a stale cookie and an account without a character row
 * all answer the empty triple: nobody is refused for a cookie problem.
 */
export function identityFromCookie(header: string | null | undefined): {
  handle: string;
  name: string;
  look: string;
} {
  const empty = { handle: '', name: '', look: '' };
  const token = parseCookies(header)[COOKIE];
  if (!token) return empty;
  const account = statements().handleByToken.get(tokenHash(token));
  if (!account) return empty;
  const character = statements().characterByAccount.get(account.id);
  return { handle: account.handle, name: character?.name ?? '', look: character?.look ?? '' };
}

function sessionCookie(token: string, maxAge = MAX_AGE): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

const tokenHash = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function credentials(req: express.Request): {
  handle: string;
  password: string;
  refusal: string | null;
} {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawHandle = text(body.handle);
  const password = text(body.password);
  return {
    handle: normalizeHandle(rawHandle),
    password,
    refusal: validateHandle(rawHandle) ?? validatePassword(password),
  };
}

export function createAuthRouter(): express.Router {
  const router = express.Router();
  router.use(express.json());

  router.post('/register', async (req, res) => {
    const { handle, password, refusal } = credentials(req);
    if (refusal) {
      res.status(400).json({ error: refusal });
      return;
    }
    const gate = allow(req.ip ?? 'unknown');
    if (!gate.allowed) {
      res.status(429).json({
        error: tooMany(gate.retryAfterSeconds),
        retryAfterSeconds: gate.retryAfterSeconds,
      });
      return;
    }
    const st = statements();
    const now = Date.now();
    const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
    try {
      const inserted = st.insertAccount.run(handle, await passwordHash(password), now);
      st.insertSession.run(tokenHash(token), Number(inserted.lastInsertRowid), now);
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
      res.status(409).json({ error: NAME_TAKEN });
      return;
    }
    res.setHeader('Set-Cookie', sessionCookie(token)).status(201).json({ handle });
  });

  router.post('/login', async (req, res) => {
    const { handle, password, refusal } = credentials(req);
    if (refusal) {
      res.status(400).json({ error: refusal });
      return;
    }
    const gate = allow(req.ip ?? 'unknown');
    if (!gate.allowed) {
      res.status(429).json({
        error: tooMany(gate.retryAfterSeconds),
        retryAfterSeconds: gate.retryAfterSeconds,
      });
      return;
    }
    const row = statements().accountByHandle.get(handle);
    const ok = await passwordVerify(password, row?.pass_hash ?? (await DUMMY_HASH));
    if (!row || !ok) {
      res.status(401).json({ error: UNKNOWN_ACCOUNT });
      return;
    }
    const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
    statements().insertSession.run(tokenHash(token), row.id, Date.now());
    res.setHeader('Set-Cookie', sessionCookie(token)).status(200).json({ handle: row.handle });
  });

  router.post('/logout', (req, res) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) statements().deleteSession.run(tokenHash(token));
    res.setHeader('Set-Cookie', sessionCookie('', 0)).status(204).end();
  });

  router.get('/me', (req, res) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    const row = token ? statements().handleByToken.get(tokenHash(token)) : undefined;
    if (!row) {
      res.status(401).json({});
      return;
    }
    res.status(200).json({ handle: row.handle });
  });

  return router;
}

function accountOf(req: express.Request): SessionAccountRow | undefined {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  return token ? statements().handleByToken.get(tokenHash(token)) : undefined;
}

export function createCharacterRouter(): express.Router {
  const router = express.Router();
  router.use(express.json());

  router.get('/', (req, res) => {
    const account = accountOf(req);
    if (!account) {
      res.status(401).json({});
      return;
    }
    const character = statements().characterByAccount.get(account.id);
    if (!character) {
      // 404 is a real state, not a failure: it is what puts the gate on the Create screen.
      res.status(404).json({});
      return;
    }
    res.status(200).json({ name: character.name, look: character.look });
  });

  router.post('/', (req, res) => {
    const account = accountOf(req);
    if (!account) {
      res.status(401).json({});
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = text(body.name);
    const refusal = validateCharacterName(name);
    if (refusal) {
      res.status(400).json({ error: refusal });
      return;
    }
    const look = text(body.look);
    if (!isLook(look)) {
      res.status(400).json({ error: LOOK_INVALID });
      return;
    }
    const gate = allow(req.ip ?? 'unknown');
    if (!gate.allowed) {
      res.status(429).json({
        error: tooMany(gate.retryAfterSeconds),
        retryAfterSeconds: gate.retryAfterSeconds,
      });
      return;
    }
    const stored = normalizeCharacterName(name);
    try {
      statements().insertCharacter.run(account.id, stored, look, Date.now());
    } catch (err) {
      const code = (err as { code?: string }).code;
      // PRIMARYKEY is an account that already holds its one character — the same refusal.
      if (code !== 'SQLITE_CONSTRAINT_UNIQUE' && code !== 'SQLITE_CONSTRAINT_PRIMARYKEY') throw err;
      res.status(409).json({ error: NAME_TAKEN });
      return;
    }
    res.status(201).json({ name: stored, look });
  });

  return router;
}
