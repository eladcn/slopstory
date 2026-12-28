import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import express from 'express';
import { MapRoom } from './MapRoom';

// ponytail: tsx is the runtime in dev and prod, so the server needs no build step
const PORT = Number(process.env.PORT ?? 2567);
const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client');
const clientDist = path.join(clientRoot, 'dist');
const indexHtml = path.join(clientDist, 'index.html');

const httpServer = http.createServer();
const transport = new WebSocketTransport({ server: httpServer });

const server = new Server({
  transport,
  greet: false,
  express: async (app) => {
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
          // hmr: false — the Colyseus WS transport owns the shared HTTP server's upgrade event.
          hmr: false,
        },
        appType: 'spa',
        logLevel: 'warn',
      });
      app.use(vite.middlewares);
    }
  },
});

server.define('map', MapRoom);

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
server.listen(PORT).catch(fatal);
