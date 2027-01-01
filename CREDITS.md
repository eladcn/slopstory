# Credits

Every visual in this project is generated in code by the team: the hero stands, walks, jumps, climbs and
swings on the atlas's own frames, and everything else the world shows — its tiles, its ladder rungs and
the mob — arrives as committed files, listed below with its source, author and licence. Nothing is drawn
by the game itself at boot any more. The committed files the team did not make are the map's theme and
the hit and kill stings, named in the same list.

Font and engine credits: Phaser (MIT), Colyseus (MIT), Vite (MIT), Express (MIT).

The committed atlas files are baked by `packages/client/tools/generate-assets.ts` out of two kinds of
source. The designed frames come from `design/world/frames.json` (colour codes read from
`design/world/sprites.css`, values from `design/system/tokens.css`) — the hero's own idle, walk, jump,
climb and attack frames among them, which are the art the body now wears, their set order and per-frame
cadence baked into the manifest beside them. The four world textures
`ground-cap`, `loam-tile`, `ladder-tile` and `mob-slime` are generator-owned recipes: their rects are
written in the generator and every colour is still a `design/system/tokens.css` `:root` token, so
`design/world/frames.json` names none of them. Those four cells bake at drawn (CSS) pixel size —
a tile repeats at its own size and the mob's height feeds the seat maths — while every designed frame
bakes at source-pixel size. Author: this team. Licence: MIT. No third-party licence needed. A
licensed art pack that replaces a frame gains its own source, author and licence in the PR that adds
it.

- `packages/client/public/assets/world.png` — the atlas, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json` (the designed frames) and `design/system/tokens.css` (the four world recipes).
- `packages/client/public/assets/world.json` — where each frame sits in the atlas, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json` (the designed frames) and `design/system/tokens.css` (the four world recipes).
- `packages/client/public/assets/atlas-manifest.json` — the art files the atlas was baked from, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json` (the designed frames) and `design/system/tokens.css` (the four world recipes).
- `packages/client/public/assets/audio/fernhollow-glade.ogg` — the map theme, fetched from `https://opengameart.org/content/15-melodic-rpg-chiptunes` (15 Melodic RPG Chiptunes) as `rpgchip03_town.ogg` and renamed to the map's own name. Author: Aureolus_Omicron. Licence: CC0 ("CC0. No credit required").
- `packages/client/public/assets/audio/hit.wav` — the hit sting, taken from `Rise03.aif` inside `SoundPack01.zip` of `Level up, power up, Coin get (13 Sounds)` (`https://opengameart.org/content/level-up-power-up-coin-get-13-sounds`); the committed bytes are a stdlib 24→16-bit re-mint of that file. Author: wobbleboxx. Licence: CC0.
- `packages/client/public/assets/audio/kill.wav` — the kill sting, taken from `Downer01.aif` inside `SoundPack01.zip` of `Level up, power up, Coin get (13 Sounds)` (`https://opengameart.org/content/level-up-power-up-coin-get-13-sounds`); the committed bytes are a stdlib 24→16-bit re-mint of that file. Author: wobbleboxx. Licence: CC0.
