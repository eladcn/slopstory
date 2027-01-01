# SlopStory style guide — the design system (`design/system/`)

Step 1's first deliverable, per the Lead's brief: palette, tile and sprite size, HUD look.
`tokens.css` is the machine-readable form of everything here and is the product's only UI
stylesheet; `components.html` draws every core component in every state. Screens elsewhere
under `design/` link `tokens.css` and name tokens — they never invent values.

**User and goal (one line):** a desktop browser player who opens the game twice wants to read
where they are, whether they are connected, and who else is in the map, without ever taking
their eyes off the characters to work out what the interface is saying.
`Assumption:` the team itself is the Step-1 player (PRD #1, "Who has it"); no external playtest
has been run, so nothing here is research — it is genre convention plus measured contrast.

## 1. The grid: tile and sprite size

The world is authored at 16 source pixels per tile and shown at **2x** — one source pixel is
exactly 2 CSS pixels. Every UI size is a whole number of source pixels, so no element lands on
a half pixel and pixel art stays crisp when it replaces the placeholders. (Up-scaling with
nearest filtering at an integer factor is the standard recipe; see MDN, "Crisp pixel art look
with image-rendering".)

| Token | Value | Meaning |
| --- | --- | --- |
| `--pixel` | 2px | 1 source pixel on screen |
| `--tile` | 32px | 1 map tile (16 source px × 2) |
| `--stage-w` × `--stage-h` | 1280 × 704px | the viewport: **40 × 22 tiles** exactly |
| `--avatar-w` × `--avatar-h` | 24 × 48px | placeholder avatar and future hero sprite (12 × 24 src) — 0.75 × 1.5 tiles |
| `--avatar-outline` | 2px | ink outline around any avatar |
| `--mob-w` × `--mob-h` | 32 × 32px | the mob **as drawn**: one tile (16 × 16 src px). The simulated box stays 24 × 48 — the art overhangs it 4px a side, feet on the baseline, so a hitbox is never an art decision (`design/combat/`) |
| `--meter-h` / `--meter-h-sm` | 12 / 8px | a meter in a panel / a meter floating over a mob |
| `--platform-h` | 12px | one-way platform visual (8px grass lip + 4px loam) |
| `--ladder-w` | 32px | one tile wide; 4px rails, 4px rungs on an 8px gap |
| `--icon-sm/md/lg` | 16 / 24 / 32px | 8 / 12 / 16 src px |

`--stage-h` is 704, not 720, because 704 = 22 tiles and 720 would leave half a tile of world
cut off. The stage is a fixed box, letterboxed on `--page-bg` and never stretched to a
fractional size — a fractional scale blurs pixel art (integer-scale rationale: Nerulio,
"Game UI Scale Preview"). Widths below 1280 crop the letterbox rather than scale the stage;
phones are out of scope (team brief).

`Assumption / decision (reversible):` `--tile` = 32 CSS px is the map contract. `packages/shared`
must agree on tile size before `MAIN_WORLD` is authored; changing it later is one constant.

## 2. Palette

One dark plum-ink chrome family, one bright day world family, and five state colours. The
chrome is always seated on an ink scrim or panel, never on the world directly — a flat UI fill
on the sky measures under 3:1 and disappears.

**World (day = "Fernhollow Glade", our own original map name):** `--world-sky` #5FB6E8,
`--world-sky-high` #8FD0F0, `--world-cloud` #DCF1FB, `--world-hill-far` #6FA98C,
`--world-hill-near` #4E8F72, `--world-grass` #57B94B, `--world-grass-light` #8FE36B,
`--world-grass-dark` #2F7A2C, `--world-loam` #6B4A2F, `--world-loam-light` #8A6440,
`--world-loam-dark` #4A3220, `--world-stone` #7A7A92, `--world-stone-dark` #55556B,
`--world-ladder-rail` #A9743F, `--world-ladder-rung` #C79355.

**Chrome:** `--page-bg` #12101E (letterbox), `--surface-panel` #2A2140,
`--surface-raised` #3A2E57, `--surface-sunken` #171029, `--surface-scrim` rgba(23,16,41,.82),
`--surface-chip` #FFF7E8, `--border-ink` #171029.

**Text:** `--text-primary` #FFF7E8, `--text-secondary` #C3B8E0, `--text-muted` #9C90C4,
`--text-on-accent` #171029, `--text-on-chip` #241C38.

**State / accent:** `--accent-gold` #F2C14E (level, our own currency, the important number),
`--accent-gold-deep` #C9962F, `--state-success` #7BE08A, `--state-warning` #FFC94D,
`--state-danger` #FF6B5A, `--state-danger-fill` #C33A26, `--state-focus` #8FE8FF,
`--meter-track` #171029, `--meter-hp` #E4573D, `--meter-mp` #4FA3E8, `--meter-xp` #F2C14E,
`--skeleton` #3A2E57, `--skeleton-hi` #4B3D70.

**Player identity:** `--avatar-local` #FFE07A (you, gold), `--avatar-remote` #B7A6FF (anyone
else, lilac), `--avatar-dead` #6B6480 (your own body while dead — identity colour drained, outline
kept). The rule is that the same colour identifies a player everywhere — avatar fill,
nameplate text, roster swatch — so a second player is legible as *who* before it is legible as
*what* (per-player colour linking in shared-screen side-scrollers: Korean game-UI conventions
roundup, promptdict/게임 UI 문법).

