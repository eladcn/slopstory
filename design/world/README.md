# design/world — the world's look, the crowd, and the channels (PRD #25)

Problem: [PRD #25](https://github.com/eladcn/SlopStory/issues/25). The desktop-browser player has to look at
one screen and know *this is a game people would play* — a populated map with real animation, layered depth and
a nameable identity — and the outside visitor has to judge that from the README screenshot in ten seconds. The
five open questions in that PRD's last section are answered here, up front.

Everything in these mocks is generated from `frames.json` (the frame bitmaps as data) and rendered by
`sprites.css` (the same bitmaps as CSS gradient stacks, one layer per run of one colour). Nothing is hand-drawn
art, nothing is third-party, and the step-3 asset pipeline bakes `frames.json` into a committed atlas, so the
sheet the team is graded against and the bytes the client loads are the same source.

## The five answers

### 1. The grid stays 32 px. The map contract does not change.

`--tile: 32px`, `1 source px = 2 CSS px`, stage `1280 x 704` = 40 x 22 tiles — all unchanged, and
`design/system/tokens.css` stays the map contract with `packages/shared`.

The era's tiles are 90 x 60 images (mapleref, [Tile](https://mapleref.fandom.com/wiki/Tile)), but a tile *image*
is not a *grid*: those images are placed on free x/y coordinates against a foothold line, so the era was never
on a 90 x 60 lattice either. What makes the era read as the era — measured off the target mock, not asserted —
is (a) sprite height at 1.75 tiles so a head clears a body, (b) three or four parallax bands with real speed
separation, (c) multi-frame animation, (d) an ink silhouette on every body, (e) atmospheric perspective across
the bands. None of those is a grid size. The era itself proves the point the other way: its "Big Bang" re-cut
(Dec 2010, [release note](https://web.archive.org/web/20101221101326/maplestory.nexon.net/News/News.aspx?boardNo=103&contentNo=00AMI&pageIndex=1))
raised the canvas and re-drew the art; it did not change the unit a player moves in.

Changing the grid would move `TILE`, every platform in `MAIN_WORLD`, the jump arc that clears them, and both
merged designs, to buy nothing the list above does not already deliver. **Assumption:** the look survives a
32 px grid — this mock is the proof of it, and it is the cheapest place to discover otherwise.

### 2. The world's identity — `identity.html`, the screenshot the team is graded against

Our world, our names, no Nexon expression anywhere: **Fernhollow Glade**, a temperate mixed-wood glade; the
**Bramblet** mob; players named Pip, Jo, Nim, Tuk, Sable, Wren, Odo, Marel, Yarrow, Bram, Kestrel, Toma, Nessa.

The graded target is **State: target — day, a populated channel**. What a reviewer must be able to see in it,
and what makes it a game rather than eleven rectangles:

| Quality | Where it is |
| --- | --- |
| A crowd, not a demo | 13 named players + 4 Bramblets across two camera screens; roster reads `Players 13/64` |
| Depth | three parallax bands behind the play (far ridge, conifer ridge, near tree line) + a foreground grass band *in front of* the player |
| Silhouette | every body and every tree carries a 1 source-px ink ring; no body is a bare fill on the world |
| Animation | 20 hero frames in six sets (`idle`, `walk`, `jump`, `climb`, `attack`, `hurt`) and 8 mob frames in four (`idle`, `walk`, `hurt`, `die`) |
| Groundedness | an ink ellipse drop shadow under the feet that stays on the ground while the body is airborne |
| A place, not a void | tile-set ground (grass lip → loam → dark loam, seams at whole tiles) and 12 px platforms |
| Readability | bare ink-haloed name tags; gold is you, lilac is someone else |

The other states are the same screen under the conditions that will actually happen: `dusk` (a second mood,
proving the world is a *skin* and not one hard-coded palette), `high contrast` (the same crowd must be legible
on the accessibility skin), `sparse` (one player, one mob — the shadow and the tag isolated so they can be
judged alone), and the `scroll A` / `scroll B` pair (the camera moved one strip width, the wrap proof).

### 3. Sprite dimensions, pivots, frame counts, facing — `sprite-anatomy.html`

| Body | Source canvas | Drawn | Simulated box | Anchor |
| --- | --- | --- | --- | --- |
| Hero | **16 x 28 src** | `32 x 56` CSS (`--sprite-w/h`) | `24 x 48` (`PLAYER_W/H`, unchanged) | **bottom-centre** |
| Bramblet | **16 x 16 src** | `32 x 32` CSS (`--mob-w/h`, unchanged) | `24 x 48` (unchanged) | **bottom-centre** |

The art overhangs the box by 4 CSS px on each side and 8 above the head, feet on the box baseline. **The
hitbox is not an art decision**: physics keeps the box the Engineer shipped, so a re-draw can never move a hit
(this is the same rule PRD #20's mob art follows). `--sprite-anchor: bottom center` is mandatory — with a
feet anchor a jump needs no offset maths and a walk cycle cannot bob the feet.

Frame counts and cadence (from `frames.json`; the era's own sets are ~4-frame idle/walk per direction,
[order of magnitude](https://deepwiki.com/ekram21/PyGame-Maplestory/3.2-character-animation-system), and this
matches it):

| Set | Frames | Per frame | Reads as |
| --- | --- | --- | --- |
| `idle` | 4 | 240 / 240 / 240 / 120 ms | two still beats, a one-pixel breath, a blink |
| `walk` | 4 | 66 ms (15 fps) | contact → pass → contact → pass |
| `jump` | 4 | 120 / 140 / 140 / 100 ms | rise, hold, fall with legs reaching, land recovering the crouch |
| `climb` | 2 | 160 ms | hands and knees alternate: one hand high on the rail with the opposite knee on a rung, then the swap. The extended foot stays on the canvas bottom in both frames, so the feet anchor holds and no rung step shifts the hitbox |
| `attack` | 4 | 90 / 70 / 70 / 100 ms | wind-up, swing, hold, recover |
| `hurt` | 2 | 90 ms | knocked back one step, arms up |
| mob `idle` / `walk` | 2 / 4 | 260 ms / 90 ms | breathing; a leg shuffle |
| mob `hurt` | 1 | 90 ms | mouth open, ring flashes — the same `.mob--hit` treatment step 2 defined |
| mob `die` | 1 | 120 ms | collapses two source px under the fade that removes it |

Minimums are what the client must have; extra frames are additive. **No limb is thinner than 2 source px**
(1 CSS px would vanish at 2x on a fractional device-pixel ratio).

**Facing is 2-way mirrored**, one set drawn facing right, the other produced by `scaleX(-1)`
(`.sprite--left`). No vertical flip. The mob needs no facing at all: its face is symmetrical and looks at you,
so its walk set is a leg shuffle that reads from either side. This is a decision, not a limitation — it holds
as long as nothing is drawn that a mirror would break, and gear, weapons and marks are all out of PRD #25's
scope (brief item 3). If an item that must not be mirrored ever ships, the answer is a second drawn set for the
left-facing case, which is additive.

### 4. Name tag, drop shadow, parallax layers

**Name tag — bare, not boxed.** `--text-xs` (12 px), no panel, no background, `--nametag-gap` (4 src px) above
the sprite head: `bottom: 60px` from the anchor for a hero, `50px` for a mob. Colour is identity —
`--nameplate-local` (gold, 10.95:1 against the halo) for you, `--nameplate-remote` (lilac, 8.68:1) for anyone
else, `--mob-accent` (12.17:1) for a mob. Legibility comes from an eight-way 1 px ink halo plus a 2 px offset,
the same trick the avatar outline uses: cream or lilac straight on grass is 1.2–1.5:1, and the halo is what
carries it. A crowd of 64 boxed tags reads as a spreadsheet over the map; 64 bare haloed names read as the
world's own type. **Assumption** (from the render above, where 13 tags are legible on grass, loam and sky):
at 64 tags in one screen the tag needs a distance cut-off, and that is an Engineer's cull, not a design change.

**Drop shadow** — `--shadow-w` 24 x `--shadow-h` 6 CSS px, an ink ellipse at `--shadow-color`
(rgba ink at 0.42), centred on the anchor and drawn *on the ground under the body*, never under the body's
current pixels. It is the single cue that makes a jump read as a jump rather than a sticker moving in the sky
(visible in the `sparse` state, where Odo and Sable are airborne and their shadows are not). Fixed size for now
— squashing it with jump height is a later polish item, deliberately not in this spec.

**Parallax — three bands behind the play, one in front.** Factors and sizes (authored as source-px rect lists
in `frames.json`, tiled side by side; in the client this is one `TilemapGPULayer`/`SpriteGPULayer` per band with
per-member scroll factors, which is exactly the platform path PRD #25 requirement 6 asks for —
[Phaser 4 rendering concepts](https://phaser.io/tutorials/guides/rendering-concepts)):

| Band | Factor | Source strip | Job | Palette rule (atmospheric perspective) |
| --- | --- | --- | --- | --- |
| `pxl-far` | **0.15** | 320 x 56 src | the ridge that says "there is more world beyond" | palest, bluest, least internal contrast (1.95:1 vs sky-high, rim only 1.69:1) |
| `pxl-mid` | **0.35** | 320 x 48 src | conifer ridge, the recognisable silhouette | darker and greener than far by 1.51:1 |
| `pxl-near` | **0.60** | 320 x 34 src | near tree line, darkest thing above the ground | 3.99:1 vs sky; the trunk is 5.23:1 |
| world | **1.00** | tile sets + bodies | the play | full saturation |
| `pxl-fore` | **1.30** | 160 x 18 src | grass tufts in front of the player | darker than the grass it sits in front of (3.46:1) |

Rules the layers must obey, from the failure modes pixel-art references report
([Pixeli's parallax contract](https://pixeli.pebbly.space/knowledge/rules/62-parallax-backgrounds),
[the-pixel.art](https://the-pixel.art/articles/parallax-scrolling-pixel-art/),
[Comfy Engine](https://comfyengine.org/blog/pixel-art-backgrounds-parallax/)): every band's bottom edge is
**seated behind the ground band** (a band with a visible base reads as a floating sticker — the first defect
this design caught on its own render); strips are whole numbers of source px and each band's strip width is a
divisor of the scroll test, so a wrap lands on its own seam and cannot pop (proven by `scroll A`/`scroll B`);
nearer bands are darker, more saturated and have more internal contrast; three bands beat six busy ones —
depth comes from speed separation, not from count.

### 5. The channel list — `channels.html`

A channel is an independent instance of the same maps, so the screen promises exactly one thing: *the same
place, different people*. Title `Channels · Fernhollow Glade`, sub
`The same map, different players · 64 per channel`.

Each row is `Ch n`, a population meter, the number as `50/64`, and a state pill — `Open` (< 25%),
`Busy` (25–99%), `Full` (= `MAX_PLAYERS`). The population is the instance's real
`state.stats.playerCount` from task #29 — never a client guess — and a row you are standing in says
`You are here` in place of a pill. Footer: `↑ ↓ Choose · Enter Join · Esc Close` and
`Join channel n`. It opens with `C` from the playing screen, and unbidden when a join is rejected with the
server's own string, `Map is full` (task #30); that rejection is shown verbatim in the rejected state,
`Map is full — channel 4 has no room. Pick another.`, and the dialog stays open with the selection intact.

States: `success` (six channels, one selected), `loading` (skeleton rows, `Loading populations…`, Join
disabled — a number that has not arrived is never invented), `rejected` (the full-channel case above),
`error` (connection gone: rows keep their last-known numbers greyed as `--skeleton` with
`Last known populations · not live` and the only control is `Reconnect`), `high contrast`.
The rejected state selects **the channel that was rejected** and disables `Join channel n` (the server has
already said no to that one), while `You are here` stays on the channel the player is standing in — the two
labels are different facts and never point at the same row by accident.

## Flow

1. Player is in the map (step 1's screen). Presses `C`.
2. The playing screen dims to `--surface-scrim`; the dialog opens over it. The player is still in the world —
   nothing is torn down, and `Esc` returns with nothing changed.
3. Populations arrive from the server; rows fill in left to right as data lands.
4. `↑`/`↓` move the selection. The selection is a background change **and** a 2 px ink border, never colour
   alone.
5. `Enter` (or the primary button) joins. The client calls `joinOrCreate` with the chosen channel; on success
   the dialog closes and the roster rebuilds. On rejection the dialog stays open and the row says so.
6. `Esc` closes at any point.

## Crowd clearance (measured, not eyeballed)

The HUD panels are fixed by the merged step-1 design, so when a body and a panel collide **the crowd moves,
never the chrome**. Every sprite, name tag, drop shadow and mob bar in all six states was measured with
`getBoundingClientRect` against all four panels: the rule is a body's screen box must not intersect a panel's,
and at camera 640 the bottom-left controls panel occupies screen x 16–248, y 521–688.

One violation existed and is fixed: **Wren moved**, from world x 812 to **948** on the ground (32×56 body plus
its tag, which sits 60 px above the feet). At x 812 the camera put them at screen x 172 with the tag at
y 531–548 — inside the panel, so the name read as a label clipped in half. 948 also keeps clear of the
Bramblets at 908 and 1056 and leaves the ladder at 576 unblocked. The panel was not moved, resized or made
translucent. After the change: **zero** world-vs-panel and zero panel-vs-panel intersections in all six states.

## Screens

**identity.html** — the target screenshot, the dusk skin, high contrast, sparse, and the scroll A/B pair.
![target](identity-target-1280.png)
![dusk](identity-dusk-1280.png)
![high contrast](identity-high-contrast-1280.png)
![sparse](identity-sparse-1280.png)
![scroll A](identity-scroll-a-1280.png)
![scroll B](identity-scroll-b-1280.png)

**sprite-anatomy.html** — every frame of every set on the source grid at 10x, the pivot-and-shadow contract,
the mirrored facing, the four parallax strips with their factors and sizes, and the palette with its ratios.
![anatomy](sprite-anatomy-1280.png)

**channels.html** — the channel list in its five states.
![channels](channels-success-1280.png)
![channels loading](channels-loading-1280.png)
![channels rejected](channels-rejected-1280.png)
![channels error](channels-error-1280.png)
![channels high contrast](channels-high-contrast-1280.png)

**frames.json** — the frame bitmaps and the parallax rect lists, as data, for the step-3 generator.
**sprites.css** — the same bitmaps as CSS, so the mocks need no binary and the atlas has one source.

## Copy (exact)

`Channels · Fernhollow Glade` · `The same map, different players · 64 per channel` ·
`Loading populations…` · `Ch 1`…`Ch n` · `Open` · `Busy` · `Full` · `You are here` · `You were here` ·
`50/64` · `Join channel 2` · `↑ ↓ Choose · Enter Join · Esc Close` ·
`Map is full — channel 4 has no room. Pick another.` ·
`Disconnected — the channel list is not live.` · `Last known populations · not live` · `Reconnect` ·
`Fernhollow Glade` · `Ch 2 · 13/64` · `Players 13/64` · `You · Lv 4` · `HP 64 / 72` · `EXP 42%` · `Bramblet`

## Interactions and keyboard

- Playing screen gains one key: `C` opens the channel list (`H` still hides the controls hint; the movement
  keys are never captured by chrome — the same rule step 1 and step 2 set).
- In the dialog there are two focus stops, in this order: the `role="listbox"` itself (`tabindex="0"`, the
  arrow-key navigation owner per the ARIA listbox pattern) and the primary button. `↑`/`↓` move
  `aria-selected`; `Enter` on either commits; `Esc` closes. Focus is trapped while open and returned to the
  canvas on close. The listbox is a stop rather than `tabindex="-1"` because the **rejected** state disables
  the button — a dialog whose only control is disabled would otherwise have no focus stop at all and `Enter`
  would do nothing.
- Rejection keeps focus in the dialog and announces through `role="alert"`. The rejected row stays selected and
  the button labels it (`Join channel 4`, disabled) so the failure is about the thing the player picked; being
  standing in a channel (`You are here`) is a separate label and never the selection.
- Sprite animation is not an interaction, but it is time-based content: `prefers-reduced-motion` keeps the
  body on its first frame of each set (no flicker, no information lost — the animation is flavour, the position
  on screen is the state).

## Accessibility

- **Contrast (measured from the token hexes, not estimated):** channel dialog — title 14.19:1, population
  number 14.19:1 on panel / 11.54:1 on the selected row, `Ch n` label 8.10:1, `You are here` 9.00:1,
  `Map is full` 5.40:1, footer hint 5.18:1, pill/bar `Open` 9.26:1 · `Busy` 9.87:1 · `Full` 5.40:1,
  button label on gold 10.95:1, `kbd` label on chip 15.19:1. All clear AA for their size.
- **Non-text contrast (WCAG 1.4.11):** the selected row is a 2 px `--border-ink` edge as well as a raised
  fill; each population bar keeps its 2 px ink border, so a filled bar is still a shape on the ink track;
  the ink ring on every sprite is ≥ 2.3:1 against the lightest fill it wraps (hair 2.30:1) and 7.39:1 against
  grass, which is what carries a body over the world.
- **Colour is never the only signal (1.4.1):** `Open`/`Busy`/`Full` are a word *and* a pill dot *and* a bar
  length; "you are here" replaces the pill rather than recolouring it; a stale population is greyed *and*
  labelled `Last known populations · not live`.
- **Name tags are `aria-hidden`** in the client: they are decoration for sighted players, and the roster panel
  (`aria-label="Players in this channel"`) is the accessible list of who is here. A tag over your own head is
  no exception.
- **Channel list is the accessible path to the same fact the crowd shows**: it is a real listbox with real
  names-as-data, so "who is in channel 3" is answerable by keyboard and by a screen reader, not only by walking
  there and looking.
- The `high contrast` states are rendered, not promised: the same 13-player crowd and the same dialog must be
  legible with opaque ink panels and pure-white text.

## Reuses

`design/system/tokens.css` — `.stage`, `.panel`, `.pill` (+`--ok/--warn/--bad`), `.button` (+`--primary`,
`[disabled]`), `.kbd`, `.meter` (+`--sm`, `.meter__fill`, `.meter__value`), `.skeleton`, `.label`,
`.visually-hidden`, `.ground`, `.ladder`, `.avatar*`, `.mob`, `--surface-scrim` for the dialog scrim, and the
whole existing world/palette. `design/world/channels.html` adds no new component: it is a `.panel` dialog,
`.meter--sm` bars and `.pill`s. The `mob__bar` from `design/combat/` is the pattern this screen's population
bars follow.

## System changes (all additive; the map contract is untouched)

New tokens: `--hero-hair #6E4830`, `--hero-skin #F2C6A0`, `--hero-tunic #3E7AC4`,
`--hero-tunic-dark #2A5590`, `--hero-trousers #4A5680`, `--hero-boots #6B4A30`;
`--pxl-far #5E93BC` / `--pxl-far-hi #93C0D8` / `--pxl-mid #477783` / `--pxl-mid-hi #6FA3AC` /
`--pxl-near #28513F` / `--pxl-near-hi #46795F` / `--pxl-trunk #46342A` / `--pxl-fore #24562A` (plus dusk
variants that keep the darker-than-the-sky ordering: 1.17 / 1.33 / 1.58);
`--sprite-w 32px`, `--sprite-h 56px`, `--sprite-anchor bottom center`, `--mob-src 16px`,
`--shadow-w 24px`, `--shadow-h 6px`, `--shadow-color rgba(23,16,41,.42)`, `--nametag-gap 4px`.

New classes: `.sprite`, `.sprite--mob`, `.sprite--left`, `.shadow`, `.pxl-row`, `.pxl`, `.nametag`
(`--local` / `--remote`), `.meter__fill--open|busy|full|stale`.

Two **corrections** to shipped system rules, both found by rendering these mocks:

1. `.meter__fill` gained `display: block`. It is applied to a `<span>` in the channel list (and any client
   markup that uses a span), and `height: 100%` does nothing to an inline box — the bars rendered empty. No
   shipped screen draws a meter with a span fill, so nothing already merged changes.
2. The `[data-skin="dusk"]` parallax values were set here for the first time (they did not exist before).

No token is renamed or repurposed; `--tile`, `--stage-w/h`, `--avatar-w/h`, `--mob-w/h`, `--platform-h` and
`--pixel` are exactly as merged.

## Decisions (reversible, with the assumption they rest on)

1. **32 px grid stays.** Assumption above (§1). Cheapest reversal: one constant in `tokens.css` + `TILE` in
   `packages/shared`, before step 6 — which is why it is answered now.
2. **Hero art is 16 x 28 src (32 x 56 CSS) over a 24 x 48 box.** Assumption: art size is not hitbox size, so
   the era's 1.75-tile-tall hero can ship without touching physics. Reversible by changing `heroCanvas` in
   `frames.json` and re-deriving `sprites.css` from it — the two are the committed source, so nothing else moves.
3. **2-way mirrored facing.** Assumption: nothing mirrored-breaking ships in this PRD. Additive reversal.
4. **4 frames per set** (2 for mob idle, 1–2 for mob hurt/die). Assumption: matches the era's order of
   magnitude and one walk cycle at 15 fps reads as running. `frames.json` is data — more frames later cost
   atlas bytes, not code.
5. **Bare ink-haloed name tags, not boxed.** Assumption (from the render): a halo carries 12px text over grass,
   loam and sky at 8.7–12.2:1 against the halo, and 64 boxes would bury the map. Reversible to boxed tags by
   giving `.nametag` a background — one rule.
6. **Three back bands + one foreground band, at 0.15 / 0.35 / 0.60 / 1 / 1.3.** Assumption: three is the
   consensus sweet spot and separation matters more than count; the foreground band is what makes a crowd read
   as *in the world* rather than on it. Reversible per band; each is one layer.
7. **`C` opens the channel list; `Esc` closes it; the list is a modal dialog over the live map.** Assumption:
   the era's channel selection is a screen you come back from, and the player must never lose the map they are
   standing in. Costs one key binding.
8. **Population buckets 25% / 100% for Open / Busy / Full.** Assumption: those are legible thresholds for a
   player choosing where to stand; they are display-only labels, and the number is always printed next to them,
   so the thresholds cannot mislead.
9. **Placeholders stay runtime-drawn until step 3.** These mocks are CSS because `design/` holds mocks; the
   atlas generator arrives with the step that deletes `BootScene.create`'s rects.

## Out of scope

Everything PRD #25 puts out of scope: more than one world, world select, accounts, trading, an economy, guilds,
parties, chat, loot/inventory/currency/shops (brief item 3), portals and quests (item 4), jobs/skills/boss
(item 5), sound, phones. Also out: equipment changing the sprite's appearance (item 3 — which is when the
mirrored-facing decision gets re-tested), shadow squash with jump height, weather/night skins beyond `dusk`,
interest management or any crowd-culling algorithm (the bench decides whether that item exists), and any
per-frame art generation.

## Borrowed from

- Era facts, cited in the PRD and used here as *qualities to hit, never as expression to copy*: 90 x 60 tile
  images placed free-form (mapleref [Tile](https://mapleref.fandom.com/wiki/Tile)); ~4-frame idle/walk sets per
  direction ([PyGame-Maplestory animation system](https://deepwiki.com/ekram21/PyGame-Maplestory/3.2-character-animation-system),
  fan implementation, order of magnitude only); channels as where you find players
  ([Nexon support](https://support-maplestory.nexon.com/hc/en-us/articles/204737355)); `CHANNEL_LOAD: 100` as a
  mature-server number we deliberately do not claim
  ([Cosmic config](https://github.com/P0nk/Cosmic/blob/master/config.yaml)); Big Bang as evidence that the era
  re-cut art rather than enlarging pixels.
- Parallax authoring contract: [Pixeli — Parallax backgrounds](https://pixeli.pebbly.space/knowledge/rules/62-parallax-backgrounds)
  (seams, wrap pops, hovering bases, speed separation), [the-pixel.art](https://the-pixel.art/articles/parallax-scrolling-pixel-art/)
  (few bands with clear jobs beat many busy ones), [Comfy Engine](https://comfyengine.org/blog/pixel-art-backgrounds-parallax/)
  (atmospheric perspective: further = closer to the sky's value, less saturated, less internal contrast),
  [Neverknights](https://neverknights.de/en/tutorials/parallax-backgrounds-pixel-art/) (sky/far/mid/world/foreground
  decomposition), [FreePixel](https://freepixel.art/blog/how-to-add-parallax-scrolling-backgrounds-pixel-art-game/)
  (0.2–0.3 class ratios), [Godot parallax docs](https://docs.godotengine.org/en/stable/tutorials/2d/2d_parallax.html)
  (per-layer scroll ratios as data).
- Platform: [Phaser 4 rendering concepts](https://phaser.io/tutorials/guides/rendering-concepts) —
  `TilemapGPULayer` / `SpriteGPULayer` with per-member scroll factors is the path requirement 6 asks for, and
  the reason the mock's band model (one depth band = one tiling strip) maps to it one-for-one.
- Accessibility: [WCAG 1.4.1 Use of Color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html),
  [1.4.11 Non-text Contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html),
  [ARIA 1.2 listbox pattern](https://www.w3.org/TR/wai-aria-1.2/#listbox).
