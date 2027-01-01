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
import { notifySignIn } from './sessions';
import { statements, type SessionRow } from './store';
import { characterSummary, saveCharacter } from '../saves';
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
 * The ONE cookie-to-account read: the handle the pill wears, the character the world calls them by,
 * the account id the saved numbers are keyed on, and the generation that token was cut at — what a
 * room compares against to learn its seat has been signed out behind its back. A guest, a stale
 * cookie and an account without a character row all answer the empty quintuple — `accountId` 0, so
 * nobody is refused for a cookie problem and no caller resolves a cookie a second way.
 */
export function identityFromCookie(header: string | null | undefined): {
  handle: string;
  name: string;
  look: string;
  accountId: number;
  generation: number;
} {
  const empty = { handle: '', name: '', look: '', accountId: 0, generation: 0 };
  const session = accountOfCookie(header);
  if (!session) return empty;
  const character = statements().characterByAccount.get(session.account_id);
  return {
    handle: session.handle,
    name: character?.name ?? '',
    look: character?.look ?? '',
    accountId: session.account_id,
    generation: session.generation,
  };
}

function sessionCookie(token: string, maxAge = MAX_AGE): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

const tokenHash = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The one mint, shared by register and login: the account moves to a fresh generation and the new
 * token is cut at it, which is what retires every cookie the account held before this sign-in.
 */
function mint(accountId: number): string {
  const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
  const generation = statements().bumpGeneration.get(accountId)?.generation ?? 1;
  statements().insertSession.run(tokenHash(token), accountId, Date.now(), generation);
  // the room holding a tab of this account is the one that has to stop it; the route cannot see sockets
  notifySignIn(accountId, generation);
  return token;
}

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
    const now = Date.now();
    let accountId: number;
    try {
      const inserted = statements().insertAccount.run(handle, await passwordHash(password), now);
      accountId = Number(inserted.lastInsertRowid);
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
      res.status(409).json({ error: NAME_TAKEN });
      return;
    }
    const token = mint(accountId);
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
    const token = mint(row.id);
    res.setHeader('Set-Cookie', sessionCookie(token)).status(200).json({ handle: row.handle });
  });

  /**
   * The kicked tab's one door back: its cookie was retired by definition, so this reads the row by
   * hash REGARDLESS of generation — the only route allowed to — and mints at the account the row
   * itself names, never at one a header invents. A row that does not exist answers as any stranger.
   */
  router.post('/claim', (req, res) => {
    const gate = allow(req.ip ?? 'unknown');
    if (!gate.allowed) {
      res.status(429).json({
        error: tooMany(gate.retryAfterSeconds),
        retryAfterSeconds: gate.retryAfterSeconds,
      });
      return;
    }
    const token = parseCookies(req.headers.cookie)[COOKIE];
    const row = token === undefined ? undefined : statements().sessionByToken.get(tokenHash(token));
    if (!row?.account_id) {
      res.status(401).json({});
      return;
    }
    const fresh = mint(row.account_id);
    res.setHeader('Set-Cookie', sessionCookie(fresh)).status(200).json({ handle: row.handle });
  });

  // The client never holds the save key, so this is the one HTTP door to a row's numbers and it is
  // checked field by field first — the same shape #69's 400 for a bad name took.
  router.post('/save', (req, res) => {
    const account = accountOf(req);
    if (!account) {
      res.status(401).json({});
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const refusal = saveRefusal(body);
    if (refusal) {
      res.status(400).json({ error: refusal });
      return;
    }
    // the refusal above is the validator; these casts only restate what it already accepted
    saveCharacter(account.account_id, {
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
    // a stale or unknown cookie deletes nothing, exactly as it did when there was no row to delete
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token && accountOf(req)) statements().deleteSession.run(tokenHash(token));
    res.setHeader('Set-Cookie', sessionCookie('', 0)).status(204).end();
  });

  router.get('/me', (req, res) => {
    const row = accountOf(req);
    if (!row) {
      res.status(401).json({});
      return;
    }
    res.status(200).json({ handle: row.handle });
  });

  return router;
}

/**
 * The single cookie-to-account read behind every route: a token is live only at its account's current
 * generation, so a retired cookie is answered exactly as one that never existed — no row, nothing.
 */
function accountOfCookie(header: string | null | undefined): SessionRow | undefined {
  const token = parseCookies(header)[COOKIE];
  if (!token) return undefined;
  const row = statements().sessionByToken.get(tokenHash(token));
  return row && row.generation === row.active_generation ? row : undefined;
}

function accountOf(req: express.Request): SessionRow | undefined {
  return accountOfCookie(req.headers.cookie);
}

const NUMBERS_INVALID = 'Level, hp, max HP and EXP must be numbers of 0 or more';
const CHANNEL_INVALID = `Choose one of the ${MAX_CHANNELS} channels`;
const OFF_MAP = 'That place is off the map';
const UNKNOWN_MAP = 'No such world';

const aNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const notNegative = (value: unknown): value is number => aNumber(value) && value >= 0;
const onTheMap = (value: unknown, limit: number): value is number =>
  notNegative(value) && value <= limit;

/** Field by field, so a body that cannot be trusted writes nothing at all. */
function saveRefusal(body: Record<string, unknown>): string | undefined {
  if (body.map !== MAIN_WORLD.name) return UNKNOWN_MAP;
  if (
    !notNegative(body.level) ||
    !notNegative(body.hp) ||
    !notNegative(body.maxHp) ||
    !notNegative(body.exp)
  )
    return NUMBERS_INVALID;
  if (!aNumber(body.channel) || !Number.isInteger(body.channel)) return CHANNEL_INVALID;
  if (body.channel < 1 || body.channel > MAX_CHANNELS) return CHANNEL_INVALID;
  if (!onTheMap(body.x, MAIN_WORLD.width) || !onTheMap(body.y, MAIN_WORLD.height)) return OFF_MAP;
  return undefined;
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
    const character = characterSummary(account.account_id);
    if (!character) {
      // 404 is a real state, not a failure: it is what puts the gate on the Create screen.
      res.status(404).json({});
      return;
    }
    res.status(200).json(character);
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
      statements().insertCharacter.run(account.account_id, stored, look, now, now);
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
