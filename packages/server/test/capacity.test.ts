import {
  MAX_CHANNELS,
  MAX_PLAYERS,
  TICK_MS,
  TICK_P95_BUDGET_MS,
  TICK_STATS_WINDOW,
} from '@slopstory/shared';
import { Client, MatchMakeError } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { driveWalkers, readStats, statsFor, type Crowd, type Walker } from '../src/bench';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node's global WebSocket is the point here: 64 headless tabs, driven the way the real client drives one.
const WINDOW_MS = TICK_STATS_WINDOW * TICK_MS; // ≈5 s of ticks per published sample
const SLACK_MS = 2_000; // a fixed timestep overshoots, so wait past a publish rather than exactly on it
const WALK_MS = 20 * WINDOW_MS; // keep the crowd walking for the whole file
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How far a walker's own x travelled while we waited — proof the inputs went through the real path. */
async function trackWalk(room: Walker, ms: number): Promise<number> {
  let minX = Infinity;
  let maxX = -Infinity;
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const self = (
      room.state as { players?: { get(id: string): { x: number } | undefined } }
    ).players?.get(room.sessionId);
    if (self) {
      minX = Math.min(minX, self.x);
      maxX = Math.max(maxX, self.x);
    }
    await wait(100);
  }
  return maxX - minX;
}

type SeatList = { size: number; has(id: string): boolean; keys(): IterableIterator<string> };

/** The room's player list as any tab sees it — read off the state patch, never off the room object. */
const seatsOf = (room: Walker): SeatList => (room.state as { players: SeatList }).players;
const seatIds = (room: Walker): string[] => Array.from(seatsOf(room).keys());

/** Poll the patch instead of assuming the previous test's leave has landed; fail with the number seen. */
async function waitForSeatCount(room: Walker, want: number, deadlineMs = 20_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline && seatsOf(room).size !== want) await wait(50);
  expect(seatsOf(room).size, `expected ${want} players on the map`).toBe(want);
}

/** A full map must refuse the join at matchmake time, with the room's own string. */
async function expectRefusedFullMap(client: Client): Promise<void> {
  const rejection = await client.joinOrCreate('map').then(
    () => null,
    (reason: unknown) => reason as MatchMakeError,
  );
  expect(rejection, 'the join into a full map should have been refused').toBeInstanceOf(
    MatchMakeError,
  );
  expect(rejection?.message).toMatch(/Map is full/);
}

let server: TestServer;
let crowd: Crowd;

beforeAll(async () => {
  server = await startTestServer();
  // an idle second channel beside the crowd: the budget is claimed for a full channel, not a lone room
  const idle = await new Client(BASE_URL(server.port)).joinOrCreate('map', {
    channel: MAX_CHANNELS,
  });
  await idle.leave(true);
  crowd = await driveWalkers(server.port, MAX_PLAYERS, WALK_MS);
}, 120_000);

afterAll(async () => {
  await crowd?.close();
  await server?.stop();
});

describe('tick capacity', () => {
  it('keeps a full map of 64 walkers inside the p95 budget', async () => {
    const observer = crowd.walkers[0]!;
    const first = await statsFor(observer, MAX_PLAYERS, 2 * WINDOW_MS + 30_000);
    expect(first.playerCount).toBe(MAX_PLAYERS);

    // a second full window, and the crowd keeps walking through it: the claim is not one lucky sample
    const walked = await trackWalk(observer, WINDOW_MS + SLACK_MS);
    const second = readStats(observer);
    console.log(
      `[capacity] ${second.playerCount} walkers — tick p50 ${second.p50Ms.toFixed(2)}ms · ` +
        `p95 ${second.p95Ms.toFixed(2)}ms · budget ${TICK_P95_BUDGET_MS}ms · own x swept ${walked.toFixed(0)}px`,
    );

    expect(walked).toBeGreaterThan(20); // a crowd that never moved would measure a cheap tick for nothing
    expect(second.playerCount).toBe(MAX_PLAYERS);
    expect(second.p95Ms).toBeLessThanOrEqual(TICK_P95_BUDGET_MS);
  }, 120_000);

  it('gives every one of the 64 walkers a name no other walker holds', () => {
    const observer = crowd.walkers[0]!;
    const names: string[] = [];
    (
      observer.state as { players?: { forEach(cb: (player: { name: string }) => void): void } }
    ).players?.forEach((player) => names.push(player.name));
    const distinct = new Set(names).size;
    console.log(
      `[capacity] ${names.length} wire names — ${distinct} distinct (e.g. '${names[0]}' for ${observer.sessionId})`,
    );

    expect(names).toHaveLength(MAX_PLAYERS); // the crowd's own state, nothing joined for this assertion
    expect(names.every((name) => name.length > 0)).toBe(true);
    expect(distinct).toBe(MAX_PLAYERS);
  });

  // criterion 4 read behaviourally: MAX_PLAYERS joins all succeeded (the crowd above), and one more is
  // refused — every count in this file comes off the imported constant, never a literal.
  it("rejects the 65th with the room's own 'Map is full' and leaves nothing behind", async () => {
    const observer = crowd.walkers[0]!;
    expect(crowd.walkers).toHaveLength(MAX_PLAYERS);
    const before = readStats(observer);
    expect(before.playerCount).toBe(MAX_PLAYERS);
    const idsBefore = seatIds(observer);
    expect(idsBefore).toHaveLength(MAX_PLAYERS);

    await expectRefusedFullMap(new Client(BASE_URL(server.port)));

    // the refusal happened before anything was built: identical ids, identical count, nothing half-made
    expect(seatIds(observer)).toEqual(idsBefore);
    expect(readStats(observer).playerCount).toBe(before.playerCount);

    await wait(WINDOW_MS + SLACK_MS); // re-published count, so a zombie would show up
    expect(readStats(observer).playerCount).toBe(before.playerCount);
  }, 120_000);

  it('lets a hard-killed walker go instead of ghosting the crowd', async () => {
    const observer = crowd.walkers[0]!;
    const victim = crowd.walkers[MAX_PLAYERS - 1]!;
    victim.reconnection.enabled = false; // a tab that stays dead: the drop must be final
    (victim.connection.transport as { close(): void }).close(); // a killed tab: no consented leave

    await wait(WINDOW_MS + SLACK_MS);
    const after = readStats(observer);
    console.log(`[capacity] killed ${victim.sessionId}; playerCount now ${after.playerCount}`);
    expect(after.playerCount).toBe(MAX_PLAYERS - 1);
  }, 120_000);

  // runs off the seat the reap test freed, and hands it back before finishing
  it('gives the freed seat to the next joiner, then closes again behind them', async () => {
    const observer = crowd.walkers[0]!;
    await waitForSeatCount(observer, MAX_PLAYERS - 1); // the reaped walker's seat, waited for rather than assumed

    // a cap counting everyone who ever joined would turn this join away
    const newcomer = await new Client(BASE_URL(server.port)).joinOrCreate('map');
    try {
      await waitForSeatCount(observer, MAX_PLAYERS);
      expect(seatsOf(observer).has(newcomer.sessionId)).toBe(true);

      await expectRefusedFullMap(new Client(BASE_URL(server.port))); // the newcomer's own seat re-closes the cap
    } finally {
      await newcomer.leave(true); // hand the seat back, so nothing here changes what a later run sees
    }
  }, 120_000);
});
