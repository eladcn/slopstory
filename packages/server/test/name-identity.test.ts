import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KIND_CHARACTER, KIND_GUEST, LOOKS, PLAYER_NAMES } from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Room } from '@colyseus/sdk';
import { getStore } from '../src/auth/store';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node's global WebSocket has no hooks and is not the socket a browser's upgrade gets; the cookie
// joins here ride `ws`, the same one the SDK hands the transport (see identity.test.ts).
delete (globalThis as { WebSocket?: unknown }).WebSocket;
const { Client } = await import('@colyseus/sdk');

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = 'longenough';
const json = { 'content-type': 'application/json' };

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
    headers: json,
    body: JSON.stringify({ handle, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`register handed back no session cookie for ${handle}`);
  return token;
}

async function nameCharacter(cookie: string, name: string, look: string): Promise<void> {
  const res = await fetch(`${base}/character`, {
    method: 'POST',
    headers: { ...json, cookie },
    body: JSON.stringify({ name, look }),
  });
  expect(res.status).toBe(201);
}

interface Seat {
  name: string;
  handle: string;
  kind: string;
  look: string;
  x: number;
}

const self = (room: Room): Seat | undefined =>
  room.state?.players?.get(room.sessionId) as Seat | undefined;

const seen = (watcher: Room, victim: Room): Seat | undefined =>
  watcher.state?.players?.get(victim.sessionId) as Seat | undefined;

/** The join a browser makes: the same `options.headers` go to the matchmake request and the upgrade. */
async function joinWith(cookie?: string): Promise<Room> {
  const client = cookie ? new Client(base, { headers: { cookie } }) : new Client(base);
  const room = await client.joinOrCreate('map');
  joined.push(room);
  await until(`${cookie ? 'signed-in' : 'plain'} join to be seated`, () => !!self(room));
  return room;
}

const called = (seat: Seat | undefined, name: string, look: string): boolean =>
  seat?.name === name && seat?.kind === KIND_CHARACTER && seat?.look === look;

beforeAll(async () => {
  // a file, not `:memory:`: the fallback case edits a row through getStore() on the same path
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-name-'));
  process.env.DB_PATH = path.join(dir, 'names.db');
  server = await startTestServer();
  base = BASE_URL(server.port);
}, 60_000);

afterAll(async () => {
  await Promise.allSettled(joined.map((room) => room.leave(true)));
  await server?.stop(); // always: a stray tsx holding a port OOM-kills the sandbox
});

describe('the chosen name on the wire', () => {
  it('calls a signed-in seat by its chosen name in every room it joins, within a second', async () => {
    const cookie = held(await register('vesper'));
    await nameCharacter(cookie, 'Vesperine', 'Ember');

    const first = await joinWith(cookie);
    const second = await joinWith(cookie);
    for (const room of [first, second]) {
      // each room's own read of its own seat, inside the second the criterion allows
      await until(
        'the chosen name on the own seat',
        () => called(self(room), 'Vesperine', 'Ember'),
        1000,
      );
      // and each room's own read of the other seat, so no room decorates one and forgets the other
      const other = room === first ? second : first;
      await until(
        'the chosen name on the peer seat',
        () => called(seen(room, other), 'Vesperine', 'Ember'),
        1000,
      );
    }

    await Promise.allSettled([first.leave(true), second.leave(true)]);
  }, 30_000);

  it('marks a guest seat with the guest kind, a dealt name and the first look', async () => {
    const guest = await joinWith();
    const seat = self(guest)!;
    expect(seat.kind).toBe(KIND_GUEST);
    expect(PLAYER_NAMES).toContain(seat.name);
    expect(seat.look).toBe(LOOKS[0]);
    expect(seat.handle).toBe('');

    await guest.leave(true);
  }, 30_000);

  it('answers the first look for a hand-edited row, so the bad value never reaches the wire', async () => {
    const cookie = held(await register('editor'));
    await nameCharacter(cookie, 'Rook', 'Ash');

    // the harness writes the bad row, never the code path (precedent: character.test.ts)
    getStore().prepare('UPDATE characters SET look = ? WHERE name = ?').run('not-a-look', 'Rook');

    const room = await joinWith(cookie);
    const seat = self(room)!;
    expect(seat.kind).toBe(KIND_CHARACTER); // the name still stands: only the look was broken
    expect(seat.name).toBe('Rook');
    expect(seat.look).toBe('Hollow');

    await room.leave(true);
  }, 30_000);
});
