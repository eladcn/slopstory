import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTOSAVE_MS, KIND_GUEST, MAIN_WORLD, RUN_SPEED, TICK_MS } from '@slopstory/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Room } from '@colyseus/sdk';
import type { Db } from '../src/auth/store';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node's global WebSocket has no hooks and is not the socket a browser's upgrade gets; the cookie
// joins here ride `ws`, the same one the SDK hands the transport (see identity.test.ts).
delete (globalThis as { WebSocket?: unknown }).WebSocket;
const { Client } = await import('@colyseus/sdk');

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = 'longenough';
const SPAWN_X = MAIN_WORLD.spawn.x;
// left of the mob's 900..1500 patrol, so no touch moves a number under an assert
const OFF_PATROL_X = 700;
// a second tab of the same account seated itself at the retired one's place: this is elsewhere
const ELSEWHERE_X = 450;
// one tick of travel: the slack between the last wire read and the row the room wrote
const ONE_TICK_PX = (RUN_SPEED * TICK_MS) / 1000 + 1;
const AUTOSAVE_SLACK_MS = 4000;
// the PRD's own clock for a retired tab's socket
const SECOND_MS = 1000;
// a grace window wide enough to observe rather than race, and one wide enough for an autosave to
// land inside it while the retired socket is still up
const WIDE_GRACE_MS = '8000';
const WIDER_GRACE_MS = '12000';
const KNOB_GRACE_MS = '3000';

async function until(what: string, probe: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(20);
  }
}

const dirs: string[] = [];
const servers: TestServer[] = [];
const joined: Room[] = [];

function dbFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-kick-'));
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
async function boot(file: string, env: Record<string, string> = {}): Promise<TestServer> {
  process.env.DB_PATH = file;
  const server = await startTestServer({ env });
  servers.push(server);
  return server;
}

/**
 * The harness's own hand on the file the child has open: getStore() caches the first file it is
 * given, so the module is re-imported with DB_PATH pointed at this case's own database.
 */
async function harness(file: string): Promise<Db> {
  process.env.DB_PATH = file;
  await vi.resetModules();
  const store = await import('../src/auth/store');
  return store.getStore();
}

interface Seat {
  x: number;
  y: number;
  // a field still at its default never crosses the wire, so a body at rest reads these absent
  vx?: number;
  vy?: number;
  kind: string;
  anim: string;
  kicked?: boolean;
}

const seatOf = (room: Room): Seat | undefined =>
  room.state?.players?.get(room.sessionId) as Seat | undefined;

function seat(room: Room): Seat {
  const self = seatOf(room);
  if (!self) throw new Error('this seat was never taken');
  return self;
}

/**
 * The wire carries no field still at its default, so a body the room never kicked reads `undefined`
 * rather than false: "never kicked" is a flag that was never written.
 */
const wasKicked = (kicked: boolean | undefined): boolean => kicked === true;

interface Socket {
  on(event: 'close', listener: () => void): void;
}

function socketOf(room: Room): Socket {
  const socket = (room as unknown as { connection: { transport: { ws?: Socket } } }).connection
    .transport.ws;
  if (!socket) throw new Error('this room has no ws socket to watch');
  return socket;
}

/** The instant this tab's own socket goes, stamped on the tab. */
function closedAt(room: Room): Promise<number> {
  return new Promise((resolve) => socketOf(room).on('close', () => resolve(Date.now())));
}

const json = { 'content-type': 'application/json' };
const held = (token: string): string => `slop_session=${token}`;

function cookieOf(res: Response, what: string): string {
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`${what} handed back no session cookie`);
  return held(token);
}

async function register(base: string, handle: string): Promise<string> {
  const res = await fetch(`${base}/auth/register`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ handle, password: PASSWORD }),
  });
  expect(res.status, `register ${handle}`).toBe(201);
  return cookieOf(res, 'register');
}

/** A sign-in is what retires every cookie the account held, so each one mints a fresh tab cookie. */
async function signIn(base: string, handle: string): Promise<string> {
  const res = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ handle, password: PASSWORD }),
  });
  expect(res.status, `sign in ${handle}`).toBe(200);
  return cookieOf(res, 'login');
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

function get(base: string, route: string, cookie: string): Promise<Response> {
  return fetch(`${base}${route}`, { headers: { cookie } });
}

