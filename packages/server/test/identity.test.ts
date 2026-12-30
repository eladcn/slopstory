import { PLAYER_NAMES } from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Room } from '@colyseus/sdk';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';
import { MoveInputSchema } from '../src/state';

// Node's global WebSocket has no hooks and is not the socket a browser's upgrade gets; the cookie
// joins here ride `ws`, the same one the SDK hands the transport (see reap.test.ts).
delete (globalThis as { WebSocket?: unknown }).WebSocket;
const { Client } = await import('@colyseus/sdk');

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = 'longenough';

async function until(what: string, probe: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(20);
  }
}

let server: TestServer;
let base: string;
const joined: Room[] = [];

const held = (token: string): string => `slop_session=${token}`;

async function register(handle: string): Promise<string> {
  const res = await fetch(`${base}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ handle, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`register handed back no session cookie for ${handle}`);
  return token;
}

interface Self {
  name: string;
  handle: string;
  x: number;
}

const self = (room: Room): Self | undefined =>
  room.state?.players?.get(room.sessionId) as Self | undefined;

const seen = (watcher: Room, victim: Room): Self | undefined =>
  watcher.state?.players?.get(victim.sessionId) as Self | undefined;

/** The join a browser makes: the same `options.headers` go to the matchmake request and the upgrade. */
async function joinWith(cookie?: string): Promise<Room> {
  const client = cookie ? new Client(base, { headers: { cookie } }) : new Client(base);
  const room = await client.joinOrCreate('map');
  joined.push(room);
  await until(`${cookie ? 'signed-in' : 'plain'} join to be seated`, () => !!self(room));
  return room;
}

/** The declared frame plus the two properties a lying socket tries to smuggle on it. */
interface Frame {
  moveX: number;
  jump: boolean;
  up: boolean;
  down: boolean;
  handle?: string;
  name?: string;
}

/** Proves the input frame path is live for this socket: the server moved the seat it holds. */
async function moves(room: Room): Promise<void> {
  const input = room.input<Frame>({ mode: 'reliable' });
  const started = self(room)!.x;
  const deadline = Date.now() + 10_000;
  while (self(room)!.x === started && Date.now() < deadline) {
    Object.assign(input.data, { moveX: 1, jump: false, up: false, down: false });
    input.send();
    await wait(30);
  }
  expect(self(room)!.x, 'the server never moved this seat').toBeGreaterThan(started);
}

beforeAll(async () => {
  process.env.DB_PATH = ':memory:'; // set BEFORE the boot, which copies process.env
  server = await startTestServer();
  base = BASE_URL(server.port);
}, 60_000);

afterAll(async () => {
  await Promise.allSettled(joined.map((room) => room.leave(true)));
  await server?.stop(); // always: a stray tsx holding a port OOM-kills the sandbox
});

describe('identity on the wire', () => {
  it('a signed-in join carries the account handle; the same tab without the cookie is a guest', async () => {
    const token = await register('pilgrim');

    const signedIn = await joinWith(held(token));
    expect(self(signedIn)).toMatchObject({ handle: 'pilgrim' });
    expect(PLAYER_NAMES).toContain(self(signedIn)!.name); // the dealt name is still dealt

    // the cookie cleared is a second socket on the same path, not a hand-edited state
    const guest = await joinWith();
    expect(self(guest)!.handle).toBe('');
    expect(PLAYER_NAMES).toContain(self(guest)!.name);

    await Promise.allSettled([signedIn.leave(true), guest.leave(true)]);
  }, 30_000);

  it('a malformed, unknown or spent cookie joins and plays as a guest — onAuth never refuses', async () => {
    const spent = await register('ghost');
    const logout = await fetch(`${base}/auth/logout`, {
      method: 'POST',
      headers: { cookie: held(spent) },
    });
    expect(logout.status).toBe(204);

    const unreadable = [
      'not-a-cookie-at-all',
      'slop_session=', // present, empty
      `slop_session=${'f'.repeat(64)}`, // well-formed, never issued
      held(spent), // issued, then thrown away by logout
    ];
    for (const cookie of unreadable) {
      const room = await joinWith(cookie);
      expect(self(room)!.handle, cookie).toBe('');
      expect(PLAYER_NAMES).toContain(self(room)!.name);
      await moves(room); // and it plays
      await room.leave(true);
    }
  }, 60_000);

  it('a socket that stamps handle/name onto its input frame claims nothing', async () => {
    const declared = Object.getOwnPropertyNames(
      Object.getPrototypeOf(new MoveInputSchema()),
    ).filter((field) => field !== 'constructor');
    expect(declared.sort()).toEqual(['attack', 'down', 'jump', 'moveX', 'up']); // the one client→server message

    const victim = await joinWith();
    const watcher = await joinWith();
    await until('the watcher to see the victim', () => !!seen(watcher, victim));

    const seenName = () => seen(watcher, victim)!.name;
    const dealt = seenName();
    const xBefore = seen(watcher, victim)!.x;
    const input = victim.input<Frame>({ mode: 'reliable' });
    const frame = input.data as unknown as Record<string, unknown>;

    for (let i = 0; i < 12; i++) {
      Object.assign(frame, {
        moveX: 1,
        jump: false,
        up: false,
        down: false,
        handle: 'someone-else',
        name: 'someone-else',
      });
      expect(frame.handle).toBe('someone-else'); // the extra property really rides this frame
      input.send();
      await wait(40);
    }

    await until(
      'the sent frames to move the victim on the server',
      () => seen(watcher, victim)!.x > xBefore,
    );
    expect(seen(watcher, victim)!.handle).toBe(''); // nothing claimed, on the only client that sees it
    expect(seenName()).toBe(dealt);
    expect(self(victim)!.handle).toBe('');

    await Promise.allSettled([victim.leave(true), watcher.leave(true)]);
  }, 30_000);
});
