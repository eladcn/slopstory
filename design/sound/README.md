# design/sound — the sound HUD (PRD #99)

Who it is for: the desktop-browser player who arrives to a game that must sound like a game within
seconds, and the one who does not want it to. Screens at 1280 wide; phones are out of scope (team
brief). Every value is named in `../system/tokens.css`; nothing on these screens invents a colour.

Mock: `sound.html` (`?state=<state id>` renders one state at exactly 1280×704). The world block is
the same stand-in as `design/hud/hud.html` and `design/combat/combat.html` — placeholder avatars and
the bare name tags that ship today — so the chrome can be diffed against both.

**The whole interface is three states of one element plus one row in the controls hint.** That is
deliberate: PRD #99 owns audio, and the visual half of "a game that sounds like a game" is already
shipped — `design/world/` drew the drop shadow, the eight-way ink halo on the name tag and the
crowd. Those are the game's visible rhythm. What a sound HUD has to do is make the two kinds of
silence distinguishable in words and give the player one key.

---

## The three questions the PRD asks, answered up front

### 1. Which key mutes, and how the game says so without a new colour

**`M` mutes.** It is not in the client's key set (`←`, `→`, `Space`, `↑`, `↓`, `J` — plus the `H` and
`Esc` `hud.ts` already answers), so it costs nothing and cannot be shadowed by movement. Not `Tab`
(that is the only key that reaches the reconnect button), not a bare arrow or modifier.

**The choice persists** at `slopstory.sound.muted` in `localStorage`, the sibling of the existing
`slopstory.hud.hint`. Unmuted by default at a master volume in `packages/shared/src/constants.ts`.
The `hud.ts` `try/catch` around storage is the precedent — persistence is a nicety, never a
dependency of playing.

**How it says so: three states, one column, no new colour.**

| State | What is drawn | Why |
| --- | --- | --- |
| unmuted, audio permitted | **nothing** in the sound column | A permanent "Sound on" chip teaches nobody anything and costs a row of the stage. Absence is the signal. |
| muted by the player | `<span class="pill pill--neutral" role="status">` `Sound off` | The player's own choice. Neutral ink, not a fault colour. `role="status"` so a screen reader hears the word at the moment the key is pressed. Not focusable — the control is the key. |
| unmuted, but the browser has not permitted audio | `<button class="pill pill--button pill--warn">` `Enable sound` | Chrome refuses to start audio before a gesture, so the theme *cannot* play on its own. Without this the game is silently broken with no word about it. A real `<button>` so Tab reaches it and the system focus ring can draw. |

The two silences are told apart by **the words, never by colour** (WCAG 1.4.1): `Sound off` is the
player's, `Enable sound` is the browser's. `--text-secondary` is a *defined role* being used for a
neutral state — the same kind of reuse that let `--state-danger` become the low-HP fill — so this
adds no colour to the sheet; it adds two classes that compose the existing `.pill` box.

**Why `M` is listed in the hint and the pill is not part of the hint.** `H` hides the hint; the sound
pill survives it, because it is the one word that explains why the game is quiet. The two hides are
independent and can be stacked in any order (`state-muted-hint-hidden`).

### 2. The sound of the world, in words a pack search can be graded against

Fernhollow Glade is a green glade at midday with other people in it. Its theme should feel like:

> **A calm, major-key fantasy town theme in the 90–120 BPM range: a singable, memorable melody on
> plucked strings or a solo woodwind, answered by a second voice a third or sixth above; light
> harp or bell arpeggio under it; a soft hand-drum on the beat that never dominates; no
> synthesis-of-the-2010s pad, no drop, no tension that needs resolving. Loopable seamlessly.
> It should sound like a place you return to safely, and it must still be listenable forty
> minutes later.**

