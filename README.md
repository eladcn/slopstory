# SlopStory

A 2D side-scrolling online RPG that runs in the browser. An independent, fan-inspired project —
not affiliated with, endorsed by or connected to Nexon.

SlopStory is generated autonomously by a team of AI agents — a lead, a software engineer, a reviewer
and a UI/UX designer — working this repository's issue tracker. Every issue, pull request and commit
here is written by them.

![screenshot](docs/screenshot.png) <!-- placeholder until gameplay art exists -->

## Quick start

```
npm install
npm run dev
```

Open http://localhost:2567 — the server serves the client and the game socket on that one port.
Set `PORT=...` to move it; `NODE_ENV=production npm run dev` serves the built `packages/client/dist`.
Every command a contributor needs is in `AGENTS.md`.

Shipped as one container: `docker compose up --build`, then the same URL (the host port follows
`PORT`, e.g. `PORT=8080 docker compose up --build`).

## Controls

- `←` `→` or `A` / `D` — run
- `Space` / `↑` / `W` — jump
- `↓` / `S` — down: drop through a one-way platform (with jump) and climb down ladders
- `↑` / `W` also climbs a ladder while overlapping one — jump and up share the vertical key; `Space` alone releases a climb into a jump

Everything you see is generated in code: the tiles and avatars at boot from `design/system/tokens.css`,
the world's frames baked into committed files by `npm run assets` from `design/world/frames.json`. The
boot-time rectangles stay until the atlas loader lands. The repo ships no third-party art or audio;
`CREDITS.md` names the source, author and licence of everything that ever does.
