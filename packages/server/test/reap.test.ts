import { PING_INTERVAL_MS, PING_MAX_RETRIES } from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node 22 ships a global WebSocket that answers pings inside the runtime with no hook; the SDK
// prefers it over `ws`. Drop it so client B's socket is a `ws` one whose pong we can stop.
delete (globalThis as { WebSocket?: unknown }).WebSocket;
const { Client } = await import('@colyseus/sdk');

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer();
}, 60_000);

afterAll(async () => {
  await server?.stop();
});

interface Socket {
  setAutoPong?: (value: boolean) => void;
  pong?: (data?: unknown, mask?: unknown, cb?: (err?: Error) => void) => void;
  readyState?: number;
}

function socketOf(client: { connection: { transport: unknown } }): Socket {
  const socket = (client.connection.transport as { ws?: Socket }).ws;
  if (!socket) throw new Error('client has no ws socket to silence');
  return socket;
}

describe('ws keepalive', () => {
  it('reaps a client that stops answering pings, in under a second', async () => {
    const base = BASE_URL(server.port);
    const a = await new Client(base).joinOrCreate('map');
    const b = await new Client(base).joinOrCreate('map');
    try {
      for (let i = 0; i < 100 && !a.state.players.has(b.sessionId); i++) await wait(20);
      expect(a.state.players.has(b.sessionId)).toBe(true);

      const ws = socketOf(b);
      expect(ws.readyState).toBe(1); // OPEN — this is a stopped heartbeat, never a consented close

      if (typeof ws.setAutoPong === 'function') ws.setAutoPong(false);
      // this ws build has no setAutoPong (only the constructor option): shadow pong and send nothing back
      else if (typeof ws.pong === 'function') ws.pong = () => {};
      else
        throw new Error('cannot stop answering pings: neither ws.setAutoPong nor ws.pong exists');

      const started = Date.now();
      while (a.state.players.has(b.sessionId) && Date.now() - started < 5000) await wait(10);
      const elapsed = Date.now() - started;
      console.log(
        `[reap] ${b.sessionId} stopped answering pings; gone from the room in ${elapsed}ms ` +
          `(limit ${PING_INTERVAL_MS * (PING_MAX_RETRIES + 2)}ms)`,
      );

      expect(a.state.players.has(b.sessionId)).toBe(false);
      expect(elapsed).toBeLessThan(1000);
      expect(elapsed).toBeLessThan(PING_INTERVAL_MS * (PING_MAX_RETRIES + 2));
    } finally {
      await Promise.allSettled([a.leave(true), b.leave(true)]);
    }
  }, 60_000);
});