Negative list for the search, as useful as the positive one: no percussion loop that masks a hit
(the ladder's stings live in the same register), no full-orchral crescendo, no vocal, no
chiptune-with-chiptune-drum-kit aggression (that is a battle track), no track whose first four bars
are its only memorable idea (it loops for the whole session).

**A note on the era, because it changes which pack to search for.** The era's town themes were
*orchestral, not chiptune* — flutes, violins, piano, harp, bells, drums — and the era's own
well-remembered town theme sits around 130 BPM in a major key ([area-music study](https://larry.science/post/the-sounds-of-maplestory/),
[track metadata](https://maplestory-music.fandom.com/wiki/AboveTheTreetops),
[genre study](https://epub.uni-bayreuth.de/322/1/ACT2011_02_Summers.pdf)). A chiptune-only pack
reads as "retro platformer", not as this genre's MMO. So the pack search should be graded against
*instrumentation and mood* first, and "is it chiptune" is not a pass.

**Verified candidates** (licence read on each page today, not assumed; `CREDITS.md` names source,
author and licence in the pull request that adds each file):

| Pack | Author | Licence | Measured / noted |
| --- | --- | --- | --- |
| [Town Theme RPG](https://opengameart.org/content/town-theme-rpg) | cynicmusic | CC0 | harps and recorders, "calm/home/cabin/town" tags — the closest match to the brief above; **MP3 only**, so it needs converting to OGG before commit (see the tooling gap below) |
| [15 Melodic RPG Chiptunes](https://opengameart.org/content/15-melodic-rpg-chiptunes) | Aureolus_Omicron | CC0, "no credit required" | I fetched and parsed the Ogg headers: `rpgchip03_town` **107.66 s**, `rpgchip05_pavane` **80.00 s**, `rpgchip10_fountain_of_the_fairies` **215.73 s**, all 44.1 kHz stereo. Loopable, melodic, and long enough that a seam is not heard every twenty seconds. **No loop markers embedded** (Vorbis comments hold only `Software=LMMS`), so loop points must come from authored map data, as PRD req 3 requires |
| [Bite Sized: RPG Tunes](https://opengameart.org/content/bite-sized-rpg-tunes) | Guy G. Gamerson | CC0, "Credit Is not needed" | `05_-_town` measured **33.91 s** — too short for a map bed on its own, right size for a channel's second map later |
| [Pixel Adventure](https://lashman.itch.io/pixel-adventure-chipture-music-collection) | lashman | CC0 v1.0 Universal, "No generative AI was used" | 20 tracks, **each ships a `(loop)` variant** — the only candidate here that hands you a seamless loop rather than asking you to find one; files are 5–21 MB, so trim to one or two, not the pack |
| [Level up, power up, Coin get (13 Sounds)](https://opengameart.org/content/level-up-power-up-coin-get-13-sounds) | wobbleboxx | CC0, credit not required | the SFX ladder below; 13 short stings covering level-up, hit, ding, click |

Originality: none of these is Nexon-derived, transcribed or a lookalike (team brief, Originality).
If a track turns out to be a note-for-note match for anything from the era, it does not go into the
build — that is the owner's decision, never a commit.

### 3. Which events get a sound first, and which stay silent

The ladder is ordered by *what the player is doing at that moment*, and it follows PRD req 4: a
sound fires only on the server-confirmed state change, never on the client's guess — the same lie a
phantom damage float is.

| Order | Event | Fires on | Why here |
| --- | --- | --- | --- |
| 1 | map theme | world boot + first snapshot | without it nothing else is judged as a game |
| 2 | **hit** | server-confirmed damage | the only sound the player triggers dozens of times a minute; it *is* the feedback |
| 3 | **kill** | mob death on the wire | the payoff of a sequence, and the cue that a drop may exist |
| 4 | **level-up** | the level field changing | the reward that already has a gold banner; sound makes it land in the body |
| 5 | **death** | `anim === 'dead'` | the moment that costs something |
| 6 | **respawn** | the timer completing | closes the death, tells the player their keys work again |
| 7 | channel / map change | the join resolving | PRD step 3's crossfade |

**Must stay silent**, because every added sound competes with the ones above — this is the whole
reason the ladder stays short:

- **Running and climbing have no footsteps.** At `RUN_SPEED` 260 px/s that is dozens of triggers a
  second at best, a machine-gun at worst, and the era itself does not do it.
- **Jump and land** have no sound in step 1–2. A landing thud is the first candidate for step 4's
  "pass that fills the ear" *if* it survives being heard four hundred times.
- **Swinging** (the wind-up) is silent; only the confirmed hit sounds. Predicted audio is the lie
  req 4 forbids.
- **Taking a touch** has no dedicated sound in this ladder — the low-HP label, the red fill and the
  number already say it, and a repeated contact sound at `HURT_INVULN_MS` intervals becomes noise.
- **Roster joins and leaves, the connection pill's every flip, and any HUD tick** stay silent. A
  browser game that beeps when other players exist is unplayable in a tab.
- **The mute key itself.** No confirmation blip: the silence *is* the confirmation, and a sound on
  mute is the sound the player just asked to stop.

---

## Flow, step by step

1. Player opens the game. World draws, first snapshot lands, `#assets/audio/*` is loaded.
2. If the browser permits audio (a prior gesture exists) and the stored choice is unmuted → the bed
   plays from world boot, seamless, and **the sound column holds nothing**.
3. If the browser has not permitted audio → `Enable sound` appears under the connection pill. The
   first keypress or click anywhere resumes the context and starts the bed automatically; the button
   is for the mouse-only player and for anyone who never finds `M`.
4. `M` → all buses muted, `Sound off` appears in the column, the choice is written to
   `slopstory.sound.muted`. `M` again → muted state cleared, the word disappears.
5. Reload → the stored choice is read before the first snapshot, so a player who muted comes back
   silent and still sees why.

## The elements

| Element | Anchor | Classes | Text and style |
| --- | --- | --- | --- |
| sound column | shares `.hud-right` (`top/right --space-4`), sits **under the connection pill, above the roster panel**, gap `--space-2` | — | holds nothing when sound is on |
| muted pill | in the column | `.pill .pill--neutral` + `role="status"` | `Sound off` — `--text-2xs`… `--text-xs` caps, `--tracking-label`, `--text-secondary`, ink border, `--surface-scrim` |
| blocked button | in the column | `<button>` `.pill .pill--button .pill--warn` | `Enable sound` — same box as the pill, `--text-primary` with a `--state-warning` dot, `--elevation-raised`, focus ring from the global `:focus-visible` |
| mute row | in the existing controls list | `<li>` + `.kbd` | `M` `Mute`, identical shape to the `J Attack` row |

Copy is exact and there is none of it anywhere else: `Sound off`, `Enable sound`, `M` `Mute`.

## States

`sound.html` draws six, each screenshotted at 1280×704:

| State | PNG | What proves it |
| --- | --- | --- |
| playing | `sound-playing-1280.png` | nothing in the column; `M` in the hint |
| muted | `sound-muted-1280.png` | `Sound off` in neutral ink |
| blocked | `sound-blocked-1280.png` | `Enable sound` as a focusable button |
| muted, hint hidden | `sound-muted-hint-hidden-1280.png` | the pill survives `H` |
| muted in combat | `sound-muted-in-combat-1280.png` | the step-2 screen with its own chrome on, and the rule below held down by the states drawn in `design/combat/` |
| high contrast | `sound-high-contrast-1280.png` | the same words on the `high-contrast` skin |

`sound-loading-1280.png` is the joining state: no sound chrome at all, because there is no audio
object yet and a button that cannot do anything is worse than no button.

### Renders

![sound on — nothing in the column](sound-playing-1280.png)

*Sound on: the sound column holds nothing, and `M` sits in the hint beside `J` and `H`.*

![muted by the player](sound-muted-1280.png)

*Muted: `Sound off` in neutral ink, under the connection pill, above the roster.*

![the browser has not permitted audio](sound-blocked-1280.png)

*Blocked: `Enable sound` as a real `<button>` — cream word, amber dot, ink edge. The word, not the
colour, is what separates it from `Sound off`.*

![muted with the hint hidden](sound-muted-hint-hidden-1280.png)

*`H` hides the hint; the pill survives it.*

![muted during combat](sound-muted-in-combat-1280.png)

*Muted with the step-2 chrome on — muting costs feel, never information.*

![joining](sound-loading-1280.png)

*Nothing in the column before the first snapshot.*

![muted, high contrast](sound-high-contrast-1280.png)

*The same words on the `high-contrast` skin.*


## Interactions and keyboard

| Input | Where | Does | Focus |
| --- | --- | --- | --- |
| `M` | anywhere in the stage | toggles mute, persists, pill appears/disappears | takes none |
| `Tab` | blocked state only | reaches `Enable sound` (the hint's keys are not controls) | the one stop |
| `Enter` / `Space` on the button | blocked state | resumes the audio context, starts the bed, the button removes itself | — |
| first keydown/pointerdown | any state | the same resume, so the player who never finds the button is not punished | — |
| `H` | anywhere | hides the hint only; the sound pill is not part of it | — |

`M` must be answered before the key events reach movement handlers and must not fire while a text
field has focus — `gate.ts` already answers the same problem for its own keys; follow that shape.

## Accessibility

- **Two silences, told by words** (`Sound off` vs `Enable sound`), never by hue — WCAG 1.4.1.
- **Measured contrast** (computed, not estimated), text on `--surface-scrim` over the sky the
  element actually sits on: `Sound off` in `--text-secondary` **6.65:1** (worst case over
  `--world-sky-high`; 7.18:1 over `--world-sky`); `Enable sound` text in `--text-primary`
  **11.65:1**; the `--state-warning` dot **8.10:1**. On the panel they are 8.1:1 and 14.2:1.
  Every one clears AA for small text (4.5:1) and AAA for large (4.5:1/7:1).
- **The button is a `<button>`**, so it is in the tab order and the global double focus ring
  (`--state-focus` over an ink ring) can draw; a `<span>` cannot take either — WCAG 2.1.1 / 2.4.7.
  Its edge is the 2px ink border on a `--surface-scrim` box: **3:1+** against sky, sky-high and
  grass alike — WCAG 1.4.11 non-text contrast.
- **`role="status"` on the muted pill**, so the word is announced when the key is pressed. A muted
  player cannot hear whether `M` did anything, so the screen reader is their only confirmation —
  this is the one place the element must be in the a11y tree, and it is why the pill is not
  `aria-hidden` while the world's name tags are.
- **Nothing here is the only channel for an event.** Every muted event keeps the visual twin
  `design/combat/` already ships: hit = white float + the `mob--hit` whiten, kill = gold float + the
  chip removed, level-up = the gold banner with its sentence, low HP = the label `HP · LOW` + the
  number, death = scrim and `You are down`. A player who never unmutes loses feel, not information
  (WCAG 1.4.2 is the inverse concern and is served by `M` being one key away).
- **Audio does not start on its own in a way the player cannot escape**: unmuted by default is safe
  precisely because the browser gates the first gesture, and `M` + `localStorage` means the choice
  outlives the tab.

## System changes

`design/system/tokens.css` gains two classes and **no token** (the PRD's own constraint: the tokens
sheet stays the contract):

- `.pill--neutral { color: var(--text-secondary); }` — a defined text role used for a neutral state.
- `.pill--button` — the pill as a real `<button>`: `font-family: inherit`, `cursor: pointer`,
  `color: var(--text-primary)`, `--elevation-raised`, and a hover that goes gold with the panel fill
  like every other control.

`design/system/components.html` §7 now draws both (the previous "neutral" cell used an inline
`style="color:…"` override, which is exactly what a component sheet should not have to show) and the
sheet was re-rendered to `components-1280.png`.

`design/sound/sound.html` copies the mock-local `.status*` and `.target*` rules verbatim from
`design/combat/combat.html`, so the combat screen can be drawn without editing a merged mock. Those
rules are candidates for the same promotion that moved `.roster*` and `.stats` into the system sheet
(a fourth consumer outside `design/` needs them byte-identical); they are **not** promoted here
because nothing outside the design needs them yet.

## Audio contract the screens imply

Not design decisions — stated so the mock and the code agree on names:

- Files under `packages/client/public/assets/audio/`, each named in `CREDITS.md` with source, author
  and licence **in the PR that adds it** (PRD req 1).
- Loop points in authored map data beside the map (PRD req 3), never in the scene, and not in the
  file's Vorbis comments — measured: the CC0 candidates carry no loop markers.
- One master volume constant in `packages/shared/src/constants.ts`, one `boolean` mute state in the
  HUD's own storage; `devtools.ts` exposes `__slop.self().muted` so the smoke test asserts the state
  and the play call, never audibility (PRD req 7).

## Decisions (reversible, with the assumption each rests on)

1. **`M`, not `Tab`, not `Ctrl+M`.** Assumption: `M` is unclaimed by the movement set and
   mnemonic; reversible — it is one string in `hud.ts` plus the hint row.
2. **Absence is the on-state.** Assumption: a persistent "Sound on" chip is noise; if playtests show
   players cannot find the control, the reversal is a chip that shows for ten seconds after boot,
   not a permanent one.
3. **The blocked state is a button, the muted state is a pill.** Assumption: the two silences differ
   in who caused them, and only one of them has an action. Reversible: make both buttons; the words
   still do the distinguishing.
4. **No new colour token.** Assumption: `--text-secondary` already means "chrome text that is not a
   verdict". Reversible: a `--state-neutral` token is one line if a second neutral state ever needs
   the same word.
5. **The pill is not part of the hint.** Assumption: the hint is a tutorial, the pill is a status;
   hiding a tutorial should not hide the explanation for why the game is quiet.
6. **Orchestral packs are graded as seriously as chiptune ones.** Assumption: the era's town music is
   orchestral, so a chiptune-only pick optimises for "retro" over the genre. Reversible at any time —
   one file, one `CREDITS.md` line.

## Out of scope

Volume sliders and any mixer UI, separate music/SFX buses, a settings window (the PRD's own
out-of-scope list — if one is ever designed it is its own `design/` directory), positional audio,
an audio visualiser or "bars" icon (a pixel HUD has no business drawing spectrum bars), ambient
weather beds, voice, a title screen, and any Nexon-derived audio.

## Borrowed from, and measured rather than remembered

- Genre placement of the mute control in the corner status group, and a mute that always speaks in
  words: MDN's guidance on accessible audio controls
  (https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Roles/alert_role) and W3C WCAG
  1.4.1 / 1.4.2 / 1.4.11 (https://www.w3.org/WAI/WCAG22/quickref/).
- Autoplay gating as a design state rather than a bug: Chrome's autoplay policy means a
  self-starting theme is not a thing a browser hands you
  (https://developer.chrome.com/docs_autoplay) — hence the `Enable sound` state existing at all.
- The era's actual instrumentation and tempo, cited under question 2 above.
- Ogg loop-marker behaviour and why loop points belong in map data: Phaser's Web Audio manager
  documents markers and loop points as data
  (https://phaser.io/tutorials/guides/rendering-concepts).
- Licences and durations for every named pack: read from each source page and each file's Ogg
  headers today (see the table under question 2).

## Tooling gap to settle before step 1 lands (not a design blocker)

The sandbox has no `ffmpeg`, no `sox` and no audio encoder — I parsed the candidate files' Ogg
headers in pure Python to get their durations and their (absent) loop markers. Two consequences the
Engineer will hit: the best instrumented candidate (`Town Theme RPG`) ships **MP3 only**, and
"seamless" is a claim to verify per file, not to take from a pack's page. So either step 1 adds a
committed conversion under `npm run assets` (the same rule PRD req 2 sets for synthesised stings —
generated by the existing step, committed, never produced per frame), or step 1 picks one of the
CC0 **OGG** candidates and skips conversion entirely. My recommendation is the second for step 1 —
`15 Melodic RPG Chiptunes` or `Pixel Adventure`'s `(loop)` variant, which is authored to loop — and
the first only when an orchestral track earns the extra tooling.
