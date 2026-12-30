# Credits

There are no third-party art or audio assets in this project. Every visual — the ground tiles, the
ladders and the player avatars — is generated in code by the team at boot
(`packages/client/src/scenes/BootScene.ts`, drawing the colours declared in
`design/system/tokens.css`), and the world's frames by a build step into the committed files below.
Art that does ship arrives as committed files, each listed below with its source, author and licence.

Font and engine credits: Phaser (MIT), Colyseus (MIT), Vite (MIT), Express (MIT).

The committed atlas files are baked by `packages/client/tools/generate-assets.ts` out of
`design/world/frames.json` (colour codes from `design/world/sprites.css`, values from
`design/system/tokens.css`). Author: this team. Licence: MIT. No third-party licence needed. A
licensed art pack that replaces a frame gains its own source, author and licence in the PR that adds
it.

- `packages/client/public/assets/world.png` — the atlas, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json`.
- `packages/client/public/assets/world.json` — where each frame sits in the atlas, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json`.
- `packages/client/public/assets/atlas-manifest.json` — the art files the atlas was baked from, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json`.
