# Loot screens — Step 3, first half (Fernhollow Glade)

Problem: [PRD #143](https://github.com/eladcn/SlopStory/issues/143). A player has killed the
Bramblet, the `+40 EXP` float has faded, and the screen is as empty as when they arrived — effort
becomes a bigger number and nothing they own. This design covers **step 1 of the PRD's build
sequence**: the pile on the ground and the purse in the HUD. The inventory window and the shop
window are the PRD's other two routed questions and are owed before their own steps are designed
(tracker item "The shop and the satchel", filed with this design).

Who: the same desktop-browser player, minutes into the first session. Secondarily the returning
signed-in character, who needs to see that coins survived the tab closing.

Screens are **1280 × 704**, the stage `design/system/tokens.css` defines. Phones are out of scope
(team brief). No hex literal, no `rgb()` and **no new colour token** appears in any file here.

---

## The two questions PRD #143 routed here

**1. Where the purse lives — the fourth row of the existing status strip, not its own panel.**

It joins `HP` and `EXP` in `design/combat/`'s status strip at the same bottom-right anchor, as a
`label + number` row: `Seeds` in `--text-2xs` `--text-muted`, the amount in `--text-sm`
`--text-primary`. Three reasons, in order:

- The purse is a *player number*, and the strip is where this product already prints player
  numbers. A fourth row is the same element grown, the way the step-1 `You` chip grew into the
  strip; a new panel would be a new anchor, a new thing to collide with the world, and a second
  place to look for the same class of fact.
- **It is a number, not a meter.** No `.meter` on this row: a purse has a ceiling the player cannot
  spend past (`PURSE_MAX`), which a bar would show as a length they can never fill, and a gold bar
  directly under the gold EXP bar would leave two bars whose only difference is their label. Where
  a bar would lie, the row prints the figure — the same rule that makes every meter here print its
  number (WCAG 1.4.1).
- Nothing else on the strip changes, so the diff the Engineer writes is one row of markup and one
  existing class pair (`.status__label`, `.status__value`).

`.status__value` is this design's one new class and it lives in the system sheet (see *System
changes*). It is `--text-sm` `--text-primary` — deliberately the *same* type pair as the engaged-mob
chip's number, because both are figures the player decides on, and neither is the `--text-2xs` a
decorative label gets.

**2. The pile — one tile, three variants by amount, and it never shows its amount.**

Drawn **16 × 16 source = 32 × 32 CSS**, exactly one tile, the mob's art size and the same contract
as `--mob-w`/`--mob-h`: the pile is scenery-grade art sitting on the world's grid, and the tile is
already the unit (`--tile`, no size token of its own — see *System changes*). Its bottom source row
sits **on the surface line** the body died on — the ground top, or a platform's top — measured at
y 608 in `state-drop`, the same line the era's drop shadow is seated on
(`design/system/README.md`, "Drop shadow"). The pile and its `.shadow` take the same line as their
one seat rule.

