# SlopStory

One npm-workspaces monorepo, three packages:

- `packages/shared` — the rules: constants, world layout, the client→server protocol and the
  movement simulation. Zero runtime deps. `stepPlayer` runs on the server and in the client's local
  prediction; constants and protocol types are imported by both.
- `packages/server` — Colyseus authoritative room (`map`) + express on a single port
  (`@colyseus/ws-transport` owns the shared HTTP server's upgrade event, with a short keepalive that
  reaps hard-killed tabs). Fixed-timestep simulation fed by the declared input schema: one frame per
  tick via `next({idle})`, range-cleaned by `sanitizeInput`, bounded per client by `bufferMaxSize`.
- `packages/client` — Phaser 4 + Vite. The local avatar is predicted with the shared `stepPlayer`,
  remote avatars are lerped by the SDK; the only client→server message is the declared input.

## Commands

- `npm run dev` — server (tsx) with the Vite dev middleware, one port (default 2567, `PORT=` to change)
- `npm run check` — `lint`, `format:check`, `typecheck`, `test`
- `npm run build` — Vite build of the client; the server has no build step
- `npm run commit` — commitizen prompt

## Conventions

- Conventional commits (`npm run commit`), enforced by commitlint on `commit-msg`.
- TypeScript strict, ESM (`"type": "module"`) everywhere; versions live in the root `devDependencies`.
- The server is the only authority: the client never mutates state, it sends declared input frames.
- All visuals are drawn in code (`generateTexture`) — no binary assets in the repo.
