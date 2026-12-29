import crypto from 'node:crypto';
import express from 'express';
import { normalizeHandle, validateHandle, validatePassword } from '@slopstory/shared';
import { passwordHash, passwordVerify } from './passwords';
import { statements } from './store';
import { allow } from './throttle';

const COOKIE = 'slop_session';
const MAX_AGE = 2_592_000; // 30 days
const NAME_TAKEN = 'That name is taken';
const UNKNOWN_ACCOUNT = 'We could not find that account';
const tooMany = (seconds: number): string =>
  `Too many attempts. You can try again in ${seconds} seconds.`;
const TOKEN_BYTES = 32;

// Same work for a handle that does not exist as for one that does, so timing cannot enumerate names.
const DUMMY_HASH = passwordHash('decoy-password');

function parseCookies(req: express.Request): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const pair of (req.headers.cookie ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0) cookies[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  return cookies;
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
    const token = parseCookies(req)[COOKIE];
    if (token) statements().deleteSession.run(tokenHash(token));
    res.setHeader('Set-Cookie', sessionCookie('', 0)).status(204).end();
  });

  router.get('/me', (req, res) => {
    const token = parseCookies(req)[COOKIE];
    const row = token ? statements().handleByToken.get(tokenHash(token)) : undefined;
    if (!row) {
      res.status(401).json({});
      return;
    }
    res.status(200).json({ handle: row.handle });
  });

  return router;
}