**Mob identity** (added with `design/combat/`): `--mob-body` #2F8C8C, `--mob-body-dark` #1F5F60
(underside — interior shading only, never the edge), `--mob-accent` #8FE0E0 (spikes, and the mob's
name in the HUD), `--mob-eye` #FFF7E8. The mob is deliberately the one cool hue in a warm-green
world: gold and lilac already mean "player", and grass, loam, stone and ladder wood all mean
"scenery". Like the avatars, its bare fill is not legible on the world (1.6:1 on grass, ~1.0:1 on
hill, stone and wood) and the 2px ink outline is what carries it — no mob ships without one.

`--meter-hp-low` is `--state-danger` by reference: a nearly-empty HP bar is the same red as a
failure, and the label changes to `HP · LOW` in words so the hue is never the only signal.

**Measured contrast (WCAG AA needs 4.5:1 text, 3:1 for meaningful graphics — SC 1.4.11):**

| Pair | Ratio |
| --- | --- |
| `--text-primary` on `--surface-panel` | 14.2:1 |
| `--text-secondary` on `--surface-panel` | 8.1:1 |
| `--text-muted` on `--surface-panel` / on `--surface-sunken` | 5.2:1 / 6.0:1 |
| `--accent-gold` on `--surface-panel` | 9.0:1 |
| `--state-success` / `--state-warning` / `--state-danger` on panel | 9.3 / 9.9 / 5.4:1 |
| `--text-primary` on `--surface-scrim` (over sky) | 16.5:1 |
| `--text-primary` on `--state-danger-fill` | 5.0:1 |
| `--state-focus` on `--surface-panel` | 10.9:1 |
| `--border-ink` outline vs sky / vs grass | 8.2:1 / 7.4:1 |
| bare `--avatar-local` fill vs grass (no outline) | 1.9:1 — why the outline is mandatory |
| bare `--avatar-remote` fill vs sky (no outline) | 1.1:1 |
| `--border-ink` outline vs `--mob-body` | 4.6:1 |
| bare `--mob-body` vs grass / sky / hill · stone · wood | 1.6:1 / 1.8:1 / ~1.0:1 — the mob needs the outline too |
| `--mob-accent` on `--surface-panel` | 10.0:1 |
| `--mob-eye` on `--mob-body` | 3.8:1 |
| `--meter-hp` / `--meter-xp` fill on `--meter-track` | 5.0:1 / 11.0:1 |
| `--text-primary` meter value over `--meter-xp` (ink halo) | 11.0:1 — cream on gold alone is 1.6:1 |
| `--border-ink` vs `--avatar-dead` | 3.3:1 |

## 3. Typography

One family, one weight set, no italics: `--font-hud` = `ui-monospace, "DejaVu Sans Mono",
"Liberation Mono", Menlo, monospace`. Scale `--text-2xs` 10 / `--text-xs` 12 / `--text-sm` 14 /
`--text-base` 16 / `--text-md` 20 / `--text-lg` 24 / `--text-xl` 32, leading 1.2 tight / 1.4.
Labels are uppercase at `--text-xs` or smaller with `--tracking-label` 1px; sentences (chat,
dialogue, tooltips) are sentence case at `--text-sm` or above. `-webkit-font-smoothing: none`
keeps glyph edges hard.

`Decision (reversible) / Assumption:` a monospace stack ships now because it is present on
every platform and needs no licence. When real pixel art arrives, swap in one CC0/OFL pixel
font from Google Fonts (candidates: Silkscreen, VT323, Press Start 2P — all OFL) and list it in
`CREDITS.md` per the team brief; only `--font-hud` changes. Do not trace or borrow MapleStory's
UI lettering.

## 4. Shape, elevation, iconography

