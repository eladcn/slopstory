import { pathToFileURL } from 'node:url';
import { Client } from '@colyseus/sdk';
import { TICK_MS, TICK_P95_BUDGET_MS, TICK_STATS_WINDOW } from '@slopstory/shared';
import { BASE_URL, startTestServer } from '../test/helpers/server';

/** One joined sdk room — a headless player, driven exactly like a tab would drive it. */
export type Walker = Awaited<ReturnType<Client['joinOrCreate']>>;

export interface TickStatsRead {
  p50Ms: number;
  p95Ms: number;
  playerCount: number;
}

export interface Crowd {
  walkers: Walker[];
  close(): Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Join `count` real sdk clients over Node's global WebSocket and walk them through the declared input
 * path (one frame per tick, direction flipped each second so positions genuinely change) for `ms`.
 */
export async function driveWalkers(port: number, count: number, ms: number): Promise<Crowd> {
  const walkers: Walker[] = [];
  const timers: NodeJS.Timeout[] = [];

  for (let i = 0; i < count; i++) {
    const room = await new Client(BASE_URL(port)).joinOrCreate('map');
    walkers.push(room);

    const input = room.input<{ moveX: number; jump: boolean; up: boolean; down: boolean }>({
      mode: 'reliable',
    });
    let direction: -1 | 1 = 1;
    let frames = 0;
    timers.push(
      setInterval(() => {
        if (frames++ % 30 === 0) direction = direction === 1 ? -1 : 1; // a second of walking each way
        input.data.moveX = direction;
        input.data.jump = false;
        input.data.up = false;
        input.data.down = false;
        input.send();
      }, TICK_MS),
    );
  }

  const stopWalking = setTimeout(() => timers.forEach(clearInterval), ms);
  stopWalking.unref(); // the walk ends by itself; it must not be what holds the process open

  return {
    walkers,
    async close(): Promise<void> {
      timers.forEach(clearInterval);
      clearTimeout(stopWalking);
      await Promise.allSettled(walkers.map((room) => room.leave(true)));
    },
  };
}

/** The server's own published tick cost, as any client sees it. */
export function readStats(room: Walker): TickStatsRead {
  // the sdk types a schema-less join's state as {}; the wire shape is TickStats
  const stats = (room.state as { stats?: TickStatsRead } | undefined)?.stats;
  return {
    p50Ms: stats?.p50Ms ?? 0,
    p95Ms: stats?.p95Ms ?? 0,
    playerCount: stats?.playerCount ?? 0,
  };
}

/** Block until a window has been published for a full crowd of `count` players (or `deadlineMs` runs out). */
export async function statsFor(
  room: Walker,
  count: number,
  deadlineMs = 30_000,
): Promise<TickStatsRead> {
  const deadline = Date.now() + deadlineMs;
  let stats = readStats(room);
  while (Date.now() < deadline && !(stats.playerCount === count && stats.p95Ms > 0)) {
    await wait(50);
    stats = readStats(room);
  }
  return stats;
}

async function main(): Promise<void> {
  const count = Number(process.argv[2] ?? 60);
  const ms = Number(process.argv[3] ?? 15_000);
  const server = await startTestServer();
  console.log(`bench: ${count} walkers, PORT ${server.port}, ${ms / 1000}s of walking`);

  let crowd: Crowd | undefined;
  try {
    crowd = await driveWalkers(server.port, count, ms);
    const stats = await statsFor(crowd.walkers[0]!, count);
    const verdict = stats.p95Ms <= TICK_P95_BUDGET_MS ? 'inside' : 'OVER';
    console.log(
      `[bench] ${stats.playerCount} players on the map — tick p50 ${stats.p50Ms.toFixed(2)}ms · ` +
        `p95 ${stats.p95Ms.toFixed(2)}ms (budget ${TICK_P95_BUDGET_MS}ms, ${verdict}) · ` +
        `${Math.round((TICK_STATS_WINDOW * TICK_MS) / 1000)}s per sample`,
    );
  } finally {
    await crowd?.close();
    await server.stop();
  }
}

// only the CLI run boots a server; importing the driver (capacity.test.ts) must stay side-effect free
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((err: unknown) => {
    console.error(String(err));
    process.exitCode = 1;
  });
}
