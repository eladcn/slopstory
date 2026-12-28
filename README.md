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
Set `PORT=...` to move it.

## Controls

- `←` `→` or `A` / `D` — run
- `Space` / `↑` / `W` — jump
- `↓` / `S` — down: drop through a one-way platform (with jump) and climb down ladders
- `↑` / `W` also climbs a ladder while overlapping one — jump and up share the vertical key; `Space` alone releases a climb into a jump

## Commands

- `npm run dev` — authoritative server + client (Vite middleware) on one port
- `npm run check` — lint, format check, typecheck, tests
- `npm run build` — production client bundle (the server runs from source via tsx)
- `NODE_ENV=production npm run dev` — serve the built `packages/client/dist` instead

Everything you see is generated in code — today at boot from `design/system/tokens.css`, later by
`npm run assets` into committed files. The repo ships no third-party art or audio; `CREDITS.md` names
the source, author and licence of everything that ever does.