`--radius` 0 everywhere — pixel UI has no corners to round. Depth is a hard ink offset, never a
blur: `--elevation-raised` 0 4px 0 ink (a thing you can press), `--elevation-panel` a 2px ink
ring plus a 4px drop (a HUD element), `--elevation-float` 2px ring + 8px `--border-sunken`
(a dialog), `--elevation-inset` 2px inner ink (a track, a well). `--bevel` is a single 2px
inner light line at 14% cream — the only light in the system, and it always comes from above.
Borders are `--border-1` 2px or `--border-2` 4px of `--border-ink`.

Iconography: 8/12/16 src px on the same 2x scale, solid single-colour shapes in
`--text-primary` or the state colour, no gradients, no strokes thinner than 1 src px, no
rounded corners. Icons are never the only carrier of meaning — the label sits beside them or in
`aria-label`.

Animation: steps, not eases. `--skeleton` pulses in `steps(2,end)` over 1.2s and stops flat
under `prefers-reduced-motion: reduce`. Nothing else in Step 1's UI moves; there is no reason
for a HUD element to animate during the two-tab smoothness check, where the only motion a
player should see is the characters'. Step 2 adds exactly two more motions, both `steps()` and
both with a reduced-motion substitution drawn in `design/combat/`: `.float` rises 32px in
`steps(6,end)` over 900ms and stops in place instead, and `.mob--hit` brightens the sprite for one
server tick and becomes a cream outline instead. Nothing in the system pulses, throbs or loops
except the skeleton.

### Drop shadow — DOM chrome, ruled (item #124)

The era's drop shadow is the one piece of world furniture that is **not** an atlas frame, and
that is a ruling, not an omission. The generator writes alpha as 0 or 255 only
(`generate-assets.ts`, `fill()`), so a baked shadow can only ever be solid ink. Three paints were
rendered side by side at the shipped 24 × 6 px over the two surfaces feet actually touch:

| Paint | Day grass | Read |
| --- | --- | --- |
| `--shadow-color` (ink at `--shadow-alpha` .42) | 2.30:1 | a shadow — a wash the ground still shows through |
| solid `--border-ink` | 7.39:1 | **a hole punched in the grass**, not a shadow |
| 50% ink dither (what alpha-free baking can fake) | ~2.3:1 | checkerboard |

