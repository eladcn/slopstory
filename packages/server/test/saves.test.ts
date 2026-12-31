import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  ATTACK_ACTIVE_MS,
  ATTACK_COOLDOWN_MS,
  AUTOSAVE_MS,
  HP_BASE,
  HP_PER_LEVEL,
  MAIN_WORLD,
  MAX_CHANNELS,
  HURT_INVULN_MS,
  MONSTER_RESPAWN_MS,
  PLAYER_W,
  RUN_SPEED,
  TICK_MS,
  TICK_STATS_WINDOW,
  TOUCH_DAMAGE,
  baseMaxHp,
} from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Room } from '@colyseus/sdk';
import type { Db } from '../src/auth/store';
import { MoveInputSchema } from '../src/state';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node's global WebSocket has no hooks and is not the socket a browser's upgrade gets; the cookie
// joins here ride `ws`, the same one the SDK hands the transport (see identity.test.ts).
delete (globalThis as { WebSocket?: unknown }).WebSocket;
const { Client } = await import('@colyseus/sdk');

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = 'longenough';
const MOB_ID = `${MAIN_WORLD.monsters[0]!.kind}-0`;
const GROUND_Y = MAIN_WORLD.spawn.y;
const SPAWN_X = MAIN_WORLD.spawn.x;
// at this x the mob's patrol (900..1500) cannot reach a seat, so no touch moves a number under an assert
const OFF_PATROL_X = 700;
const STAND_OFF = 12;
const BAND = 18;
const BACK_OFF = 12;
// one swing plus its cooldown, so every press is a press and never a hold (precedent: combat.test.ts)
const SWING_TICKS = Math.ceil((ATTACK_ACTIVE_MS + ATTACK_COOLDOWN_MS) / TICK_MS) + 2;
// the slack allowed between the last wire read and the row the room wrote: one tick of travel
const ONE_TICK_PX = (RUN_SPEED * TICK_MS) / 1000 + 1;
const AUTOSAVE_SLACK_MS = 3000;

async function until(what: string, probe: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(20);
  }
}

const dirs: string[] = [];
const servers: TestServer[] = [];

function dbFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-saves-'));
  dirs.push(dir);
  return path.join(dir, name);
}

/** One SIGKILL per child: a second stop on a dead child is a promise that never comes back. */
const stopped = new Set<TestServer>();
async function shut(server: TestServer): Promise<void> {
  if (stopped.has(server)) return;
  stopped.add(server);
  await Promise.race([server.stop().catch(() => undefined), wait(3000)]);
}

/** startTestServer copies process.env, so the file is named before the boot, never passed to it. */
async function bootOn(file: string): Promise<TestServer> {
  process.env.DB_PATH = file;
  const server = await startTestServer();
  servers.push(server);
  return server;
}

/**
 * The harness's own hand on the file the child has open. getStore() caches the first file it is
 * given, so the module is re-imported with DB_PATH pointed at this describe's own database.
 */
async function harness(file: string): Promise<Db> {
  process.env.DB_PATH = file;
  await vi.resetModules();
  const store = await import('../src/auth/store');
  return store.getStore();
}

const json = { 'content-type': 'application/json' };
const held = (token: string): string => `slop_session=${token}`;

async function register(base: string, handle: string): Promise<string> {
  const res = await fetch(`${base}/auth/register`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ handle, password: PASSWORD }),
  });
  expect(res.status, `register ${handle}`).toBe(201);
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`register handed back no session cookie for ${handle}`);
  return held(token);
}

async function nameCharacter(
  base: string,
  name: string,
  look: string,
  cookie: string,
): Promise<void> {
  const res = await fetch(`${base}/character`, {
    method: 'POST',
    headers: { ...json, cookie },
    body: JSON.stringify({ name, look }),
  });
  expect(res.status, `create ${name}`).toBe(201);
}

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

/** Every column of the row, read whole so a refused body can be compared against itself. */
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

function rowByName(db: Db, name: string): Row {
  const row = db.prepare<[string], Row>('SELECT * FROM characters WHERE name = ?').get(name);
  if (!row) throw new Error(`no characters row named ${name}`);
  return row;
}

/** The row without the one column the tick writes on its own clock. */
function rowWithoutSavedAt(db: Db, name: string): Partial<Row> {
  const row: Partial<Row> = { ...rowByName(db, name) };
  delete row.saved_at;
  return row;
}

function rowsWritten(db: Db): number {
  return db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM characters').get()!.n;
}

