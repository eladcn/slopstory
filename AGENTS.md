# SlopStory

One npm-workspaces monorepo, three packages:

- `packages/shared` — the rules: constants, world layout, the client→server protocol and the
  movement simulation. Zero runtime deps. It runs on the server only for now; the client imports
  constants and the protocol types from it.
- `packages/server` — Colyseus authoritative room (`map`) + express on a single port
  (`@colyseus/ws-transport` owns the shared HTTP server's upgrade event). Fixed-tick simulation,
  every client message goes through `sanitizeInput` and a rate limit.
- `packages/client` — Phaser 4 + Vite. Renders server state and sends input only; no prediction.

## Commands

- `npm run dev` — server (tsx) with the Vite dev middleware, one port (default 2567, `PORT=` to change)
- `npm run check` — `lint`, `format:check`, `typecheck`, `test`
- `npm run build` — Vite build of the client; the server has no build step
- `npm run commit` — commitizen prompt

## Conventions

- Conventional commits (`npm run commit`), enforced by commitlint on `commit-msg`.
- TypeScript strict, ESM (`"type": "module"`) everywhere; versions live in the root `devDependencies`.
- The server is the only authority: the client never mutates state, it sends `input` messages.
- All visuals are drawn in code (`generateTexture`) — no binary assets in the repo.
