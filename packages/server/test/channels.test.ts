import { CHANNEL_LIST_TTL_MS, MAX_CHANNELS } from '@slopstory/shared';
import { Client, type Room } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoveInputSchema } from '../src/state';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface ChannelRow {
  channel: number;
  players: number;
}

const wireChannel = (room: Room): number | undefined =>
  (room.state as { channel?: number } | undefined)?.channel;

/** The tab's own wire roster — the same map `stats.playerCount` is computed from server-side. */
function rosterOf(room: Room): string[] {
  const ids: string[] = [];
  (
    room.state as
      { players?: { forEach(cb: (_player: unknown, id: string) => void): void } } | undefined
  )?.players?.forEach((_player, id) => ids.push(id));
  return ids;
}

async function until(seen: () => boolean, ms = 5000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!seen() && Date.now() < deadline) await wait(20);
  return seen();
}

/** The first patch lands just after the join resolves, so the wire channel is polled for, then asserted. */
async function wireChannelSoon(room: Room): Promise<number | undefined> {
  await until(() => wireChannel(room) !== undefined);
  return wireChannel(room);
}

async function getChannels(): Promise<ChannelRow[]> {
  const res = await fetch(`${base}/channels`);
  expect(res.status).toBe(200);
  return (await res.json()) as ChannelRow[];
}

const rowFor = (rows: ChannelRow[], channel: number): ChannelRow =>
  rows.find((row) => row.channel === channel)!;

let server: TestServer;
let base: string;
const tabs: Room[] = [];

/** The file's claim is who is standing where, so every tab stays joined until the end. */
async function join(channel?: number): Promise<Room> {
  const room = await new Client(base).joinOrCreate('map', channel === undefined ? {} : { channel });
  tabs.push(room);
  return room;
}

beforeAll(async () => {
  server = await startTestServer();
  base = BASE_URL(server.port);
}, 60_000);

afterAll(async () => {
  await Promise.allSettled(tabs.map((room) => room.leave(true)));
  await server?.stop();
});

describe('six channels of the same map', () => {
  let first2: Room;
  let second2: Room;
  let only3: Room;
  let noOptions: Room;

  it('puts a channel join in one room and only that channel, while a bare join takes channel 1', async () => {
    first2 = await join(2);
    second2 = await join(2);
    only3 = await join(3);
    noOptions = await join();

    expect(second2.roomId).toBe(first2.roomId); // same channel: the same instance
    expect(only3.roomId).not.toBe(first2.roomId); // another channel: another instance
    expect(noOptions.roomId).not.toBe(first2.roomId);
    expect(await wireChannelSoon(noOptions)).toBe(1); // the wire says channel 1, not just the request
  }, 60_000);

  it('lists every channel with a true population, and a join moves its row inside a second', async () => {
    const before = await getChannels();
    expect(before.map((row) => row.channel)).toEqual(
      Array.from({ length: MAX_CHANNELS }, (_, index) => index + 1),
    );
    for (const row of before) {
      expect(Number.isInteger(row.players)).toBe(true);
      expect(row.players).toBeGreaterThanOrEqual(0);
    }

    const empty = before.find((row) => row.players === 0)!;
    expect(empty, `no channel was unpopulated: ${JSON.stringify(before)}`).toBeDefined();

    const wanderer = await join(empty.channel);
    const started = Date.now();
    let players = (await getChannels()).find((row) => row.channel === empty.channel)!.players;
    let elapsed = Date.now() - started;
    while (players === 0 && Date.now() - started < CHANNEL_LIST_TTL_MS) {
      await wait(20);
      players = (await getChannels()).find((row) => row.channel === empty.channel)!.players;
      elapsed = Date.now() - started; // the moment the row moved, not when the loop noticed it stopped
    }
    console.log(
      `[channels] channel ${empty.channel} read ${players} after ${elapsed}ms of joining`,
    );

    expect(players).toBeGreaterThanOrEqual(1);
    // the bound is the item's "within one second"; the poll's own round trip is allowed on top of it —
    // what this must catch is a row fed by the ~5 s published stats.playerCount, which is far outside it
    expect(elapsed).toBeLessThanOrEqual(CHANNEL_LIST_TTL_MS + 150);
    // the row is the room's own roster, not a socket count and not the ~5 s published average
    expect(await until(() => rosterOf(wanderer).includes(wanderer.sessionId))).toBe(true);
    expect(rowFor(await getChannels(), empty.channel).players).toBe(rosterOf(wanderer).length);
  }, 60_000);

  it('takes the channel from onCreate alone: an input stamped with one changes nothing', async () => {
    expect(await wireChannelSoon(first2)).toBe(2);
    expect(await wireChannelSoon(only3)).toBe(3);
    expect(await wireChannelSoon(noOptions)).toBe(1);

    const roomId = first2.roomId;
    const input = first2.input<{
      moveX: number;
      jump: boolean;
      up: boolean;
      down: boolean;
      attack: boolean;
      channel?: number;
    }>({ mode: 'reliable' });
    input.data.moveX = 1;
    input.data.channel = 99; // no declared field to land on, so it cannot reach the room
    input.send();

    await wait(200); // several ticks, so a stamp that did travel would have been applied
    expect(wireChannel(first2)).toBe(2);
    expect(first2.roomId).toBe(roomId);

    // the trust boundary is onCreate's: a claimed channel out of range is refused, not clamped
    await expect(new Client(base).joinOrCreate('map', { channel: 99 })).rejects.toThrow(/channel/i);
  }, 60_000);

  it('shows each tab only its own channel, never a stranger', async () => {
    expect(await until(() => rosterOf(first2).includes(second2.sessionId))).toBe(true);
    expect(await until(() => rosterOf(second2).includes(first2.sessionId))).toBe(true);
    expect(await until(() => rosterOf(only3).includes(only3.sessionId))).toBe(true);

    const channel2 = [first2.sessionId, second2.sessionId].sort();
    expect(rosterOf(first2).sort()).toEqual(channel2);
    expect(rosterOf(second2).sort()).toEqual(channel2);
    expect(rosterOf(only3)).toEqual([only3.sessionId]);
    expect(rosterOf(only3)).not.toContain(first2.sessionId);
    expect(rosterOf(first2)).not.toContain(only3.sessionId);
  }, 60_000);

  it('has exactly the number of rows MAX_CHANNELS asks for', async () => {
    const rows = await getChannels();
    expect(rows).toHaveLength(MAX_CHANNELS);
    expect(rows.map((row) => row.channel)).toEqual(
      Array.from({ length: MAX_CHANNELS }, (_, index) => index + 1),
    );
  }, 60_000);

  it('declares no channel field on the move input', () => {
    expect(Object.keys(Object.getPrototypeOf(new MoveInputSchema())).sort()).toEqual([
      'attack',
      'down',
      'jump',
      'moveX',
      'up',
    ]);
  });
});