async function waitForSavedAt(db: Db, name: string, laterThan: number, ms: number): Promise<Row> {
  await until(
    `a save of ${name} later than ${laterThan}`,
    () => rowByName(db, name).saved_at > laterThan,
    ms,
  );
  return rowByName(db, name);
}

interface Seat {
  x: number;
  y: number;
  vx: number;
  facing: number;
  level: number;
  hp: number;
  maxHp: number;
  exp: number;
  anim: string;
}

interface Mob {
  x: number;
  y: number;
  hp: number;
}

interface MobMap {
  get(id: string): Mob | undefined;
  has(id: string): boolean;
}

const seatOf = (room: Room): Seat | undefined =>
  room.state?.players?.get(room.sessionId) as Seat | undefined;

function live(room: Room): Seat {
  const seat = seatOf(room);
  if (!seat) throw new Error('this seat was never taken');
  return seat;
}

const mobsOf = (room: Room): MobMap | undefined => room.state?.monsters as MobMap | undefined;

const mobOf = (room: Room): Mob | undefined => mobsOf(room)?.get(MOB_ID);

const channelOf = (room: Room): number => (room.state as { channel: number }).channel;

const joined: Room[] = [];

async function joinWith(base: string, cookie?: string): Promise<Room> {
  const client = cookie ? new Client(base, { headers: { cookie } }) : new Client(base);
  const room = await client.joinOrCreate('map');
  joined.push(room);
  await until(`${cookie ? 'a signed-in' : 'a guest'} join to be seated`, () => !!seatOf(room));
  return room;
}

async function leave(...rooms: Room[]): Promise<void> {
  await Promise.allSettled(
    rooms.map(async (room) => {
      // race it: a seat whose server was killed cannot answer, and the teardown must still finish
      await Promise.race([room.leave(true).catch(() => undefined), wait(500)]);
    }),
  );
}

interface WireInput {
  moveX: number;
  jump: boolean;
  up: boolean;
  down: boolean;
  attack: boolean;
}

/** Hold keys through the declared input channel until released — the way a held key sends frames. */
function holdInput(
  room: Room,
  get: () => { moveX: -1 | 0 | 1; jump: boolean; attack: boolean },
): () => void {
  const input = room.input<WireInput>({ mode: 'reliable' });
  const send = (frame: { moveX: number; jump: boolean; attack: boolean }): void => {
    input.data.moveX = frame.moveX;
    input.data.jump = frame.jump;
    input.data.up = false;
    input.data.down = false;
    input.data.attack = frame.attack;
    input.send();
  };
  const timer = setInterval(() => send(get()), TICK_MS);
  return () => {
    clearInterval(timer);
    send({ moveX: 0, jump: false, attack: false });
  };
}

const walkTo = (room: Room, direction: -1 | 1): (() => void) =>
  holdInput(room, () => ({ moveX: direction, jump: false, attack: false }));

/** Wait until the released body stops moving, then hand back its numbers as one frozen copy. */
async function atRest(room: Room, ms = 8000): Promise<Seat> {
  const deadline = Date.now() + ms;
  let previous = { ...live(room) };
  for (;;) {
    await wait(120);
    const now = { ...live(room) };
    if (now.x === previous.x && now.y === previous.y) return now;
    previous = now;
    if (Date.now() > deadline) throw new Error('the seat never came to rest');
  }
}

/** Walk away from the patrol and stop, so nothing touches the seat under a later assertion. */
async function standOffPatrol(room: Room): Promise<Seat> {
  const release = walkTo(room, -1);
  try {
    await until('the seat to walk clear of the patrol', () => live(room).x < OFF_PATROL_X, 20_000);
  } finally {
    release();
  }
  return atRest(room);
}

/** Gap, in pixels, between the player's leading body edge and the near edge of the mob. */
function gapAhead(p: Seat, m: Mob): { toRight: boolean; gap: number } {
  const toRight = m.x >= p.x;
  return { toRight, gap: toRight ? m.x - (p.x + PLAYER_W) : p.x - (m.x + PLAYER_W) };
}

/** Walk so the mob ends up stood off in front of you, facing it; the swing itself is the room's. */
function nextMove(p: Seat, m: Mob): { moveX: -1 | 0 | 1; inBand: boolean } {
  const { toRight, gap } = gapAhead(p, m);
  const facingMob = toRight ? p.facing >= 0 : p.facing < 0;
  if (facingMob && gap >= STAND_OFF && gap < STAND_OFF + BAND) return { moveX: 0, inBand: true };
  // too close, or in the band but looking the wrong way: give room, then come back in facing it
  if (gap < STAND_OFF + (facingMob ? 0 : BACK_OFF))
    return { moveX: toRight ? -1 : 1, inBand: false };
  return { moveX: toRight ? 1 : -1, inBand: false };
}