**Three variants**, split by where the drawn amount falls in the kind's declared
`drop.coins.min..max`: a **loose** scattering (lower third), a **heap** in a split pod (middle
third) and a tied **pouch** with two seeds spilled (top third). The era scales its ground sprite
with the amount for exactly the same reason — a `10` and a `10,000` must not look identical
([maplestorywiki.net/w/Meso](https://maplestorywiki.net/w/Meso);
[mapleclassic.wiki/wiki/Meso](https://mapleclassic.wiki/wiki/Meso) records four variants by amount,
and the drop amount itself scales off monster level,
[strategywiki.org/wiki/MapleStory/Formulas](https://strategywiki.org/wiki/MapleStory/Formulas)).
Ours are three, not four, and they are seeds and pods and a pouch, not coins and bills: **one
glade-flavoured object per third**, since the third variant is the one a player will rarely see and
must still find readable.

**It shows no amount.** No number, no bar, no count over the pile — the amount is not the player's
until they are holding it, and this is the design that makes that true: PRD req 4 says only the
killer's tab is ever told the pile exists, and req 1 says the client never carries a coin. A number
over the pile would be a client-side claim about a server-side figure, and the era agrees for a
second reason — a pile you have not committed to is a pile whose price you have not yet agreed to
pay. What the player reads instead is the purse row *after* the pickup, plus the `+40 seeds` float
that names the amount at the moment it becomes theirs.

---

## Flow

1. The player kills the Bramblet with <kbd>J</kbd>. Step 2's kill state happens exactly as
   `design/combat/` draws it: mob deleted, chip removed, `+40 EXP` float.
2. A pile appears at the mob's death position, seated on the surface line, in the variant the drawn
   amount falls into. **Only the killer's tab sees it** (`state-not-yours` is the proof).
3. The player walks onto it — <kbd>←</kbd>/<kbd>→</kbd>, or a jump if it sits on a ledge. No new key,
   no pointer: contact is the pickup (PRD decision, and the only message the client sends is
   `MoveInputSchema`).
4. The pile is gone. The purse row's number rises and the same figure rises into a `+40 seeds`
   float at the body. The purse row is the live region; the float is `aria-hidden`.
5. The player reloads. For a signed-in character the purse row prints the saved number — the same
   coins, nothing re-earned (PRD req 6). A guest's purse is discarded, as its progress already is.
6. Later steps replace step 5's dead end: the shop window spends what step 1 earned.

## Screens

### Loot HUD — `loot.html`

Every state is the playing screen with the pile in it; the world block is the same stand-in as
`design/hud/hud.html` and `design/combat/combat.html`, so the chrome can be diffed against steps 1
and 2 line for line.

| State | Screenshot | What is on screen |
| --- | --- | --- |
| **drop** (normal) | `loot-state-drop.png` | heap at x 544 on the ground line with its `.shadow`; strip `Lv 3` `44 / 60` `240 / 400` `Seeds 40`; mob and chip absent (step 2's kill state) |
| **picked up** | `loot-state-picked-up.png` | no pile, no shadow; `+40 seeds` float over the body; strip `Seeds 80`, EXP moved by the same kill |
| **empty** | `loot-state-empty.png` | `Seeds 0` at `Lv 1` — the row is present before it has a value; a mob alive at x 820; nothing explains the zero |
| **loading** | `loot-state-loading.png` | strip `aria-busy="true"`, level/HP/EXP/Seeds all `.skeleton`; pill `Joining`; own avatar drawn — nothing waits on the network |
| **full** | `loot-state-full.png` | gold `.announce` banner + `+5 seeds` float + `Seeds 500`; the cap paid the difference and said so |
| **variants** | `loot-state-variants.png` | the three piles side by side at play size, each with its own shadow |
| **not yours** | `loot-state-not-yours.png` | Jo killed at x 544; this tab draws **no pile** — the ownership rule made visible |
| **dusk** | `loot-state-dusk.png` | `data-skin="dusk"`, the heap on the evening world |
| **high contrast** | `loot-state-high-contrast.png` | `data-skin="high-contrast"`, hint hidden with <kbd>H</kbd>; the purse row unchanged |
| **expired** | `loot-state-expired.png` | `LOOT_TTL_MS` took it unrewarded: the pile is gone and **nothing else changed** |

The ten states, in the order above:

![loot-state-drop at 1280](loot-state-drop.png)
![loot-state-picked-up at 1280](loot-state-picked-up.png)
![loot-state-empty at 1280](loot-state-empty.png)
![loot-state-loading at 1280](loot-state-loading.png)
![loot-state-full at 1280](loot-state-full.png)
![loot-state-variants at 1280](loot-state-variants.png)
![loot-state-not-yours at 1280](loot-state-not-yours.png)
![loot-state-dusk at 1280](loot-state-dusk.png)
![loot-state-high-contrast at 1280](loot-state-high-contrast.png)
![loot-state-expired at 1280](loot-state-expired.png)

The pile itself is in `pile.json` (bitmaps, the authoritative source) and `pile.css` (the same
bitmaps as one gradient layer per horizontal run of one colour, so the two cannot drift and the mock
needs no binary). The colour codes in `pile.json` resolve against `design/system/tokens.css`; the
bitmaps use six existing tokens and no colour literal.

### Pile anatomy — in this file

The 16 × 16 grids are printed in `pile.json`; the rules that made them:

- **Every seed carries its own ink ring.** Not decoration: bare `--accent-gold` on the day sky is
  **1.34:1** — invisible — while `--border-ink` on that sky is **8.18:1**. Same argument, same
  numbers as the mob's ring (`design/combat/README.md`).
- **One highlight, one shade per seed** — `--surface-chip` at the top-left source pixel, a
  `--accent-gold-deep` band along the bottom. The interior-shading rule the hero and the Bramblet
  follow: shading never touches the ring.
- **The pod and the pouch are world material** (`--world-loam`, `--world-loam-light`,
  `--world-loam-dark`); the seeds are chrome-side gold. That split is deliberate and it is what
  makes the pile survive both skins — see the contrast table.
- **Nothing in a variant's bottom source row is transparent.** Verified per variant when the file is
  written: the earlier pouch floated one source pixel above the surface with only its spilled seeds
  touching, which is the "shadow drawn against the sky" defect from item #124 wearing a different
  hat. Fixed in the bitmap, not in the claim.

## States — what changes

What changes in the chrome, against `design/combat/`'s same-named states:

| State | Status strip | Anything else |
| --- | --- | --- |
| drop | `Seeds` row present, pre-pickup figure | pile + shadow at the death position |
| picked up | number rises | `+40 seeds` float, `aria-hidden`; pile and shadow **deleted**, not hidden |
| empty | `Seeds 0` at `--text-sm` | nothing added, nothing greyed |
| loading | row's value is `.skeleton`, `aria-busy="true" on the strip | never a locally-guessed figure |
| full | cap figure | `.announce` + a float carrying the **paid** difference, never the dropped amount |
| expired | unchanged | pile deleted, **no message** — see the decision below |
| not yours | unchanged | no pile, no ghost, no placeholder |

## Interactions

- **No new key.** Pickup is contact; the controls hint gains no row. This matters for PRD req 1: a
  key for "take it" is a client asking for a thing it cannot ask for under `MoveInputSchema`.
- <kbd>H</kbd> hides the controls hint, unchanged from step 1, and its state persists.
- The purse row, the pile, the shadow and the float are **non-interactive**: no `tabindex`, no
  handler. Focus order is unchanged from step 2 — page → `Reconnect` (disconnected only) → nothing
  else — so chrome cannot steal a movement key mid-fight. That is a requirement here and not a
  nicety, because the pickup happens *by moving*.
- The full-state banner auto-dismisses on `ANNOUNCE_MS` like the level-up banner, holds no control,
  and is dismissed by nothing: the player is mid-run and the fact is already in the purse row.

## Copy (exact)

- Purse row: label `"Seeds"`, value the purse integer as the server sends it — `"40"`, `"0"`,
  `"500"`. No thousands separators, no icon glyph in the row (the label is the word; see the
  decision on the glyph). Plural rule: the row prints the **figure alone**, so `1` and `1000` are
  both handled by the meter-value pattern rather than a pluralised string.
- Float on pickup: `"+40 seeds"` — plus sign, the figure the purse actually moved by, then the word
  `" seeds"` lower-case. Never `"+40 Seeds"` (floats are world-space, not chrome) and never the
  amount dropped (a capped pickup must not lie).
- Full banner: title `"Purse is full"`; body `"5 seeds added · 35 seeds left behind"` —
  `"<paid> seeds added · <unpaid> seeds left behind"`, solidus-free, the middle dot as elsewhere.
- Pile accessible name (when a build exposes it at all): `"A pile of seeds"`. The variant is not a
  word a player needs; the three look different and say the same thing.
- Unchanged from steps 1 and 2: the plaque, pill words, roster, all strip labels and meter values,
  the `"You are the only one here"` callout, the disconnect dialog, the level-up banner.

No exclamation marks, no apologetic voice, no "You got" prose. The currency's name is ours; the
PRD's own decision record calls it *seeds*.

## Accessibility

- **Focus order:** unchanged from step 2 (above). Nothing new is focusable.
- **Roles and labels:**
  - status strip in the pickup and full states: `role="status"` + `aria-live="polite"` — the purse
    change is spoken as a number change in the row that already carries its label, which is also
    the answer to "did I get it?" for a player who cannot see the float;
  - loading strip: `aria-busy="true"` with `"Loading your health, experience and seeds"` in
    `.visually-hidden`, skeletons `aria-hidden="true"`;
  - every float `aria-hidden="true"` — the sighted-player copy of a fact the live region speaks;
    announcing each pickup as well would make the game unreadable;
  - the pile takes `role="img"` + `aria-label="A pile of seeds"` — it is the world's affordance and
    a screen reader should know one is standing there — while its `.shadow` is `aria-hidden="true"`,
    since the shadow carries no fact.
- **Not colour-only:** the purse is a **word and a figure** (`Seeds` + `40`), never a bar length or
  a hue; the pickup is a float *and* a row change *and* a live-region utterance; the cap is a banner
  in words, not a greyed bar; and the pile's three variants differ in **silhouette** (three
  separated seeds / a heap in a pod / a tied pouch with spill), not in colour — the three use the
  same gold and are distinguishable with colour removed, which is the point of drawing them as
  different objects. Red/green is not a channel anywhere in this design.
- **Contrast (measured from `design/system/tokens.css`, WCAG AA 4.5:1 text / SC 1.4.11 3:1 graphics):**

  | Pair | day | dusk | hi-con |
  | --- | --- | --- | --- |
  | `--text-muted` on `--surface-panel` (the `Seeds` label) | 5.2:1 | 5.2:1 | 16.8:1 |
  | `--text-primary` on `--surface-panel` (the figure) | 14.2:1 | 14.2:1 | 21.0:1 |
  | `--accent-gold` on `--surface-panel` (Lv, banner title) | 9.0:1 | 9.0:1 | 12.5:1 |
  | seed ink ring vs sky | 8.2:1 | 1.7:1 | 9.3:1 |
  | seed gold vs sky | 1.3:1 | 6.5:1 | 1.3:1 |
  | seed ink ring vs grass cap / vs grass | 11.7:1 / 7.4:1 | 5.6:1 / 3.6:1 | 13.4:1 / 8.5:1 |
  | pod ink ring vs its own husk | 2.3:1 | 1.8:1 | 2.7:1 |

  **Read the two middle rows together — they are the whole argument for the ring, and they flip.**
  In the day skin the gold is invisible against the sky (1.3:1) and the ink ring carries the
  silhouette (8.2:1). In the dusk skin the ring goes invisible against the dark sky (1.7:1) and the
  gold carries it instead (6.5:1). The pile is legible in **both** skins because two independent
  carriers of the same silhouette are baked into the bitmap, and neither skin has to be tuned for.
  The pod husk follows the skin (`--world-loam` is overridden by `[data-skin="dusk"]`) because it is
  world material; the seeds do not, because they are the reward. Its own ink ring measures only
  1.8–2.7:1 against its own husk, which is fine and stated: it is not the carrier for that object —
  the gold seeds above it and the ring against the sky are. Nothing here depends on a pair below
  3:1 for a *sole* signal.
- **Text size:** the smallest text in this design is the `--text-2xs` 10 px `Seeds` label, and the
  figure it labels is `--text-sm` 14 px — the label names the row, the number is the fact, and the
  number is never the small one.
- **Motion:** the only motion is the existing `.float` rise in `steps(6, end)`, already substituted
  under `prefers-reduced-motion`. Nothing here loops; the pile is a still, deliberately — a spinning
  coin is the era's later flourish and it would make a TTL'd object look animated-but-alive.
- **Keyboard-only play:** complete. Nothing in this design needs a pointer, a hover or a drag.
- **Zoom:** unchanged from step 1 (fixed 1280 × 704, letterboxed, scrolls rather than reflows).

## System changes

**Additive only.** `git diff origin/main -- design/system/tokens.css` has no removed line. No token
is added, renamed or repurposed, and **no new colour token exists in this design** — PRD req 9 and
the team brief's rule for a gameplay task are both satisfied by using what the sheet already has.

- **New component:** `.pile` — `position: absolute`, `width/height: var(--tile)`, `image-rendering:
  pixelated`, `background-repeat: no-repeat`, `background-origin: border-box`. It is `.sprite`'s
  shape and it deliberately takes **no size token**: the pile is exactly one tile square, and
  `--tile` is the map contract's own unit, so naming `--pile-w` would fork a constant that already
  exists. A variant is a class (`pile--loose|heap|pouch` from `pile.css`), never a size.
- **Reused, unchanged:** `.panel`, `.label`, `.status`, `.status__row`, `.status__label`, `.meter`
  (HP/EXP only), `.shadow`, `.float.float--kill`, `.announce` + `__title` + `__body`, `.skeleton`,
  `.pill`, `.roster*`, `.nametag--local/-remote`, `.kbd`, `.mob`, `.mob__bar`, `.stage`, `.ground`,
  `.platform`, `.ladder`. Every anchor is `design/combat/combat.html`'s, unchanged.
- **Promoted into the system sheet with this design:** the whole `.status*` family —
  `.status`, `.status__head`, `.status__level`, `.status__row`, `.status__label`,
  `.status__label--low`, `.status .meter`, plus this design's `.status__value`. Three
  consumers draw the strip now — `design/combat/` and `design/loot/` as mocks and
  `packages/client/src/hud.ts` in the product — which is the exact case that moved
  `.roster*` (from `design/hud/`) and `.stats` (from `design/account/`) into
  `tokens.css`: a client module cannot import a per-mock `<style>` block, so today
  `hud.ts` **hand-copies those seven rules** (its `SHEET`, lines beside the ones quoted
  in `design/combat/README.md`). The promoted forms are the token-math ones the client
  already uses (`min-width: calc(var(--tile) * 9)`, `calc(var(--space-12) + var(--space-2))`),
  which are the same widths the `design/combat/` mock wrote as `288px` and `56px`.
  `design/combat/combat.html` keeps its byte-equivalent copies untouched as frozen
  reference. Proof the promotion changes no pixels: `state-drop` and the other eight
  states render **identically** with the mock's local copies deleted (a same-file
  double render establishes an 8108-px blink noise floor from the loading state's
  skeleton, and the promotion's diff is the same set — 0 px outside it).
  `design/loot/loot.html` deliberately carries **no** local `.status*` rule, so the
  sheet is the only source for the strip in this design; `design/system/components.html`
  §15 draws the purse row from the sheet alone.

### The pile is a file — what the Engineer has to add

PRD req 9 ships the pile as a committed atlas frame from `npm run assets`, and `pile.json` is written
in the generator's own shape so that is a small change. **It is not no change, and it is the
Engineer's step, not a design deliverable**: `packages/client/tools/generate-assets.ts` reads
`design/world/frames.json` and its `frameKind()` recognises exactly two kinds (`mob:` prefix → mob,
otherwise hero) on two canvases. A pile set dropped into that file today would be rasterised on the
16 × 28 hero canvas with hero colour codes and would bake wrong, silently. So the bake needs:

1. a third canvas and kind for the pile, its rect list read from **`design/loot/pile.json`** — the
   same three-file contract the design already holds (`frames.json` says which pixel is which code,
   a CSS file says which token that code is, `tokens.css` says what the token is). `pile.json` and
   `pile.css` are that pair for the loot art, and neither restates a colour;
2. the three frame keys (`pile_loose_0`, `pile_heap_0`, `pile_pouch_0`) in the manifest's `sets`, and
   their appearance in `ATLAS_FRAMES_NOT_YET_CONSUMED` in
   `packages/client/test/assets.test.ts` until the client draws them — that list's purpose is
   exactly this;
3. the committed dirty-tree test to cover the new bytes, which `assets.test.ts` already does for the
   atlas, and a `CREDITS.md` line naming this directory as the source, since the art is
   generator-authored from design data (PRD #25 req 4-5's rule).

Until that lands, the client may draw the pile from these tokens directly, as
`design/combat/`'s placeholder mob did before #123 — a token-styled placeholder is not blocked on
this design, and no task waits on it.

## Decisions taken (reversible, with the assumption they rest on)

1. **The purse is a row in the status strip, not a panel.** Assumption: player numbers live in one
   place and a bar would lie about a capped count. Reversible: a `hud-purse` anchor is one element
   and one number pair, and no other state would change.
2. **No coin glyph in the purse row.** Assumption: the row already says `Seeds`, and a
   6-source-px disc painted in the panel would measure **1.2:1** against `--surface-panel` — the
   same illegibility that forced `.meter__value`'s ink halo, and the era's meso counter is a number
   beside a text label too. Reversible: a glyph is an added span, and if it comes it should be the
   pile's own seed bitmap at 12 px, which is already drawn.
3. **Three variants, split at the thirds of the kind's own declared range** — not of a global
   constant. Assumption: a `drop.coins` range is per kind and authored data is the only honest
   denominator, and a second mob kind must not silently re-tier the first one's art. Reversible:
   thresholds are one array.
4. **No amount over the pile.** Assumption: the figure is the server's and the client must not
   render what it is not allowed to hold (PRD req 1). Reversible only with a wire field for it,
   which the PRD does not want.
5. **The pile is `role="img"` with a name; its shadow is `aria-hidden`.** Assumption: the pile is an
   affordance worth announcing and its shadow is compositor furniture. Reversible per element.
6. **An expiry is silent.** Assumption: a player who was not going to reach it has nothing to be
   told, and a message for a loss nobody suffered erodes the one that matters (`Purse is full`).
   Reversible: one `.announce`, already drawn by another state.
7. **The cap is a banner, not a pill on the row.** Assumption: at the cap the player has lost real
   value and it arrives without warning, so it interrupts once — the level-up banner's argument.
   Reversible to `field__hint`-sized text on the row if the banner proves noisy.
8. **`+40 seeds` names the paid difference, never the dropped amount.** Assumption: a float that
   says 40 while the purse moved 5 is the client lying, which is the failure class PRD req 1 exists
   to prevent.
9. **The pile keeps its own ink ring instead of a border.** Assumption: same as the mob's — a CSS
   border can be nudged by a renderer, a baked ring cannot be forgotten, and the ring is what the
   measured 1.3:1 against the day sky demands.

## Out of scope

Everything the PRD excludes, and specifically on the design side: the **inventory window** and the
**shop window** (their own screens, their own item, price and refusal copy — the PRD's routed
questions 3 and 4, owed before steps 2 and 3), equipment and any stat change from an item,
player-to-player trading, storage, an auction house, drop particles or VFX, a multi-pickup key,
rarity tiers or loot filters, a minimap or a "loot nearby" indicator, a ground-nameplate over the
pile (the tag is the era's label for a *body*, and the pile is not a body), mob families and a
second map, quest and boss rewards, a gold sink beyond the shop, per-player drop-rate bonuses, and
sound beyond what `design/sound/`'s ladder already covers — a pickup sting is a real companion to
this moment and belongs with the PRD that owns audio events, not here.

Also out: a spinning or bobbing pile (a still reads as an object; an animation would fight its own
TTL), a pile that bounces where the mob fell (the drop position is the server's and the PRD says
the death position), and any per-player tinting of the pile to mark ownership — the tab that did not
kill it sees nothing, so there is no "someone else's pile" to colour.

Originality: the seeds, the pod, the pouch, the word *seeds*, the map name and every string here are
ours. Nothing is traced from, derived from, or a lookalike of any Nexon sprite, object, name or UI
element; the era is cited only for its **mechanics and conventions** (amount-scaled ground sprite,
number-beside-label currency readout, contact-vs-click pickup), never for its expression, per the
team brief's originality rule.

Borrowed patterns, cited: amount-scaled drop sprites and level-scaled drop amounts
([maplestorywiki.net/w/Meso](https://maplestorywiki.net/w/Meso),
[mapleclassic.wiki/wiki/Meso](https://mapleclassic.wiki/wiki/Meso),
[strategywiki.org/wiki/MapleStory/Formulas](https://strategywiki.org/wiki/MapleStory/Formulas));
the currency figure printed as a number beside a text label rather than as a bar
([kmkm.forumotion.com/t5127-game-ui-control](https://kmkm.forumotion.com/t5127-game-ui-control)
records the era's inventory printing total currency at the bottom of its window — we print it in the
strip because our strip is where player numbers live); ink-halo/silhouette reasoning and
non-colour-only state are this product's own established rules
(`design/combat/README.md`, `design/system/README.md`, item #124), with
[WCAG 1.4.1 Use of Color](https://www.w3.org/WAI/WCAG21/Understanding/use-of-color.html) and
[SC 1.4.11 Non-text Contrast](https://www.w3.org/WAI/WCAG21/Understanding/non-text-contrast.html)
as the bars they are measured against.
