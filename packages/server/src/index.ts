import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import express from 'express';
import { PING_INTERVAL_MS, PING_MAX_RETRIES } from '@slopstory/shared';
import { MapRoom } from './MapRoom';
import { createChannelsRouter } from './channels';
import { getStore } from './auth/store';
import { createAuthRouter, createCharacterRouter } from './auth/routes';

// ponytail: tsx is the runtime in dev and prod, so the server needs no build step
const PORT = Number(process.env.PORT ?? 2567);
const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client');
const clientDist = path.join(clientRoot, 'dist');
const indexHtml = path.join(clientDist, 'index.html');

const httpServer = http.createServer();
const transport = new WebSocketTransport({
  noServer: true,
  pingInterval: PING_INTERVAL_MS,
  pingMaxRetries: PING_MAX_RETRIES,
});

// The transport claims every upgrade it is handed; on this shared port Vite's dev middleware must keep
// its two HMR subprotocols. `attachToServer`'s filter is the supported way to leave those alone.
const isViteHmr = (req: http.IncomingMessage): boolean =>
  (req.headers['sec-websocket-protocol'] ?? '')
    .split(',')
    .some((protocol) => protocol.trim() === 'vite-hmr' || protocol.trim() === 'vite-ping');
transport.attachToServer(httpServer, { filter: (req) => !isViteHmr(req) });

const server = new Server({
  transport,
  greet: false,
  express: async (app) => {
    getStore();
    app.use('/auth', createAuthRouter());
    app.use('/character', createCharacterRouter());
    app.use('/channels', createChannelsRouter());
    if (process.env.NODE_ENV === 'production') {
      app.use(express.static(clientDist));
      app.get('/', (_req, res) => res.sendFile(indexHtml));
      app.get('/{*splat}', (_req, res) => res.sendFile(indexHtml));
    } else {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        root: clientRoot,
        server: {
          middlewareMode: true,
          hmr: { server: httpServer },
        },
        appType: 'spa',
        logLevel: 'warn',
      });
      app.use(vite.middlewares);
    }
  },
});

// filterBy is what makes a {channel} join match anything at all; sortBy names the metadata key VERBATIM,
// because LocalDriver's applySort never splits on '.' — together they send a no-option join to the lowest channel.
// No third argument of default options: handleCreateRoom merges handler options LAST and would overwrite the client's.
server.define('map', MapRoom).filterBy(['channel']).sortBy({ channel: 1 });

let failed = false;
function fatal(err: unknown): void {
  if (failed) return;
  failed = true;
  const code = (err as { code?: string } | undefined)?.code;
  console.error(
    `FATAL: server could not start on PORT=${PORT}${code ? ` (${code})` : ''}. ` +
      `Free the port or set PORT=<other port> and run npm run dev again.`,
  );
  process.exit(1);
}

httpServer.on('error', fatal);
// channel 1 exists before the first join, so a no-option join always lands on it regardless of what got made
// first; createRoom is unconditional, so ask first — a second channel-1 room would make the list report 0
server
  .listen(PORT)
  .then(async () => {
    if (!(await matchMaker.findOneRoomAvailable('map', { channel: 1 })))
      await matchMaker.createRoom('map', { channel: 1 });
  })
  .catch(fatal);