/** Walk into the mob until its body overlaps yours, so the touch pass lands a hit. */
function chaseTheMob(room: Room): () => void {
  return holdInput(room, () => {
    const self = seatOf(room);
    const m = mobOf(room);
    if (!self || !m || self.hp === 0) return { moveX: 0 as const, jump: false, attack: false };
    const d = m.x - self.x;
    return {
      moveX: (Math.abs(d) < 8 ? 0 : d > 0 ? 1 : -1) as -1 | 0 | 1,
      jump: false,
      attack: false,
    };
  });
}

/** Swing until the mob's hp leaves `fromHp`: stand off in the band, press, wait out the cooldown. */
async function pressUntilDamage(room: Room, fromHp: number, ms = 40_000): Promise<void> {
  const input = room.input<WireInput>({ mode: 'reliable' });
  const started = Date.now();
  let sincePress = SWING_TICKS;
  while (mobOf(room)?.hp === fromHp) {
    if (Date.now() - started > ms) throw new Error(`never landed a hit on a mob at hp ${fromHp}`);
    const m = mobOf(room);
    if (!m) return;
    const move = nextMove(live(room), m);
    const attack = move.inBand && sincePress >= SWING_TICKS;
    sincePress = attack ? 0 : sincePress + 1;
    input.data.moveX = move.moveX;
    input.data.jump = false;
    input.data.up = false;
    input.data.down = false;
    input.data.attack = attack;
    input.send();
    await wait(TICK_MS);
  }
}

/** Press until the mob is gone from the wire — the room's own shape of a kill. */
async function fellMob(room: Room): Promise<void> {
  for (;;) {
    const m = mobOf(room);
    if (!m) break;
    const before = m.hp;
    await pressUntilDamage(room, before);
    await until(
      'the hit to reach the wire',
      () => {
        const now = mobOf(room);
        return !now || now.hp !== before;
      },
      5000,
    );
  }
  await until('the kill to clear the wire', () => mobsOf(room)?.has(MOB_ID) === false, 5000);
}

async function walkTheMobAgain(room: Room): Promise<void> {
  await until(
    'the mob to walk its patrol again',
    () => mobsOf(room)?.has(MOB_ID) === true,
    MONSTER_RESPAWN_MS + 10_000,
  );
}

/** Let the body come out of the mob's body, then wait for its hp to stop moving. */
async function breakContact(room: Room): Promise<number> {
  const self = live(room);
  const mob = mobOf(room);
  const away: -1 | 1 = mob && mob.x < self.x ? 1 : -1;
  const release = walkTo(room, away);
  try {
    const deadline = Date.now() + 8000;
    let previous = live(room).hp;
    let stableSince = Date.now();
    for (;;) {
      await wait(100);
      const hp = live(room).hp;
      if (hp !== previous) {
        previous = hp;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= HURT_INVULN_MS + 300) return hp;
      if (Date.now() > deadline) throw new Error('hp never stopped moving');
    }
  } finally {
    release();
  }
}

/** Take exactly one touch: walk into the mob, and back out of its body the moment one lands. */
async function takeOneTouch(room: Room, fromHp: number): Promise<number> {
  const release = chaseTheMob(room);
  try {
    await until('a touch to land', () => live(room).hp < fromHp, 40_000);
  } finally {
    release();
  }
  const hp = await breakContact(room);
  expect(hp, 'more than one touch was taken').toBe(fromHp - TOUCH_DAMAGE);
  return hp;
}

interface SaveBody {
  level: number;
  hp: number;
  maxHp: number;
  exp: number;
  map: string;
  channel: number;
  x: number;
  y: number;
}

const saveBody = (over: Partial<SaveBody> = {}): SaveBody => ({
  level: 3,
  hp: 41,
  maxHp: HP_BASE + HP_PER_LEVEL * 2,
  exp: 12,
  map: MAIN_WORLD.name,
  channel: 2,
  x: 1500,
  y: GROUND_Y,
  ...over,
});

