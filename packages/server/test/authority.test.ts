import { baseMaxHp, sanitizeInput } from '@slopstory/shared';
import { Client, type Room } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';
import { MoveInputSchema } from '../src/state';

// Node's global WebSocket, the way a tab connects: the claim is about the wire, so no `ws` overrides.

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface OwnState {
  x: number;
  name: string;
  kind: string;
  look: string;
  hp: number;
  maxHp: number;
  level: number;
  exp: number;
}

/** A player as another client's decoded state reads them — the only read that counts. */
function ownOf(room: Room, id: string): OwnState {
  const player = (
    room.state as { players?: { get(id: string): Partial<OwnState> | undefined } } | undefined
  )?.players?.get(id);
  return {
    x: player?.x ?? -1,
    name: player?.name ?? '',
    kind: player?.kind ?? '',
    look: player?.look ?? '',
    hp: player?.hp ?? -1,
    maxHp: player?.maxHp ?? -1,
    level: player?.level ?? -1,
    exp: player?.exp ?? -1,
  };
}

/** The numbers the server owns, read off another client's decoded state. */
function owned(s: OwnState): {
  name: string;
  hp: number;
  maxHp: number;
  level: number;
  exp: number;
} {
  return { name: s.name, hp: s.hp, maxHp: s.maxHp, level: s.level, exp: s.exp };
}

let server: TestServer;
const joined: Room[] = [];

async function join(): Promise<Room> {
  const room = await new Client(BASE_URL(server.port)).joinOrCreate('map');
  joined.push(room);
  return room;
}

async function sees(room: Room, id: string): Promise<void> {
  for (let i = 0; i < 500 && !room.state?.players?.has(id); i++) await wait(20);
  expect(room.state?.players?.has(id)).toBe(true);
}

beforeAll(async () => {
  server = await startTestServer();
}, 60_000);

afterAll(async () => {
  await Promise.allSettled(joined.map((room) => room.leave(true)));
  await server?.stop();
});

describe('server-owned progression', () => {
  it('deals the authored starting numbers to a fresh seat', async () => {
    const room = await join();
    await sees(room, room.sessionId);
    const self = ownOf(room, room.sessionId);
    expect(self).toMatchObject({ hp: baseMaxHp(), maxHp: baseMaxHp(), level: 1, exp: 0 });
  }, 30_000);

  it('ignores hp, maxHp, level and exp riding along on a client input frame', async () => {
    const attacker = await join();
    const observer = await join();
    await sees(observer, attacker.sessionId);

    const declared = ownOf(observer, attacker.sessionId);
    expect(owned(declared)).toMatchObject({
      hp: baseMaxHp(),
      maxHp: baseMaxHp(),
      level: 1,
      exp: 0,
    });

    // the declared input path, with the four progression numbers (and a name) riding on the frame
    const input = attacker.input<{
      moveX: number;
      jump: boolean;
      up: boolean;
      down: boolean;
      hp: number;
      maxHp: number;
      level: number;
      exp: number;
      name: string;
      kind: string;
      look: string;
    }>({ mode: 'reliable' });

    for (let frame = 0; frame < 30; frame++) {
      input.data.moveX = 1;
      input.data.jump = false;
      input.data.up = false;
      input.data.down = false;
      input.data.hp = 1;
      input.data.maxHp = 9999;
      input.data.level = 99;
      input.data.exp = 999999;
      input.data.name = 'OwnName';
      input.data.kind = 'character';
      input.data.look = 'Ember';
      input.send();
      await wait(20);
    }

    const after = ownOf(observer, attacker.sessionId);
    expect(after.x).toBeGreaterThan(declared.x); // the frames did travel and the sim did run
    expect(owned(after)).toEqual(owned(declared)); // and not one owned number moved
    expect({ name: after.name, kind: after.kind, look: after.look }).toEqual({
      name: declared.name,
      kind: declared.kind,
      look: declared.look,
    }); // and no identity field either, on the only client that sees it
    expect({
      name: ownOf(attacker, attacker.sessionId).name,
      kind: ownOf(attacker, attacker.sessionId).kind,
      look: ownOf(attacker, attacker.sessionId).look,
    }).toEqual({
      name: declared.name,
      kind: declared.kind,
      look: declared.look,
    }); // the sender's own read says the same

    // the one client→server message is still exactly the five fields main has — kind and look ride no frame
    expect(
      Object.getOwnPropertyNames(Object.getPrototypeOf(new MoveInputSchema()))
        .filter((field) => field !== 'constructor')
        .sort(),
    ).toEqual(['attack', 'down', 'jump', 'moveX', 'up']);

    // the trust boundary itself keeps its shape: only the four declared keys survive a frame
    expect(
      Object.keys(
        sanitizeInput({
          moveX: 1,
          jump: false,
          up: false,
          down: false,
          hp: 1,
          maxHp: 9999,
          level: 99,
          exp: 999999,
          name: 'OwnName',
        }),
      ),
    ).toEqual(['moveX', 'jump', 'up', 'down', 'attack']);

    console.log(
      `[authority] ${attacker.sessionId} sent hp 1 / maxHp 9999 / level 99 / exp 999999; ` +
        `the wire still reads hp ${after.hp} / maxHp ${after.maxHp} / level ${after.level} / ` +
        `exp ${after.exp} and the name '${after.name}'`,
    );
  }, 30_000);
});
