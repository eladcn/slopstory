import express from 'express';
import { matchMaker } from '@colyseus/core';
import { MAX_CHANNELS } from '@slopstory/shared';

export interface ChannelRow {
  channel: number;
  players: number;
}

/**
 * One row per channel, always all `MAX_CHANNELS` of them, ascending; a channel nobody joined reads 0.
 * Populations come from each room's own live state — never a socket count, never a guess.
 */
export async function listChannels(): Promise<ChannelRow[]> {
  const populations = new Map<number, number>();

  for (const cached of await matchMaker.query({ name: 'map' })) {
    if (cached.metadata?.world !== 'main') continue;
    // the live instance is the authority on its own channel and roster; the listing covers a room on another process
    const local = matchMaker.getLocalRoomById(cached.roomId) as
      | {
          channel?: number;
          state?: { players?: { size: number }; stats?: { playerCount?: number } };
        }
      | undefined;
    const channel = local?.channel ?? Number(cached.metadata.channel);
    if (!Number.isInteger(channel) || channel < 1 || channel > MAX_CHANNELS) continue;

    // stats.playerCount is re-published only every TICK_STATS_WINDOW ticks (~5 s); players.size is the
    // very roster that number is computed from, so it is the one that answers within a second
    const state = local?.state;
    populations.set(channel, state?.players?.size ?? state?.stats?.playerCount ?? 0);
  }

  return Array.from({ length: MAX_CHANNELS }, (_, index) => {
    const channel = index + 1;
    return { channel, players: populations.get(channel) ?? 0 };
  });
}

// ponytail: six rooms, one query per request — add a cache when query() is the slow part
export function createChannelsRouter(): express.Router {
  const router = express.Router();
  router.get('/', async (_req, res) => {
    res.json(await listChannels());
  });
  return router;
}