describe('a restart on the same file', () => {
  const file = dbFile('restart.db');
  let db: Db;

  beforeAll(async () => {
    await bootOn(file);
    db = await harness(file);
  }, 60_000);

  it('brings the same numbers and the same place back over the real socket', async () => {
    const first = servers[0]!;
    const base = BASE_URL(first.port);
    const cookie = await register(base, 'persist');
    await nameCharacter(base, 'Stayclose', 'Vesper', cookie);

    const room = await joinWith(base, cookie);
    expect([live(room).x, live(room).y]).toEqual([SPAWN_X, GROUND_Y]); // what a fresh seat takes

    // walk off spawn, so "the same place" cannot mean the spawn point
    const out = walkTo(room, 1);
    try {
      await until('the seat to walk off spawn', () => live(room).x > SPAWN_X + 60, 20_000);
    } finally {
      out();
    }

    // every number asserted below moves through the room's own mechanics, never through a write
    await takeOneTouch(room, baseMaxHp());
    await fellMob(room);
    expect([live(room).level, live(room).maxHp]).toEqual([2, HP_BASE + HP_PER_LEVEL]);

    await standOffPatrol(room); // the 8 s the mob is gone is the time it takes to get clear of it
    await walkTheMobAgain(room);
    await takeOneTouch(room, HP_BASE + HP_PER_LEVEL);
    await fellMob(room);

    const back = walkTo(room, -1); // away from the patrol again, and stay there
    try {
      await until(
        'the seat to walk clear of the patrol',
        () => live(room).x < OFF_PATROL_X,
        20_000,
      );
    } finally {
      back();
    }
    const wire = await atRest(room);
    const written = await waitForSavedAt(
      db,
      'Stayclose',
      rowByName(db, 'Stayclose').saved_at,
      15_000,
    );

    // the vacuity guard: none of these is what a seat that had never played would have
    expect(written.x, 'the seat never left spawn').not.toBe(SPAWN_X);
    expect(written.exp, 'no EXP was ever earned').not.toBe(0);
    expect(written.max_hp, 'max HP never changed').not.toBe(baseMaxHp());
    expect(written.hp, 'hp was never spent').toBeLessThan(written.max_hp);
    expect([written.level, written.channel, written.y]).toEqual([2, 1, GROUND_Y]);
    console.log(
      `[saves] moved before the restart: x ${SPAWN_X}->${written.x} exp 0->${written.exp} ` +
        `maxHp ${baseMaxHp()}->${written.max_hp} hp ${written.max_hp}->${written.hp} ` +
        `level 1->${written.level}; the wire still read x=${wire.x} exp=${wire.exp} ` +
        `hp=${wire.hp} maxHp=${wire.maxHp} level=${wire.level}`,
    );

    await shut(first); // SIGKILL: nothing was flushed on the way out; the file is all there is

    const second = await bootOn(file);
    const rejoined = await joinWith(BASE_URL(second.port), cookie);
    const restored = live(rejoined);
    // the wire carries x as a float32, so the seat comes back at the stored number's closest wire value
    expect(restored.x, 'not the place the row holds').toBeCloseTo(written.x, 3);
    expect(restored.y, 'not the place the row holds').toBeCloseTo(written.y, 3);
    expect([restored.level, restored.hp, restored.maxHp, restored.exp]).toEqual([
      written.level,
      written.hp,
      written.max_hp,
      written.exp,
    ]);
    expect(channelOf(rejoined)).toBe(written.channel);
    await leave(rejoined);
    await shut(second);
  }, 240_000);
});