/** The join a browser makes: the same `options.headers` go to the matchmake request and the upgrade. */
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
function holdInput(room: Room, get: () => { moveX: -1 | 0 | 1; jump: boolean }): () => void {
  const input = room.input<WireInput>({ mode: 'reliable' });
  const send = (frame: { moveX: number; jump: boolean }): void => {
    input.data.moveX = frame.moveX;
    input.data.jump = frame.jump;
    input.data.up = false;
    input.data.down = false;
    input.data.attack = false;
    input.send();
  };
  const timer = setInterval(() => send(get()), TICK_MS);
  return () => {
    clearInterval(timer);
    send({ moveX: 0, jump: false });
  };
}

const walkTo = (room: Room, direction: -1 | 1): (() => void) =>
  holdInput(room, () => ({ moveX: direction, jump: false }));

/** Wait until the released body stops moving, then hand back its numbers as one frozen copy. */
async function atRest(room: Room, ms = 8000): Promise<Seat> {
  const deadline = Date.now() + ms;
  let previous = { ...seat(room) };
  for (;;) {
    await wait(120);
    const now = { ...seat(room) };
    if (now.x === previous.x && now.y === previous.y) return now;
    previous = now;
    if (Date.now() > deadline) throw new Error('the seat never came to rest');
  }
}

/** Walk left out of the patrol and stay there, so nothing touches the seat under a later assert. */
async function standClear(room: Room): Promise<Seat> {
  const release = walkTo(room, -1);
  try {
    await until('the seat to walk clear of the patrol', () => seat(room).x < OFF_PATROL_X, 20_000);
  } finally {
    release();
  }
  return atRest(room);
}

interface Retired {
  /** The tab under test: seated on the account's then-current cookie and stood clear of the mob. */
  room: Room;
  /** The cookie the register handed out, retired by the sign-in below. */
  first: string;
  /** The cookie this tab is playing on, retired by the next sign-in. */
  seated: string;
}

/**
 * Two sign-ins have happened and one tab is playing: the next one is the third, and it is the sign-in
 * that has to stop this socket. It stands clear of the patrol first, so every number below is its own.
 */
async function retiredTab(base: string, handle: string, name: string): Promise<Retired> {
  const first = await register(base, handle);
  await nameCharacter(base, name, 'Vesper', first);
  const seated = await signIn(base, handle);
  const room = await joinWith(base, seated);
  await standClear(room);
  return { room, first, seated };
}

interface Row {
  name: string;
  saved_at: number;
  x: number;
  y: number;
}

/** The row the room writes, read whole from the harness's own handle on the same file. */
function rowByName(db: Db, name: string): Row {
  const row = db
    .prepare<[string], Row>('SELECT name, saved_at, x, y FROM characters WHERE name = ?')
    .get(name);
  if (!row) throw new Error(`no characters row named ${name}`);
  return row;
}

/**
 * Boot a server, play one tab of one account and sign in over it; hand back how long that tab's own
 * socket stayed up. `env` is the harness's hand on the grace knob.
 */
async function closeDelay(
  handle: string,
  name: string,
  env: Record<string, string>,
): Promise<number> {
  const server = await boot(dbFile(`${handle}.db`), env);
  const base = BASE_URL(server.port);
  const { room } = await retiredTab(base, handle, name);
  const closing = closedAt(room);
  const signedInAt = Date.now();
  await signIn(base, handle);
  const closed = await closing;
  await leave(room);
  await shut(server);
  return closed - signedInAt;
}

