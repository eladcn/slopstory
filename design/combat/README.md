# Combat screens — Step 2 (Fernhollow Glade)

One screen — the same playing field as `design/hud/hud.html` — with combat on it: the mob, its HP
read, the player's HP and EXP, hit and kill feedback, level-up, death and respawn. Every value is a
token from `../system/tokens.css` named in this file; both mocks link that stylesheet directly, so
what renders here is what the client will render.

**Problem:** [PRD #20 — Monsters, HP, EXP and levels: the map fights back](https://github.com/eladcn/SlopStory/issues/20),
build step 2 ("Numbers the player can read") plus the death/respawn readout of step 3. Tracker item:
[#27](https://github.com/eladcn/SlopStory/issues/27).
User goal in one line: a player who has just hit a mob wants to know, without looking away from the
fight, **whether the hit landed**, **how much is left**, **how close they are to the next level**, and
— when it goes badly — **that they are dead and when they are back**.

`Assumption:` the team at one machine in two tabs is the player (PRD #20, "Who has it"). No playtest
has been run, so everything here is genre convention plus measured contrast, not research. Every
number drawn (30 HP, 12 damage, 40 EXP, Lv 3 → 4) is **illustrative**: the real values are constants
in `packages/shared/src/constants.ts` and PRD #20 step 4 owns them. Do not copy a drawn number into
code.

**Reuses:** the whole step-1 HUD unchanged — `.stage`, `.panel`, `.pill` + `.pill__dot`, `.label`,
`.kbd`, `.skeleton`, `.button--primary`, `.avatar`, `.avatar--local`, `.avatar--remote`,
`.nameplate`, `.ground`, `.platform`, `.ladder`, `.visually-hidden`, the `data-skin="high-contrast"`
variant, and the step-1 anchors (map plaque top-left, pill + roster top-right, controls hint
bottom-left). `.meter` was defined in step 1 for exactly this use and gets its first use here. The
world block is copied verbatim from `design/hud/hud.html` so a reviewer can diff the chrome alone.

**Borrowed patterns (cited, not copied):**
- **Floating bars over a target** answer "is *this* thing hurt" spatially and are cheap when there
  are few targets; the argument for keeping them off the head and small is set out in GameMechanics,
  "Floating health bars", and GameDev.net, "Target damage display: best methods?". The counter-case
  — always-on bars over every mob read as clutter (Blizzard reworked exactly this for Diablo III,
  reported by PureDiablo) — is why the bar over the mob here is **numberless** and why the number
  lives in the HUD chip.
- **Hit confirmation needs an explicit signal** even when the player knows where they aimed
  (The Astronauts, "Damage Numbers and Health Bars — Why!"). Hence three simultaneous signals per
  hit: sprite flash, damage float, and the chip's number dropping.
- **The player's own numbers sit in a corner strip; EXP runs the same strip.** The era's status bar
  carried level, name and HP/MP/EXP along one edge (documented in Curio's MapleStory interface study
  and in Rambling About Games' "How I Build My UI in World of Warcraft" — the bottom edge is dead
  space the camera never needs). We keep one bottom-right strip rather than a full-width bar,
  because the stage is a fixed 1280 px box and the bottom-centre is where a player reads the ground
  they are about to jump onto.
- **Progression UI carries the smallest text and the largest numbers and is consulted mid-action**,
  so both meters print their number and never rely on fill length or hue (Game Design Lab,
  "UX, UI & Accessibility: Progression & EXP Curves").
- **Non-text contrast and colour-independence**: 3:1 for meaningful graphics (W3C WAI,
  "Understanding SC 1.4.11"); a bar whose hue alone carries meaning must also carry another
  indicator (SC 1.4.1) — hence `HP · LOW` in words, and numbers inside every meter.

---

## The three questions PRD #20 routed here

**1. Where a mob's HP reads — both places, each doing one job.**
A minimal 8 × 24 px bar floats over the mob, and the HUD's **engaged-mob chip** (top-centre) prints
`Bramblet` and `18 / 30`. The bar answers *"is it hurt"* from across the map, at a glance, next to
the thing it belongs to; the chip answers *"how hurt"* precisely and is the element a screen reader
reads. Neither duplicates the other's job: the bar has no number, so it cannot go stale or clutter
the body, and the chip is one element rather than a per-mob stack of text.
`Assumption (reversible):` with one mob kind in one map (PRD #20's own decision) always-on bars cost
nothing; when mobs become numerous, the answer is to hide bars until a mob is damaged, which is one
client condition and no layout change.

**2. How death and level-up announce themselves.**
**Level-up**: a centred gold `announce` banner above the status strip — `Level 4` /
`Max HP 60 → 72 · HP refilled` — auto-dismissing, taking **no focus** and holding **no control**,
because the player is mid-swing and their hands are on the movement keys. It states the *effect*, not
just the event, because "a number went up" does not answer "what did I just get".
**Death**: a full ink scrim (the same device as step 1's disconnect) over a centred panel —
`You are down` / `Respawning in 3` — with **no button and no focus stop**: input does not matter while
dead, so offering a control would lie. The local avatar swaps to `--avatar-dead` and stays where it
fell; the mob keeps patrolling, because the world does not stop for one player's death; the HP meter
stays visible showing `0 / 72`, because it is the reason for the scrim.

**3. Do the HP/EXP bars extend `design/hud/` or form a new directory?**
**A new directory, `design/combat/`, for the same screen.** `design/hud/` stays authoritative for
step 1's chrome and stays merged-unchanged (a merged design is never revised to match what shipped);
the combat mock re-draws the screen with combat added, which is what the client will actually render
in step 2. Two anchor deltas follow from the new bottom-right strip and are recorded here rather than
written back into a closed design:

| Element | `design/hud/` (step 1) | `design/combat/` (step 2) | Why |
| --- | --- | --- | --- |
| You chip | bottom-right panel, `--space-4` | becomes the **status strip**: same anchor, `min-width` 288 px, now carries level + HP + EXP | it is the same element grown, not a new one |
| Empty callout | bottom-centre at `--space-12` | bottom-centre at **`--space-16`** | clears the taller strip so the two can never touch |
| Reconnect dialog | centred at `--space-12` | centred at **`--space-16`** | same reason; its copy, roles and focus path are unchanged |

Everything else — plaque, pill, roster, hint, nameplates, avatars — is pixel-identical to step 1.

## Flow

The player is already moving in the map (step 1's flow); this is what combat adds, one action per step.

1. Player joins. World, own avatar and the mob are drawn at once; own level/HP/EXP are skeletons and
   the pill says `Joining` (**loading**). Nothing waits on the network to move.
2. First snapshot arrives. The strip fills with `Lv 3`, `44 / 60`, `240 / 400`. The mob walks its
   patch; no chip, because nothing is engaged yet (same view as **empty**, minus the dead mob).
3. Player runs at the mob and presses <kbd>J</kbd>. The server resolves the swing; on the confirmed
   hit the mob flashes, `-12` rises off it, the bar over it shortens and the chip reads `18 / 30`
   (**hit**). A swing that hits nothing produces **no float** — see Interactions.
4. Player keeps swinging, stepping back when the mob's touch range closes; each confirmed hit drops
   the chip's number by one `ATTACK_DAMAGE`.
5. The last hit kills it. The mob is deleted — no corpse, no ghost sprite — `+40 EXP` rises in gold
   from where it fell, the chip goes away, the EXP bar moves (**kill**), then the state settles to
   **empty** while `MONSTER_RESPAWN_MS` runs.
6. If a kill crosses the EXP threshold, the gold banner appears for its display time, the strip
   already reads the new level, max HP and a refilled HP bar (**level-up**), and play continues with
   no reload and no focus change.
7. If the mob touches the player, their HP drops; at or under the low threshold the fill lifts and the
   label reads `HP · LOW` (**low**).
8. HP reaches 0: the scrim and `You are down` / `Respawning in 3` appear, the avatar goes to
   `--avatar-dead`, keys do nothing (**dead**). At 0 the client redraws at `MAIN_WORLD.spawn` at full
   HP and the strip returns to normal.
9. If the room drops at any point, step 1's disconnect dialog takes the screen and the chip and
   meters go with everything else under the scrim (**disconnected**).

## Screens

### Combat HUD — `combat.html`

Ten states stacked in one file, each under a heading naming it; the same 3-line mock-only selector
(`#state-<name>` / `?state=`) as `design/hud/hud.html` shows one state alone at exactly 1280 × 704.

![fighting](combat-fighting-1280.png) ![hit](combat-hit-1280.png) ![kill](combat-kill-1280.png)
![empty](combat-empty-1280.png) ![loading](combat-loading-1280.png) ![low health](combat-low-1280.png)
![level-up](combat-level-up-1280.png) ![dead](combat-dead-1280.png)
![disconnected](combat-disconnected-1280.png) ![high contrast](combat-high-contrast-1280.png)

Stage `1280 × 704` (`--stage-w` × `--stage-h`, 40 × 22 tiles of `--tile`), letterboxed on
`--page-bg`, never scaled. Corner insets `--space-4`.

| Element | Anchor | Built from | Look, by token |
| --- | --- | --- | --- |
| Mob | world coords, interpolated like a remote player | `.mob` | `--mob-w` × `--mob-h` (32 × 32 = one tile), fill `--mob-body`, spikes `--mob-accent`, eyes `--mob-eye`, pupils + 2 px `--border-ink` outline; 16 × 16 source grid in `mob-anatomy.html` |
| Mob HP bar | 4 px above the mob, centred, `--avatar-w` wide | `.meter.meter--sm.mob__bar` | track `--meter-track`, fill `--meter-hp`, 2 px `--border-ink` ring, `--meter-h-sm` 8 px thick, **no number** |
| Engaged-mob chip | top-centre, `--space-4` | `.panel` + `.meter--sm` | `--surface-panel` + `--elevation-panel` + `--bevel`; name `--text-sm` `--mob-accent` (10.0:1); number `--text-sm` `--text-primary`; 8 px bar under both |
| Status strip | bottom-right, `--space-4` | `.panel` + `.label` + `.meter` ×2 | `min-width` 288 px; `You` label `--text-secondary`; `Lv 3` `--text-md` `--accent-gold`; row labels `--text-2xs` `--text-muted` uppercase; meters 12 px (`--meter-h`) with `--text-2xs` `--text-primary` values on an ink halo |
| Damage float | over the body that changed | `.float.float--damage` | `--surface-scrim` + ink ring, `--text-sm` `--text-primary`, rises `--space-8` in `steps(6,end)` / 900 ms |
| EXP float | where the mob died | `.float.float--exp` | as above, `--accent-gold`; the same class serves the kill text (`--kill`) |
| Level-up banner | top-centre, `--space-8 × 3` | `.panel.announce` | title `--text-lg` `--accent-gold`; body `--text-sm` `--text-secondary` (`Max HP 60 → 72 · HP refilled`) |
| Death panel | dead centre | `.panel.announce` on `--surface-scrim` over the world | title `--text-lg` `--state-danger`; body `--text-sm` `--text-secondary`; the countdown digit alone is `--text-lg` `--text-primary` — the largest type on screen, because it is the only thing worth reading while dead |
| Dead avatar | world coords, where the body fell | `.avatar.avatar--dead` | fill `--avatar-dead`, 2 px ink outline retained (3.3:1 against the fill) |
| Controls hint | bottom-left (step 1) | `.panel` + `.kbd` | gains one row: <kbd>J</kbd> `Attack` |

### Mob anatomy — `mob-anatomy.html`

The sprite specification the client draws from: the 16 × 16 source grid at shipping scale and
enlarged, the palette with the contrast argument for the outline, the sprite's placement on the
24 × 48 sim box, the bar's anatomy, and the five feedback states (walk / hit / dead / damage float /
EXP float).

![mob anatomy](mob-anatomy-1280.png)

## States — what changes

| State | Mob | Chip | Status strip | Anything else |
| --- | --- | --- | --- | --- |
| **fighting** (normal) | walking, bar 60% | `Bramblet` `18 / 30` | `Lv 3` `44 / 60` `240 / 400` | — |
| **hit** | `--mob--hit` flash, bar 20% | `Bramblet` `6 / 30` | unchanged | `-12` float over the mob |
| **kill** | **gone** (deleted) | **gone** | EXP → `280 / 400` | `+40 EXP` float where it fell |
| **empty** (respawn timer) | absent | absent | unchanged | nothing in the chrome explains the absence — see note below |
| **loading** (joining) | drawn | absent | level + both meters are `.skeleton`, `aria-busy="true"` | pill `Joining`; own avatar drawn, nothing waits on the network |
| **low** (HP ≤ threshold) | full bar | `Bramblet` `30 / 30` | fill `--meter-hp-low`, label `HP · LOW` | `-9` float over **the player** (the body that lost HP) |
| **level-up** | absent | absent | `Lv 4` `72 / 72` `20 / 500` | gold banner; strip already holds the new values underneath it |
| **dead** | still patrolling | absent | HP `0 / 72` (muted value), EXP unchanged | ink scrim; `You are down` / `Respawning in 3`; avatar `--avatar-dead`; roster swatch matches the dead fill; **no control** |
| **disconnected** | frozen under scrim | **removed** | **removed** (returns to step 1's You chip) | step 1's dialog verbatim, focus on `Reconnect` |
| **high contrast** | bar 40% | `Bramblet` `12 / 30` | `Lv 3` `16 / 60` `240 / 400` | `data-skin="high-contrast"`, hint hidden with <kbd>H</kbd> |

Two state choices worth reading before the code:

- **The chip is removed on a kill, not zeroed.** A chip holding `6 / 30` beside an absent mob reads
  as "still 6 HP somewhere"; an absent chip reads as "nothing in front of me", which is true.
- **Nothing in the chrome explains an empty map.** No `No monsters right now` line: the mob is absent
  for less than `MONSTER_RESPAWN_MS`, the player can see the empty patch of ground, and a message
  that self-resolves in seconds teaches players to ignore messages.

## Interactions

Combat adds one key and no new focus stops. Movement keys are listed so the copy and the hint cannot
drift from them.

- <kbd>J</kbd> (and <kbd>Z</kbd>) attack — per PRD #20's decision. One press, one swing, one hit per
  mob per swing. **No visual response to the press itself**: no swing animation, no float, no meter
  tick until the server confirms damage. A float for a hit that did not happen teaches the player to
  distrust the feedback, which is the one thing step 2 exists to prevent.
- <kbd>←</kbd>/<kbd>A</kbd>, <kbd>→</kbd>/<kbd>D</kbd> run; <kbd>Space</kbd>/<kbd>↑</kbd> jump;
  <kbd>↓</kbd>/<kbd>S</kbd> + <kbd>Space</kbd> drop through; <kbd>↑</kbd> climb, <kbd>↓</kbd> descend,
  <kbd>Space</kbd> release.
- <kbd>H</kbd> toggles the controls hint (unchanged; now lists `Attack`).
- <kbd>Esc</kbd> dismisses step 1's "only one here" callout. It does **not** dismiss a level-up
  banner or the death countdown — they dismiss themselves, and a key that hides a fight result is a
  key pressed by accident mid-fight.
- <kbd>Tab</kbd> reaches **nothing** new. The chip, strip, floats, banner, countdown and nameplates are
  non-interactive: no hover, no cursor change, no `tabindex`. The only focusable element anywhere in
  this design remains `Reconnect`, and only in the disconnected state, where <kbd>Tab</kbd> stays in
  the dialog and <kbd>Enter</kbd>/<kbd>Space</kbd> activates it.
- While **dead**, every key is inert — not merely unanswered: no movement, no attack, no <kbd>H</kbd>.
  The player is watching a countdown.
- Server-confirmed vs predicted, as a design rule: position is predicted (step 1), **combat numbers
  are never predicted**. A meter that fills optimistically and is rolled back reads as a bug in the
  game's arithmetic.
- Motion: floats rise in `steps(6,end)` over 900 ms; the hit flash is one server tick; the skeleton
  pulses in `steps(2,end)`. Under `prefers-reduced-motion` floats stop in place, the hit flash becomes
  a cream outline on the sprite, and the skeleton holds its lit frame. Nothing pulses, throbs or
  flashes repeatedly — the eye must stay on the mob, not be dragged to the player's own bar.

## Copy (exact)

- Engaged-mob chip: `"Bramblet"` (the kind's `name` from `MONSTER_KINDS`, not a literal), and
  `"<hp> / <maxHp>"` — e.g. `"18 / 30"` — with a space either side of the solidus, as in every meter.
- Status strip: `"You"`, `"Lv 3"` (`"Lv "` + level), `"HP"`, `"HP · LOW"`, `"EXP"`, and each meter's
  `"<cur> / <max>"` — `"44 / 60"`, `"280 / 400"`, `"0 / 72"`.
- Low-health label is the word, not the colour: `"HP · LOW"`.
- Floats: `"-12"` (minus, damage), `"+40 EXP"` (plus, EXP from a kill). The kill text variant is
  `"Bramblet defeated"` — drawn only if a build wants words over the number; `+EXP` is the default.
- Level-up banner: title `"Level 4"` (`"Level "` + level); body
  `"Max HP 60 → 72 · HP refilled"` (`"Max HP " + from + " → " + to + " · HP refilled"`).
- Death panel: title `"You are down"`; body `"Respawning in 3"` — the spoken text is
  `"Respawning in 3 seconds"` (digits `aria-hidden`, the word in a `.visually-hidden` span), so a
  screen reader gets a sentence and not a bare numeral.
- Controls hint gains: `"Attack"` with the chip `"J"`.
- Unchanged from `design/hud/`: the plaque, pill words, roster, You chip, nameplates, the
  `"You are the only one here"` callout and the disconnect dialog.

No exclamation marks, no apologetic voice, no victory prose. The mob's name comes from kind data, the
map name from world data — nothing here is a string literal in the client.

## Accessibility

- **Focus order:** unchanged from step 1 — page → `Reconnect` (disconnected only) → nothing else. The
  chip, strip, banner, countdown and floats are non-interactive and carry no `tabindex`, so the
  player's keys are never captured by chrome. This is a requirement, not a nicety: combat is played
  with the same keys as movement.
- **Roles and labels:**
  - chip: `role="status"` + `aria-live="polite"` — the mob's HP is announced as it changes
    (`"Bramblet 18 / 30"`), which is also the answer to "did my hit land?" for a player who cannot see
    the float;
  - status strip in the low state: `role="status"` + `aria-live="polite"`, so the change to
    `HP · LOW` is spoken in words, not just recoloured;
  - level-up banner: `role="status"` + `aria-live="polite"`;
  - death panel: `role="status"` + `aria-live="assertive"` + `aria-labelledby`, because nothing else
    on screen matters while it is up;
  - loading strip: `aria-busy="true"` with the text `"Loading your health and experience"` in
    `.visually-hidden`, and the skeleton meters `aria-hidden="true"`;
  - all floats `aria-hidden="true"` — they are the sighted-player version of a fact the live regions
    already speak; double-announcing every hit would make the game unreadable.
- **Not colour-only:** every meter prints its number; `HP · LOW` changes the word, not just the hue;
  the mob's bar has no number but is paired with the chip's number; local vs remote vs dead body is
  distinguished by the roster word `"You"`, by position and by fill; hit feedback is a flash **and** a
  float **and** a number change, so losing any one of the three still leaves the hit legible. Red/green
  is never the only channel (SC 1.4.1) — the two HP reds differ by 1.45:1 from each other and are
  never the sole signal of anything.
- **Contrast (measured, WCAG AA 4.5:1 text / SC 1.4.11 3:1 graphics):**

  | Pair | Ratio |
  | --- | --- |
  | `--text-primary` on `--surface-panel` | 14.2:1 |
  | `--text-muted` on `--surface-panel` (meter labels) | 5.2:1 |
  | `--accent-gold` on `--surface-panel` (Lv, banner title) | 9.0:1 |
  | `--mob-accent` on `--surface-panel` (chip name) | 10.0:1 |
  | `--state-danger` on `--surface-panel` (death title) | 5.4:1 |
  | `--meter-hp` fill on `--meter-track` | 5.0:1 |
  | `--meter-xp` fill on `--meter-track` | 11.0:1 |
  | `--meter-hp-low` on `--surface-panel` | 5.4:1 |
  | `--text-primary` value over `--meter-xp`, on the ink halo | 11.0:1 (cream on gold alone is 1.6:1 — hence the halo) |
  | `--border-ink` outline vs `--mob-body` / vs grass | 4.6:1 / 7.4:1 |
  | bare `--mob-body` vs grass / vs sky / vs hill, stone, ladder wood | 1.6:1 / 1.8:1 / ~1.0:1 — why the outline is mandatory |
  | `--mob-eye` on `--mob-body` | 3.8:1 |
  | `--border-ink` vs `--avatar-dead` | 3.3:1 |
  | `--text-primary` on `--surface-scrim` over sky / grass | 12.6:1 / 13.1:1 |
  | `--accent-gold` on `--surface-scrim` over grass (floats) | 8.3:1 |

- **Text size:** the smallest text is the `--text-2xs` 10 px meter value and row label, and both print
  a number the player also gets in words elsewhere; everything a fight decision rests on (chip number,
  banner, countdown) is `--text-sm` 14 px or larger.
- **Motion:** all in `steps()`; the three reduced-motion substitutions are drawn in
  `mob-anatomy.html` §5 and specified above. Nothing loops except the skeleton pulse.
- **Keyboard-only play:** complete. Attack, movement, hint toggle and the single pointer control all
  have key equivalents; nothing requires a hover state to be understood.
- **High contrast:** drawn as its own state — opaque ink chrome, pure-white text, lifted identity
  fills — with the mob keeping its outline and the meters keeping their numbers.
- **Zoom:** unchanged from step 1 (fixed 1280 × 704, letterboxed, scrolls rather than reflows; desktop
  only per the brief).

## System changes

All additive; no step-1 token is renamed or repurposed. Full sheet in
`design/system/components.html` §8 and §12, sheet screenshot `components-1280.png`.

**New colour roles** (`tokens.css`): `--mob-body` `#2F8C8C`, `--mob-body-dark` `#1F5F60`,
`--mob-accent` `#8FE0E0`, `--mob-eye` `#FFF7E8`, `--avatar-dead` `#6B6480`, `--meter-hp-low`
`#FF6B5A`.

**New sizes:** `--mob-w` / `--mob-h` `32px` (one tile — the *drawn* sprite; the simulated box stays
24 × 48 in `packages/shared`, see the decision below), `--meter-h` `12px` (the existing `.meter`
height, named), `--meter-h-sm` `8px`.

**New components:** `.meter--sm`, `.meter__fill--hp-low`, `.mob`, `.mob--hit`, `.mob__bar`, `.float`
(+ `--damage`, `--exp`, `--kill`), `.announce` (+ `__title`, `__body`).

**Changed:** `.meter__value`'s `text-shadow` became an eight-way ink halo. Reason: a value must be
readable over the fill as well as the track, and cream on `--meter-xp` is 1.6:1 — the halo is the same
device as the avatar outline (ink on gold is 11.0:1). The step-1 HUD draws no meters, so no shipped
screen is affected.

`packages/shared` does **not** need to read `--mob-w`/`--mob-h`: they are art sizes, not collision
sizes. If the Engineer wants one place for the sprite's box, alias it in the client's token module —
the map contract (tile, stage, avatar box, platform thickness) is unchanged by this design.

## Decisions taken (reversible, with the assumption they rest on)

1. **Mob HP in two places, bar numberless.** Assumption: one mob kind in one map makes always-on bars
   free, and the bar/number split keeps each element doing one job. Reversible: hide bars until damage
   is dealt — one condition, no layout change.
2. **The mob is drawn 32 × 32 inside the existing 24 × 48 sim box** (4 px overhang each side, feet on
   the box baseline). Assumption: art size and hitbox are different decisions, and coupling them means
   a spriting change moves a hit. This leaves PRD #21's `ponytail:` box decision untouched; if a later
   mob kind needs a bigger body, that is the `w/h` on `PlayerSim` the technical design already
   anticipates.
3. **The mob is the only cool-hued thing in a warm world.** Assumption: a mob must be identifiable as
   neither scenery nor player at a glance; gold and lilac are already taken by players.
4. **No visual response to the attack key before the server confirms damage.** Assumption: trust in the
   numbers beats input latency feel for a turn-based-in-spirit swing at 33 ms ticks; if a swing feels
   dead, the fix is a swing *pose* (step 4's feel pass), not a fake number.
5. **The engaged-mob chip is "whoever damaged you or you last damaged", no targeting input.**
   Assumption: one mob kind cannot need a target list; a mouse-targeting affordance is a step-4-plus
   design, not a value change.
6. **Level-up banner auto-dismisses; no key dismisses it.** Assumption: the player's hands are on
   movement keys and a fight result should not be one accidental press away from being unread.
7. **No death screen, no death animation, no respawn button.** Assumption: PRD #20 makes death a
   3–5 second wait with no decisions in it, so a control would promise an action that does not exist.
8. **`+40 EXP` is the default kill float; `"Bramblet defeated"` is the words variant.** Assumption: a
   number is faster to read mid-fight; the words variant exists so a later accessibility pass can choose
   it without a redesign.

## Out of scope

Everything PRD #20 excludes: loot drops, inventory, equipment, currency and shop UI (brief item 3);
more than one mob kind, mob families, aggro, ranged attacks, pathfinding (item 4); skills, jobs, buffs,
a boss, chat, parties (item 5); other maps, portals, town, NPCs, quests, dialogue. Also out of scope:
**sound** (the PRD excludes it; a hit's *audio* is the obvious companion to the flash and belongs with
the feature that adds audio); a mob attack animation or a mob that attacks back (PRD decision: touch
damage only); a walk cycle for the mob (a 16 × 16 body reads motion from position, as the placeholder
rects do — see `mob-anatomy.html` §5); target selection UI, damage-over-time, status effects, MP
(the token exists in the system for later steps), a minimap, a party frame, character select, a title
screen, settings, mobile layouts. Also out: real sprite art beyond this specification (the client may
draw `--mob-*` tokens as generated pixel data), EXP-earned-per-kill balance (constants in
`packages/shared`, tuned in PRD step 4), and the mob's `patrol` placement (`MAIN_WORLD`, the Engineer's).

Originality: the Bramblet — its silhouette, its palette and its name — is ours, as are the map name,
the character names and all chrome and copy here. Nothing is traced from, derived from or a lookalike
of any Nexon creature, character, map or UI element.
