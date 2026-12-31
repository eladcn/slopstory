import crypto from 'node:crypto';
import express from 'express';
import {
  LOOK_INVALID,
  MAIN_WORLD,
  MAX_CHANNELS,
  NAME_TAKEN,
  isLook,
  normalizeCharacterName,
  normalizeHandle,
  validateCharacterName,
  validateHandle,
  validatePassword,
} from '@slopstory/shared';
import { passwordHash, passwordVerify } from './passwords';
import { getStore, statements, type SessionAccountRow } from './store';
import { saveCharacter } from '../saves';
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
 * The account behind a raw `Cookie` header value — the ONE cookie→account lookup, shared by the
 * HTTP routes and the websocket's `onAuth`. `undefined` is a guest.
 */
export function accountFromCookie(
  header: string | null | undefined,
): SessionAccountRow | undefined {
  const token = parseCookies(header)[COOKIE];
  if (!token) return undefined;
  return statements().handleByToken.get(tokenHash(token));
}

/**
 * The signed-in handle behind a raw `Cookie` header value — the same lookup `/auth/me` runs, off the
 * header string the websocket upgrade carries as well as the HTTP request. `undefined` is a guest.
 */
export function handleFromCookie(header: string | null | undefined): string | undefined {
  return accountFromCookie(header)?.handle;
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

  // The client never holds the save key: this route is the validator, field by field.
  router.post('/save', (req, res) => {
    const account = accountFromCookie(req.headers.cookie);
    if (!account) {
      res.status(401).json({});
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const count = (value: unknown): value is number =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    const point = (value: unknown, limit: number): value is number =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= limit;
    const refusal =
      !count(body.level) || !count(body.exp) || !count(body.maxHp)
        ? 'level, exp and maxHp must be non-negative integers'
        : !point(body.hp, body.maxHp)
          ? 'hp must be a finite number from 0 to maxHp'
          : typeof body.channel !== 'number' ||
              !Number.isInteger(body.channel) ||
              body.channel < 1 ||
              body.channel > MAX_CHANNELS
            ? `channel must be an integer from 1 to ${MAX_CHANNELS}`
            : !point(body.x, MAIN_WORLD.width)
              ? 'x is off the map'
              : !point(body.y, MAIN_WORLD.height)
                ? 'y is off the map'
                : body.map !== MAIN_WORLD.name
                  ? 'unknown map'
                  : undefined;
    if (refusal) {
      res.status(400).json({ error: refusal });
      return;
    }
    // the field-by-field refusal above is the validator; these casts just restate its conclusion
    saveCharacter(getStore(), account.id, {
      level: body.level as number,
      hp: body.hp as number,
      maxHp: body.maxHp as number,
      exp: body.exp as number,
      map: body.map as string,
      channel: body.channel as number,
      x: body.x as number,
      y: body.y as number,
    });
    res.status(204).end();
  });

  router.post('/logout', (req, res) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) statements().deleteSession.run(tokenHash(token));
    res.setHeader('Set-Cookie', sessionCookie('', 0)).status(204).end();
  });

  router.get('/me', (req, res) => {
    const row = accountFromCookie(req.headers.cookie);
    if (!row) {
      res.status(401).json({});
      return;
    }
    res.status(200).json({ handle: row.handle });
  });

  return router;
}

function accountOf(req: express.Request): SessionAccountRow | undefined {
  return accountFromCookie(req.headers.cookie);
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
    const character = statements().characterSummary.get(account.id);
    if (!character) {
      // 404 is a real state, not a failure: it is what puts the gate on the Create screen.
      res.status(404).json({});
      return;
    }
    const { name, look, level, hp, maxHp, exp, map, channel, savedAt } = character;
    res.status(200).json({ name, look, level, hp, maxHp, exp, map, channel, savedAt });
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
      const now = Date.now();
      statements().insertCharacter.run(account.id, stored, look, now, now);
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
