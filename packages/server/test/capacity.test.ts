import { MAX_PLAYERS, TICK_MS, TICK_P95_BUDGET_MS, TICK_STATS_WINDOW } from '@slopstory/shared';
import { Client } from '@colyseus/sdk';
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

let server: TestServer;
let crowd: Crowd;

beforeAll(async () => {
  server = await startTestServer();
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

  it("rejects the 65th with the room's own 'Map is full' and leaves nothing behind", async () => {
    const observer = crowd.walkers[0]!;
    const before = readStats(observer);
    expect(before.playerCount).toBe(MAX_PLAYERS);

    await expect(new Client(BASE_URL(server.port)).joinOrCreate('map')).rejects.toThrow(
      /Map is full/,
    );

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
});