describe('the save path', () => {
  const file = dbFile('saves.db');
  let base: string;
  let db: Db;
  let cookie: string;

  beforeAll(async () => {
    const server = await bootOn(file);
    base = BASE_URL(server.port);
    db = await harness(file);
    cookie = await register(base, 'keeper');
    await nameCharacter(base, 'Abide', 'Hollow', cookie);
  }, 60_000);

  it('writes the last tick on a clean leave and moves saved_at', async () => {
    const wrote = rowByName(db, 'Abide').saved_at;
    const room = await joinWith(base, cookie);
    let rest: Seat;
    try {
      rest = await standOffPatrol(room);
    } finally {
      await leave(room);
    }
    const saved = await waitForSavedAt(db, 'Abide', wrote, 10_000);
    expect(Math.abs(saved.x - rest.x), 'the leave wrote a different place').toBeLessThanOrEqual(
      ONE_TICK_PX,
    );
    expect(saved.y).toBe(rest.y);
    expect([saved.level, saved.max_hp, saved.exp, saved.map, saved.channel]).toEqual([
      rest.level,
      rest.maxHp,
      rest.exp,
      MAIN_WORLD.name,
      1,
    ]);
    expect(saved.hp).toBe(rest.hp);
  }, 60_000);

  it('writes too when the socket is closed without leaving', async () => {
    const wrote = rowByName(db, 'Abide').saved_at;
    // the closing tab's own copy of the state stops updating the moment its socket goes, so a second
    // tab is the one that proves the seat left the room (precedent: reap.test.ts)
    const witness = await joinWith(base);
    const room = await joinWith(base, cookie);
    let rest: Seat;
    try {
      rest = await standOffPatrol(room);
      await until(
        'the witness to see the seat',
        () => witness.state?.players?.has(room.sessionId) === true,
        10_000,
      );
      // no leave frame at all: the tab is closed and the transport is torn down under the SDK
      const socket = (room as unknown as { connection: { transport: { ws?: { close(): void } } } })
        .connection.transport.ws;
      expect(socket, 'no ws socket to close').toBeDefined();
      socket!.close();
      await until(
        'the closed seat to leave the room',
        () => witness.state?.players?.has(room.sessionId) === false,
        10_000,
      );
    } finally {
      await leave(room, witness);
    }
    const saved = await waitForSavedAt(db, 'Abide', wrote, 10_000);
    expect(
      Math.abs(saved.x - rest.x),
      'the hard close wrote a different place',
    ).toBeLessThanOrEqual(ONE_TICK_PX);
    expect(saved.y).toBe(rest.y);
  }, 60_000);

  it('writes an idle seat again within AUTOSAVE_MS of the last write', async () => {
    const room = await joinWith(base, cookie);
    try {
      await standOffPatrol(room);
      // the cadence is between two writes, so a slow start cannot be mistaken for the interval
      const first = await waitForSavedAt(
        db,
        'Abide',
        rowByName(db, 'Abide').saved_at,
        AUTOSAVE_MS + AUTOSAVE_SLACK_MS,
      );
      const again = await waitForSavedAt(
        db,
        'Abide',
        first.saved_at,
        AUTOSAVE_MS + AUTOSAVE_SLACK_MS,
      );
      const gap = again.saved_at - first.saved_at;
      console.log(
        `[saves] idle seat rewritten ${gap}ms after the previous write (AUTOSAVE_MS=${AUTOSAVE_MS})`,
      );
      expect(gap, 'an idle seat went unwritten for longer than AUTOSAVE_MS').toBeLessThanOrEqual(
        AUTOSAVE_MS + AUTOSAVE_SLACK_MS,
      );
    } finally {
      await leave(room);
    }
  }, 60_000);

  it('answers 204 for a valid body, writes it, and leaves the player in the room they joined', async () => {
    const body = saveBody();
    expect((await post(base, '/auth/save', body, cookie)).status).toBe(204);
    const saved = rowByName(db, 'Abide');
    expect([
      saved.level,
      saved.hp,
      saved.max_hp,
      saved.exp,
      saved.map,
      saved.channel,
      saved.x,
      saved.y,
    ]).toEqual([body.level, body.hp, body.maxHp, body.exp, body.map, body.channel, body.x, body.y]);

    // the row's channel is what a save wrote; THIS room is the seat, so nobody is relocated
    const room = await joinWith(base, cookie);
    try {
      expect(channelOf(room)).toBe(1);
      expect(live(room).x).toBe(body.x);
      expect(live(room).level).toBe(body.level);
    } finally {
      await leave(room);
    }
  }, 60_000);

  it('answers 401 with nothing written when there is no session', async () => {
    const before = { ...rowByName(db, 'Abide') };
    const res = await post(base, '/auth/save', saveBody());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({});
    expect({ ...rowByName(db, 'Abide') }).toEqual(before); // every column, whole
  });

  it('refuses a body it cannot trust with the row unchanged, column for column', async () => {
    expect((await post(base, '/auth/save', saveBody(), cookie)).status).toBe(204);

    const refusals: [string, Partial<SaveBody> | null][] = [
      ['a channel that does not exist', { channel: 999 }],
      ['a channel below the first', { channel: 0 }],
      ['an x off the map', { x: MAIN_WORLD.width + 1 }],
      ['a y off the map', { y: MAIN_WORLD.height + 1 }],
      ['a level that is not a number', { level: 'twelve' as unknown as number }],
      ['an hp below zero', { hp: -1 }],
      ['a map that is not the world', { map: 'Nowhere Glade' }],
      ['no fields at all', null],
    ];
    for (const [what, over] of refusals) {
      const before = { ...rowByName(db, 'Abide') };
      const res = await post(base, '/auth/save', over ? saveBody(over) : {}, cookie);
      expect(res.status, what).toBe(400);
      const body = (await res.json()) as { error?: unknown };
      expect(typeof body.error, what).toBe('string');
      expect({ ...rowByName(db, 'Abide') }, what).toEqual(before);
    }
  });

  it('answers the nine saved fields on GET /character', async () => {
    const body = saveBody({ level: 4, hp: 30, maxHp: 84, exp: 7, channel: 3, x: 1200 });
    expect((await post(base, '/auth/save', body, cookie)).status).toBe(204);

    const res = await get(base, '/character', cookie);
    expect(res.status).toBe(200);
    const sent = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual([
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
    expect(sent).toEqual({
      name: 'Abide',
      look: 'Hollow',
      level: body.level,
      hp: body.hp,
      maxHp: body.maxHp,
      exp: body.exp,
      map: body.map,
      channel: body.channel,
      savedAt: rowByName(db, 'Abide').saved_at,
    });
  });

  it('seats a corrupt row at spawn, exactly as a guest is seated, and keeps the server up', async () => {
    const cookie = await register(base, 'rook');
    await nameCharacter(base, 'Rookery', 'Ash', cookie);
    const staged = saveBody({
      level: 3,
      hp: 41,
      maxHp: 84,
      exp: 12,
      channel: 1,
      x: SPAWN_X + 300,
    });
    expect((await post(base, '/auth/save', staged, cookie)).status).toBe(204);

    const guest = await joinWith(base);
    const guestSeat = { ...live(guest) };
    expect([guestSeat.x, guestSeat.y]).toEqual([SPAWN_X, GROUND_Y]);
    await leave(guest);

    // the row really is read: a standing row places the body, so "at spawn" below is not a tautology
    const restored = await joinWith(base, cookie);
    expect(live(restored).x).toBe(staged.x);
    expect(live(restored).level).toBe(staged.level);
    await leave(restored);

    const corruptions: [string, 'channel' | 'x' | 'y', unknown][] = [
      ['a channel outside 1..MAX_CHANNELS', 'channel', 999],
      ['an x off the map', 'x', MAIN_WORLD.width * 3],
      ['a y off the map', 'y', MAIN_WORLD.height * 2],
      ['an x that is not a number', 'x', 'off'],
    ];
    for (const [what, column, value] of corruptions) {
      db.prepare(`UPDATE characters SET ${column} = ? WHERE name = ?`).run(value, 'Rookery');
      expect(rowByName(db, 'Rookery')[column], what).not.toBe(staged[column]);

      const room = await joinWith(base, cookie);
      try {
        const seat = live(room);
        expect([seat.x, seat.y], what).toEqual([SPAWN_X, GROUND_Y]);
        expect([seat.x, seat.y], what).toEqual([guestSeat.x, guestSeat.y]);
        expect(seat.level, what).toBe(1); // an absent character, never a half-restored one
        // and nothing threw: the socket still ticks under staged input
        const release = walkTo(room, 1);
        try {
          await until('the corrupt seat to be movable', () => live(room).x > SPAWN_X + 20, 10_000);
        } finally {
          release();
        }
      } finally {
        await leave(room);
      }
      const alive = await get(base, '/channels');
      expect(alive.status, what).toBe(200);
      expect(Array.isArray(await alive.json()), what).toBe(true);

      // restage the good row for the next corruption
      expect((await post(base, '/auth/save', staged, cookie)).status).toBe(204);
    }
  }, 60_000);

  it('writes nothing for a guest that plays, moves and closes its tab', async () => {
    const before = rowsWritten(db);
    const room = await joinWith(base);
    try {
      const release = walkTo(room, 1);
      try {
        await until('the guest to walk', () => live(room).x > SPAWN_X + 60, 20_000);
      } finally {
        release();
      }
      expect(live(room).level).toBe(1); // it levelled nothing
      expect(live(room).exp).toBe(0);
    } finally {
      await leave(room);
    }
    expect(rowsWritten(db)).toBe(before);

    // and a guest's save is refused outright: no row is invented for a session that does not exist
    const refused = await post(base, '/auth/save', saveBody());
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({});
    expect(rowsWritten(db)).toBe(before);
  }, 60_000);

  it('carries five fields on the wire and buys nothing with a frame that names the saved numbers', async () => {
    const declared = Object.getOwnPropertyNames(Object.getPrototypeOf(new MoveInputSchema()))
      .filter((field) => field !== 'constructor')
      .sort();
    expect(declared).toEqual(['attack', 'down', 'jump', 'moveX', 'up']); // five: #38/#39 added attack

    const room = await joinWith(base, cookie);
    try {
      const rest = await standOffPatrol(room);
      const before = rowWithoutSavedAt(db, 'Abide'); // the tick owns that one column

      const input = room.input<WireInput>({ mode: 'reliable' });
      const frame = input.data as unknown as Record<string, unknown>;
      for (let i = 0; i < 12; i++) {
        Object.assign(frame, {
          moveX: 0,
          jump: false,
          up: false,
          down: false,
          attack: false,
          level: 99,
          hp: 1,
          maxHp: 999,
          exp: 99_999,
          x: MAIN_WORLD.width - 1,
          y: 12,
          channel: MAX_CHANNELS,
        });
        expect(frame.level, 'the extra property really rides this frame').toBe(99);
        input.send();
        await wait(40);
      }
      await wait(400);

      expect(rowWithoutSavedAt(db, 'Abide')).toEqual(before);
      const seat = live(room);
      expect([seat.level, seat.hp, seat.maxHp, seat.exp, seat.x, seat.y]).toEqual([
        rest.level,
        rest.hp,
        rest.maxHp,
        rest.exp,
        rest.x,
        rest.y,
      ]);
      expect(channelOf(room)).toBe(1);
    } finally {
      await leave(room);
    }
  }, 60_000);

  it('returns a body that died with its tab open to spawn whole, and keeps the row reading hp 0', async () => {
    const cookie = await register(base, 'returned');
    await nameCharacter(base, 'Returner', 'Vesper', cookie);
    const room = await joinWith(base, cookie);
    expect(mobOf(room), 'no mob on the patrol to die to').toBeDefined();

    // spawn (x 1008) sits inside the patrol's 900..1500, so the dying is taken at the patrol's left
    // bound: the touches drag the mob well right of spawn, and nothing re-touches the body on the way back
    await until(
      'the mob to reach the patrol left bound',
      () => {
        const m = mobOf(room);
        return !!m && m.x <= 915;
      },
      30_000,
    );
    const chase = chaseTheMob(room);
    try {
      await until('the mob to kill the seat', () => live(room).hp === 0, 40_000);
    } finally {
      chase();
    }
    expect(live(room).anim, 'the wire never read the body as dead').toBe('dead');
    const wrote = rowByName(db, 'Returner').saved_at;

    await leave(room); // the tab closes on the corpse

    const written = await waitForSavedAt(db, 'Returner', wrote, 10_000);
    expect(written.hp, 'the death was never persisted at the leave').toBe(0);
    expect(written.x, 'the body died on the spawn seat, so this case would prove nothing').not.toBe(
      SPAWN_X,
    );

    const back = await joinWith(base, cookie);
    try {
      const seat = { ...live(back) };
      expect(seat.maxHp, 'a returned body has no max hp').toBeGreaterThan(0);
      expect(seat.hp, 'the body came back standing at zero hp').toBe(seat.maxHp);
      expect(seat.anim, 'the body came back a corpse').not.toBe('dead');
      expect(
        Math.abs(seat.x - SPAWN_X),
        'the body came back where the row lay, not at spawn',
      ).toBeLessThan(PLAYER_W);
      expect(seat.y).toBe(GROUND_Y);
      const rest = await standOffPatrol(back); // clear of the band before any number is trusted
      expect(rest.x, 'the returned body never walked').toBeLessThan(seat.x);
      expect(rest.hp, 'the returned body was touched before it left the patrol').toBe(rest.maxHp);
    } finally {
      await leave(back);
    }

    // a guest reads no row, so its death is still the room's own respawn clock — and it stays unwritten
    const rows = rowsWritten(db);
    const guest = await joinWith(base);
    try {
      const hunt = chaseTheMob(guest);
      try {
        await until('the mob to kill the guest', () => live(guest).hp === 0, 40_000);
      } finally {
        hunt();
      }
      await until(
        'the guest to stand whole at spawn again',
        () => {
          const g = live(guest);
          return g.hp === g.maxHp && g.anim !== 'dead' && Math.abs(g.x - SPAWN_X) < PLAYER_W;
        },
        15_000,
      );
    } finally {
      await leave(guest);
    }
    expect(rowsWritten(db), 'a row was written for a guest').toBe(rows);
  }, 180_000);
});

describe('a save that throws', () => {
  const file = dbFile('broken.db');
  let base: string;
  let db: Db;

  beforeAll(async () => {
    const server = await bootOn(file);
    base = BASE_URL(server.port);
    db = await harness(file);
  }, 60_000);

  it('keeps the tick running, the seats joinable and the server answering', async () => {
    const cookie = await register(base, 'sturdy');
    await nameCharacter(base, 'Unbroken', 'Ember', cookie);
    const room = await joinWith(base, cookie);
    expect(mobOf(room), 'no mob to read the tick off').toBeDefined();

    db.exec('DROP TABLE characters'); // every save, and every read of a saved row, throws from here on

    // parked out of the patrol, so nothing touches the seat while the failing saves pile up
    const rest = await standOffPatrol(room);

    // the room has to outlive two full autosave windows of writes that all throw: the mob's patrol is
    // the tick's own heartbeat, so a tick that died on a save takes the mob's x down with it
    let walked = 0;
    let last = mobOf(room)!.x;
    let frozen = 0;
    const watchedFor = Date.now() + 2 * AUTOSAVE_MS + 3000;
    while (Date.now() < watchedFor) {
      await wait(250);
      const mob = mobOf(room);
      expect(mob, 'the mob left the wire').toBeDefined();
      if (mob!.x !== last) {
        last = mob!.x;
        frozen = 0;
        walked++;
      } else if (++frozen >= 4) throw new Error('the tick stopped walking the mob');
    }
    console.log(
      `[saves] tick walked the mob ${walked} times over ${AUTOSAVE_MS * 2 + 3000}ms of failing saves`,
    );
    expect(walked).toBeGreaterThan(20);

    const release = walkTo(room, 1);
    try {
      // and the seat is still a seat: its input is still applied
      await until('the seat to still answer input', () => live(room).x > rest.x + 40, 10_000);
      // a second player still joins — signed-in, so the gone table is on its join path too
      const late = await register(base, 'later');
      const joiner = await joinWith(base, late);
      expect(live(joiner).x - SPAWN_X).toBeLessThanOrEqual(80); // seated at spawn, stagger included
      await leave(joiner);
      // and the tick is still the tick: its window republishes the live roster
      await until(
        'the tick stats to count the seat',
        () => (room.state as { stats?: { playerCount?: number } }).stats?.playerCount === 1,
        TICK_STATS_WINDOW * TICK_MS + 8000,
      );
      const alive = await get(base, '/auth/me', cookie);
      expect(alive.status).toBe(200);
      expect(await alive.json()).toEqual({ handle: 'sturdy' });
    } finally {
      release();
      await leave(room);
    }
  }, 60_000);
});

describe('a database from before the saved columns', () => {
  const file = dbFile('old.db');

  it('adds what the live file lacks and keeps the row that was already there', async () => {
    // the shipped four-column table, exactly as #69 wrote it: IF NOT EXISTS alone leaves it untouched
    const raw = new Database(file);
    raw.exec(`
      CREATE TABLE characters(
        account_id INTEGER PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        look TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO characters(account_id, name, look, created_at) VALUES(7, 'Oldtimer', 'Ember', 1234);
    `);
    expect(
      (raw.pragma('table_info(characters)') as { name: string }[]).map((column) => column.name),
    ).toEqual(['account_id', 'name', 'look', 'created_at']);
    raw.close();

    const { migrate } = await import('../src/auth/store');
    const db = new Database(file);
    migrate(db);
    migrate(db); // idempotent: the second pass adds nothing and throws nothing

    expect((db.pragma('table_info(characters)') as { name: string }[]).map((c) => c.name)).toEqual([
      'account_id',
      'name',
      'look',
      'created_at',
      'level',
      'hp',
      'max_hp',
      'exp',
      'map',
      'channel',
      'x',
      'y',
      'saved_at',
    ]);
    expect(
      db
        .prepare<[], Omit<Row, 'account_id'>>(
          'SELECT name, look, created_at, saved_at, level, hp, max_hp, exp, map, channel, x, y FROM characters',
        )
        .get(),
    ).toEqual({
      name: 'Oldtimer', // the row survived the migration
      look: 'Ember',
      created_at: 1234,
      level: 1,
      hp: baseMaxHp(),
      max_hp: baseMaxHp(),
      exp: 0,
      map: MAIN_WORLD.name,
      channel: 1,
      x: MAIN_WORLD.spawn.x,
      y: MAIN_WORLD.spawn.y,
      saved_at: 0,
    });
    db.close();
  });
});

afterAll(async () => {
  await leave(...joined);
  for (const server of servers) await shut(server);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