describe('one session per account, from the retired tab', () => {
  afterAll(async () => {
    await leave(...joined);
    for (const server of servers) await shut(server);
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a third sign-in stops the old tab within a second, while the newest one keeps playing', async () => {
    const server = await boot(dbFile('lands.db'));
    const base = BASE_URL(server.port);
    const tab = await retiredTab(base, 'lands', 'Lander');

    const closing = closedAt(tab.room);
    const signedInAt = Date.now();
    const newest = await signIn(base, 'lands'); // the third sign-in: this tab's session is dead
    const second = await joinWith(base, newest);

    expect(!!seatOf(second), 'the newest tab never took its own seat').toBe(true);
    expect(seat(second).kicked, 'the newest tab was kicked as well').not.toBe(true);

    let flagDelay = -1;
    const started = seat(second).x;
    const release = walkTo(second, 1);
    try {
      await until('the newest tab to keep playing', () => seat(second).x > started + 20, 10_000);
      expect(
        second.state?.players?.has(tab.room.sessionId),
        'the retired seat left the roster before its own flag arrived',
      ).toBe(true);

      await until('the kick flag on the retired tab itself', () => seat(tab.room).kicked === true);
      flagDelay = Date.now() - signedInAt;
      expect(
        flagDelay,
        'the flag never reached the retired tab before its socket went',
      ).toBeLessThan(SECOND_MS);
    } finally {
      release();
    }

    const closed = await closing;
    console.log(
      `[kick] third sign-in: flag on the old tab's own read at +${flagDelay}ms, ` +
        `its socket closed at +${closed - signedInAt}ms`,
    );
    expect(
      closed - signedInAt,
      'the retired socket outlived the second the PRD allows',
    ).toBeLessThan(SECOND_MS);
    await leave(tab.room, second);
  }, 90_000);

  it('presses do nothing between the flag and the close, while the room goes on ticking', async () => {
    const server = await boot(dbFile('statue.db'), { KICK_GRACE_MS: WIDE_GRACE_MS });
    const base = BASE_URL(server.port);
    const tab = await retiredTab(base, 'statue', 'Statuesque');
    const guest = await joinWith(base); // the control: same room, same clock, still alive

    const closing = closedAt(tab.room);
    await signIn(base, 'statue');
    await until('the kick flag on the retired tab itself', () => seat(tab.room).kicked === true);
    const frozen = { ...seat(tab.room) };
    expect(frozen.x, 'this tab never left spawn, so freezing it would prove nothing').not.toBe(
      SPAWN_X,
    );
    expect(typeof frozen.x, 'the wire never carried this seat x').toBe('number');
    expect(typeof frozen.y, 'the wire never carried this seat y').toBe('number');

    const input = tab.room.input<WireInput>({ mode: 'reliable' });
    const guestStarted = seat(guest).x;
    const release = walkTo(guest, 1);
    try {
      for (let frame = 0; frame < 30; frame++) {
        Object.assign(input.data, { moveX: 1, jump: true, up: false, down: false, attack: false });
        input.send();
        await wait(TICK_MS);
      }
      const now = seat(tab.room);
      expect(now.kicked, 'the retired tab was never flagged').toBe(true);
      expect(now.x, 'a pressed key moved the retired body').toBe(frozen.x);
      expect(now.y, 'a pressed key moved the retired body').toBe(frozen.y);
      expect(now.vx, 'a pressed key moved the retired body').toBe(frozen.vx);
      expect(now.vy, 'a pressed key moved the retired body').toBe(frozen.vy);
      await until(
        'the guest in the same room to keep moving',
        () => seat(guest).x > guestStarted + 20,
        10_000,
      );
    } finally {
      release();
    }

    await closing;
    await leave(tab.room, guest);
  }, 90_000);

  it('saves the retired body once and lets its leave write nothing', async () => {
    const file = dbFile('ledger.db');
    const server = await boot(file, { KICK_GRACE_MS: WIDER_GRACE_MS });
    const db = await harness(file);
    const base = BASE_URL(server.port);
    const tab = await retiredTab(base, 'ledger', 'Ledger');
    const written = rowByName(db, 'Ledger').saved_at;
    const retired = { ...seat(tab.room) };
    expect(retired.x, 'this tab never left spawn, so its save would prove nothing').not.toBe(
      SPAWN_X,
    );

    const closing = closedAt(tab.room);
    const signedInAt = Date.now();
    const newest = await signIn(base, 'ledger');

    await until('the kick flag on the retired tab itself', () => seat(tab.room).kicked === true);
    // the room wrote this body with its own numbers as it was kicked, long before an autosave window
    await until(
      'the row to read the retired body',
      () => Math.abs(rowByName(db, 'Ledger').x - retired.x) <= ONE_TICK_PX,
      2000,
    );
    expect(rowByName(db, 'Ledger').saved_at, 'nothing was written at the kick').toBeGreaterThan(
      written,
    );

    // the newest tab plays somewhere clearly else, and its own autosave lands on the row
    const second = await joinWith(base, newest);
    const release = walkTo(second, -1);
    try {
      await until('the newest tab to walk elsewhere', () => seat(second).x < ELSEWHERE_X, 20_000);
    } finally {
      release();
    }
    const moved = await atRest(second);
    await until(
      'the row to read the newest tab',
      () => Math.abs(rowByName(db, 'Ledger').x - moved.x) <= ONE_TICK_PX,
      AUTOSAVE_MS + AUTOSAVE_SLACK_MS,
    );
    const byNewest = rowByName(db, 'Ledger').x;
    expect(
      Math.abs(byNewest - retired.x),
      'both tabs stood where the row already lay, so this case cannot tell them apart',
    ).toBeGreaterThan(ONE_TICK_PX);

    // and the retired socket finally goes, leaving no write of its own behind
    const closed = await closing;
    console.log(
      `[kick] retired body saved at the kick (+${closed - signedInAt}ms before the close): row x ` +
        `${retired.x.toFixed(1)} then ${byNewest.toFixed(1)} after the newest tab played`,
    );
    await until(
      'the retired seat to leave the room',
      () => second.state?.players?.has(tab.room.sessionId) === false,
      10_000,
    );
    expect(rowByName(db, 'Ledger').x, 'the retired tab wrote its stale numbers last').toBe(
      byNewest,
    );

    // the live cookie is the one door to the row: the two retired ones answer 401 with nothing
    expect(
      (await get(base, '/character', tab.first)).status,
      'a retired cookie still read the row',
    ).toBe(401);
    expect(
      (await get(base, '/character', tab.seated)).status,
      'a retired cookie still read the row',
    ).toBe(401);
    const summary = await get(base, '/character', newest);
    expect(summary.status, 'the newest cookie lost its own row').toBe(200);
    expect(((await summary.json()) as { name: string }).name).toBe('Ledger');

    await leave(tab.room, second);
  }, 120_000);

  it('never kicks a guest, whose own body keeps playing', async () => {
    const server = await boot(dbFile('guest.db'));
    const base = BASE_URL(server.port);
    const tab = await retiredTab(base, 'shared', 'Sharer');
    const guest = await joinWith(base); // two guest bodies in the room the account keeps signing into
    const other = await joinWith(base);
    expect(seat(guest).kind, 'the control seat is not a guest').toBe(KIND_GUEST);
    expect(seat(other).kind, 'the second control seat is not a guest').toBe(KIND_GUEST);

    const seen: (boolean | undefined)[] = [seat(guest).kicked, seat(other).kicked];
    const closing = closedAt(tab.room);
    await signIn(base, 'shared');
    await until('the kick flag on the retired tab itself', () => seat(tab.room).kicked === true);
    seen.push(seat(guest).kicked, seat(other).kicked);

    const started = seat(guest).x;
    const release = walkTo(guest, 1);
    try {
      await until('the guest to keep playing', () => seat(guest).x > started + 20, 10_000);
      seen.push(seat(guest).kicked, seat(other).kicked);
      await closing;
      seen.push(seat(guest).kicked, seat(other).kicked);
    } finally {
      release();
    }

    expect(
      seen.length,
      'the guests were sampled too few times to say "throughout"',
    ).toBeGreaterThanOrEqual(8);
    expect(seen.filter(wasKicked).length, 'a guest body was kicked').toBe(0);
    await leave(tab.room, guest, other);
  }, 90_000);

  it('closes the retired socket KICK_GRACE_MS after the sign-in, and no sooner', async () => {
    const written = await closeDelay('knob', 'Knobbed', {});
    const widened = await closeDelay('knobwide', 'Knobby', { KICK_GRACE_MS: KNOB_GRACE_MS });
    console.log(
      `[kick] retired socket closed ${written}ms after the sign-in by default and ${widened}ms ` +
        `with KICK_GRACE_MS=${KNOB_GRACE_MS}`,
    );
    expect(written, 'the default grace outlived the second the PRD allows').toBeLessThan(SECOND_MS);
    expect(widened, 'widening KICK_GRACE_MS moved the close not at all').toBeGreaterThan(written);
    expect(widened, 'the widened grace did not reach its own knob value').toBeGreaterThan(
      Number(KNOB_GRACE_MS) - 500,
    );
  }, 180_000);
});
