# Credits

Every visual in this project is generated in code by the team: the hero stands, walks, jumps, climbs and
swings on the atlas's own frames, and so does the mob, on the same frames sheet; everything else the world
shows — its tiles and its ladder rungs — arrives as committed files, listed below with its source, author
and licence. Nothing is drawn by the game itself at boot any more. The one committed file the team did not
make is the map's theme, named in the same list.

Font and engine credits: Phaser (MIT), Colyseus (MIT), Vite (MIT), Express (MIT).

The committed atlas files are baked by `packages/client/tools/generate-assets.ts` out of two kinds of
source. The designed frames come from `design/world/frames.json` (colour codes read from
`design/world/sprites.css`, values from `design/system/tokens.css`) — the hero's own idle, walk, jump,
climb and attack frames and the mob's idle, walk, hurt and die frames among them, which are the art the
bodies now wear, their set order and per-frame cadence baked into the manifest beside them. The three world
textures `ground-cap`, `loam-tile` and `ladder-tile` are generator-owned recipes: their rects are
written in the generator and every colour is still a `design/system/tokens.css` `:root` token, so
`design/world/frames.json` names none of them. Those three cells bake at drawn (CSS) pixel size — a tile
repeats at its own size — while every designed frame bakes at source-pixel size and is drawn up to the CSS
size its own canvas declares. Author: this team. Licence: MIT. No third-party licence needed. A
licensed art pack that replaces a frame gains its own source, author and licence in the PR that adds
it.

- `packages/client/public/assets/world.png` — the atlas, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json` (the designed frames) and `design/system/tokens.css` (the three world recipes).
- `packages/client/public/assets/world.json` — where each frame sits in the atlas, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json` (the designed frames) and `design/system/tokens.css` (the three world recipes).
- `packages/client/public/assets/atlas-manifest.json` — the art files the atlas was baked from, baked by `packages/client/tools/generate-assets.ts` from `design/world/frames.json` (the designed frames) and `design/system/tokens.css` (the three world recipes).
- `packages/client/public/assets/audio/fernhollow-glade.ogg` — the map theme, fetched from `https://opengameart.org/content/15-melodic-rpg-chiptunes` (15 Melodic RPG Chiptunes) as `rpgchip03_town.ogg` and renamed to the map's own name. Author: Aureolus_Omicron. Licence: CC0 ("CC0. No credit required").
- `packages/client/public/assets/audio/hit.wav` — the hit sting, from the pack `Level up, power up, Coin get (13 Sounds)` (`SoundPack01.zip`), fetched from `https://opengameart.org/content/level-up-power-up-coin-get-13-sounds` as `Rise02.aif` and renamed to the event's own name. Not verbatim pack bytes: a re-mint of that 24-bit AIFF as a 16-bit PCM WAV (an arithmetic 24-to-16 sample shift), produced by `packages/client/tools/remint-aiff.ts` rather than by hand. Author: wobbleboxx. Licence: CC0 ("CC0. No credit required").
- `packages/client/public/assets/audio/kill.wav` — the kill sting, from the same pack `Level up, power up, Coin get (13 Sounds)` (`SoundPack01.zip`), fetched from `https://opengameart.org/content/level-up-power-up-coin-get-13-sounds` as `Coin01.aif` and renamed to the event's own name. Not verbatim pack bytes: a re-mint of that 24-bit AIFF as a 16-bit PCM WAV (an arithmetic 24-to-16 sample shift), produced by `packages/client/tools/remint-aiff.ts` rather than by hand. Author: wobbleboxx. Licence: CC0 ("CC0. No credit required").
- `packages/client/public/assets/audio/death.wav` — the death sting, from the same pack `Level up, power up, Coin get (13 Sounds)` (`SoundPack01.zip`), fetched from `https://opengameart.org/content/level-up-power-up-coin-get-13-sounds` as `Downer01.aif` and renamed to the event's own name. Not verbatim pack bytes: a re-mint of that 24-bit AIFF as a 16-bit PCM WAV (an arithmetic 24-to-16 sample shift), produced by `packages/client/tools/remint-aiff.ts` rather than by hand. Author: wobbleboxx. Licence: CC0 ("CC0. No credit required").
- `packages/client/public/assets/audio/respawn.wav` — the respawn sting, from the same pack `Level up, power up, Coin get (13 Sounds)` (`SoundPack01.zip`), fetched from `https://opengameart.org/content/level-up-power-up-coin-get-13-sounds` as `Rise06.aif` and renamed to the event's own name. Not verbatim pack bytes: a re-mint of that 24-bit AIFF as a 16-bit PCM WAV (an arithmetic 24-to-16 sample shift), produced by `packages/client/tools/remint-aiff.ts` rather than by hand. Author: wobbleboxx. Licence: CC0 ("CC0. No credit required").