So the shadow stays the compositor's job: an alpha over a surface the design does not own cannot
be baked. `--shadow-color` therefore stays an `rgba(...)` the generator cannot read, and **no hex
shadow token is added** — adding one would be a second source for a colour the sheet already owns.
Instead the value is derived from one formula — `--shadow-alpha` 0.42 over `--border-ink` through
`color-mix` — so the ink is never written twice and one number owns the wash. (The old literal
repeated `--border-ink`'s own digits inside an `rgba()`, which is how it went unreadable by both
`parseRootTokens` and the client's `tokenColor` in the first place.)

**One formula, declared at every skin root.** That formula is written once, in the block
`:root, [data-skin] { … }` — *not* on `:root` alone. A custom property's `var()` is substituted from
the declaring element's own values, and it is the finished value descendants inherit; declared on
`:root` only, the wash would be pinned to the day `#171029` forever and no skin could re-tint it.
Declared at each skin root, the shadow follows the skin's ink: measured in a browser under
`[data-skin="high-contrast"]`, all 17 `.shadow` boxes in `design/world/identity.html` compute
`color(srgb 0 0 0 / 0.42)` — the skin's own black — where under `day` and `dusk` they compute the
day ink, byte-identical renders. So the high-contrast skin, the one that re-declares `--border-ink`,
is re-tinted for free, and a skin added later inherits the behaviour with no per-skin shadow line to
forget. The visible delta is small either way — 2.30:1 against day grass, and the high-contrast
ground is dark — so this is about the sheet telling the truth to the client task that builds on it.

**Seat — the contract, corrected.** A caller passes the **feet line** as `bottom`, exactly as it
passes the feet line to `tagSeat` for the name tag; the rule pushes the box down its own height so
the ellipse's *top* edge is that line and the body's feet overlap its upper half. Before this the
rule centred the box on the caller's line, so with feet at the ground surface the whole ellipse drew
*above* the ground, against the sky. Measured exhaustively on the graded target's `sparse` state —
every pixel of the 1280 × 704 stage compared before and after — exactly **73 pixels change**, and all 73
lie inside the two ellipse boxes (rows 606–613, x 330–348 and 772–796): the standing player's and the
mob's. Where the ellipse now sits those pixels read `#5D8B4F`, which is the composite arithmetic predicts
(`#5D8A4F`) within rounding; before the fix the same pixels held the untouched tile colour and nothing was
drawn there — the shadow was not faint, it was absent. Nothing outside the two ellipses moved, so the wash
lands exactly where the ellipse is. (A same-row sample further along the ground is a different tile column
and does not match: the ground is tile-variegated, so "the grass a metre away" is not a control — the
whole-stage before/after pixel diff is.) One rule and one size cover both bodies: the hero's 24 × 48 sim box and the mob's share the
`PLAYER_H` baseline, so no per-body shadow shapes exist.

Two existing callers pass `calc(var(--space-4) - var(--border-1))` — a compensation written for the
old seat — so in the character-creation well the ellipse now tops out 2 px (1 source px) below the
boots inside a dark panel. That is a caller line, not a design change; it is noted on the item for
the client task rather than fixed by editing a frozen mock.

## 5. HUD look

Five elements, one language (full spec and states in `design/hud/README.md`):

1. **Map plaque** — top-left `panel`: `--text-md` map name in `--text-primary`, `--text-2xs`
   uppercase subtitle in `--text-muted`.
2. **Connection pill** — top-right, above the roster: `--surface-scrim` + ink ring, 8px dot in
   the state colour, `--text-xs` uppercase word. The word changes with the state; colour is
   never the only signal.
3. **Roster panel** — top-right: `label` "Players n/8" then one row per player, each with a
   12px swatch in that player's identity colour and their name.
4. **Controls hint** — bottom-left `panel`: `label` "Controls" then `--text-xs` rows of
   `.kbd` chips + verb. Hidden with <kbd>H</kbd>, and its hidden state persists.
5. **You chip** — bottom-right `panel`: "You" + your swatch and name, so identity never
   depends on remembering which square was yours. From step 2 it grows into the **status
   strip** (same anchor) with `Lv`, an HP meter and an EXP meter; the combat design adds a
   sixth element, the **engaged-mob chip** top-centre. Both are specified in
   `design/combat/README.md`.

Corner offsets are `--space-4` (16px) from the stage edge; nothing overlaps another element or
a character at spawn; dialogs are `--space-12` above the bottom edge, centred — raised to
`--space-16` once the status strip exists, so a transient callout can never touch it.

## 6. Skins

`data-skin="day"` is the default. `data-skin="dusk"` changes the world colours only (an evening
map later); chrome is unchanged because chrome is measured against the ink scrim, not the sky.
`data-skin="high-contrast"` is an accessibility variant of the same layout, not a second
design: surfaces become opaque `#000`, text pure `#FFFFFF`, `--text-muted` #E6E6E6, bevels
become white inner lines, identity fills go #FFD400 / #7FC8FF. Drawn in
`components.html` §11 and in the HUD's high-contrast state.

## Reuses

Nothing — this is the first design; the repository held only a LICENSE. `tokens.css` is what
later designs reuse. The genre conventions borrowed (health/roster top-right or bottom-left,
chat bottom-left for later steps, quick bars bottom-centre for later steps, per-player colour
linking) are cited in `design/hud/README.md`.

## System changes

This design **is** the system, so everything in `tokens.css` is new. Deliberately defined early,
ahead of their first use, so later steps do not invent values: the three `--meter-*` fills and
`.meter` (first used in Step 2 — HP/EXP — and not shown on the Step-1 HUD at all), the
`data-skin="dusk"` set, and `.button--primary` / `--danger`.

**Added with `design/combat/` (step 2), all additive:** the four `--mob-*` roles, `--avatar-dead`,
`--meter-hp-low`, `--mob-w`/`--mob-h`, `--meter-h`/`--meter-h-sm`, and the components
`.meter--sm`, `.meter__fill--hp-low`, `.mob`, `.mob--hit`, `.mob__bar`, `.float` (+
`--damage`/`--exp`/`--kill`) and `.announce` (+ `__title`/`__body`). One step-1 rule was corrected:
`.meter__value` now carries an eight-way ink halo, because a meter's number has to stay readable over
the fill as well as the track (cream on gold is 1.6:1). No step-1 token was renamed or repurposed.

Two things the system does not have yet, both listed so nobody improvises them in a screen:

- a pixel display font and an icon set (§3, §4);
- `--world-cloud` used as a decorative class rather than a token only — `.cloud` in the HUD mock
  is world art and belongs with the map renderer, not with UI.

## Out of scope

Anything PRD #1 puts out of scope at the time of drawing: loot, inventory, currency, shops,
NPC dialogue, quests, jobs, skills, chat, parties, menus beyond the reconnect dialog, title
screen, settings, mobile layouts, sound, and all real world art (it ships with the feature that
needs it, per the team brief). Monsters, HP, EXP and levels were listed here too; step 2 has since
drawn them, in `design/combat/` — this file still does not specify them, it only holds the tokens
they are drawn from. Character names in the mocks ("Pip", "Jo"), the map name ("Fernhollow Glade")
and the mob kind ("Bramblet") are original placeholders, not Nexon-derived names.
