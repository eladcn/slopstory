import { PLAYER_NAMES } from '@slopstory/shared';
import { Client, type Room } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node's global WebSocket, the way a tab connects: the claim is about the wire, so no `ws` overrides.

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let server: TestServer;
const joined: Room[] = [];

async function join(): Promise<Room> {
  const room = await new Client(BASE_URL(server.port)).joinOrCreate('map');
  joined.push(room);
  return room;
}

/** A player's name as another client's decoded state reads it — the only read that counts. */
const nameOf = (room: Room, id: string): string =>
  (room.state as { players?: { get(id: string): { name?: string } | undefined } }).players?.get(id)
    ?.name ?? '';

const xOf = (room: Room, id: string): number =>
  (room.state as { players?: { get(id: string): { x?: number } | undefined } }).players?.get(id)
    ?.x ?? 0;

async function sees(room: Room, id: string): Promise<void> {
  for (let i = 0; i < 500 && !room.state?.players?.has(id); i++) await wait(20);
  expect(room.state?.players?.has(id)).toBe(true);
}

async function lost(room: Room, id: string): Promise<void> {
  for (let i = 0; i < 500 && room.state?.players?.has(id); i++) await wait(20);
  expect(room.state?.players?.has(id)).toBe(false);
}

beforeAll(async () => {
  server = await startTestServer();
}, 60_000);

afterAll(async () => {
  await Promise.allSettled(joined.map((room) => room.leave(true)));
  await server?.stop();
});

describe('server-assigned names', () => {
  it('deals the design opening pair, Pip and Jo, in join order', async () => {
    const first = await join();
    const second = await join();
    await sees(second, first.sessionId);

    expect(nameOf(second, first.sessionId)).toBe(PLAYER_NAMES[0]);
    expect(nameOf(second, second.sessionId)).toBe(PLAYER_NAMES[1]);
  }, 30_000);

  it('never re-deals a live player name after a seat empties', async () => {
    const first = await join();
    const second = await join();
    await sees(second, first.sessionId);
    const survivor = nameOf(second, second.sessionId);

    await first.leave(true);
    await lost(second, first.sessionId);

    const third = await join();
    await sees(third, second.sessionId);
    // counting seats would hand the third joiner the second player's name: two live players, one name
    expect(nameOf(third, third.sessionId)).not.toBe(survivor);
    expect(nameOf(third, second.sessionId)).toBe(survivor);
  }, 30_000);

  it('ignores a name the client tries to send: only the server names a player', async () => {
    const attacker = await join();
    const observer = await join();
    await sees(observer, attacker.sessionId);
    const assigned = nameOf(observer, attacker.sessionId);
    expect(assigned.length).toBeGreaterThan(0);
    expect(assigned).not.toBe('OwnName');

    // the declared input path, with an undeclared `name` riding along on the frame
    const input = attacker.input<{
      moveX: number;
      jump: boolean;
      up: boolean;
      down: boolean;
      name?: string;
    }>({ mode: 'reliable' });
    const before = xOf(observer, attacker.sessionId);
    for (let frame = 0; frame < 30; frame++) {
      input.data.moveX = 1;
      input.data.jump = false;
      input.data.up = false;
      input.data.down = false;
      input.data.name = 'OwnName';
      input.send();
      await wait(20);
    }

    expect(xOf(observer, attacker.sessionId)).toBeGreaterThan(before); // the frames did travel
    expect(nameOf(observer, attacker.sessionId)).toBe(assigned); // and the name never moved
    console.log(
      `[names] ${attacker.sessionId} sent name 'OwnName'; the wire still reads '${assigned}'`,
    );
  }, 30_000);
});
