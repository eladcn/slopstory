# Game HUD — Step 1 (Fernhollow Glade)

One screen: the playing field at 1280 wide with the whole of Step 1's interface on it. Every
value is a token from `design/system/tokens.css` named in this file; the mock links that
stylesheet directly, so what renders here is what the client will render.

**Problem:** [PRD #1 — One map, two tabs, both players moving smoothly](https://github.com/eladcn/SlopStory/issues/1).
User goal in one line: a player with two tabs open wants to see the same map in both, tell
instantly which character is theirs and which is the other player's, and know that they are
connected — while their hands stay on the movement keys.

**Reuses:** nothing shipped yet (the repository had only a LICENSE when this was drawn). Reuses
the system: `.panel`, `.pill`, `.pill__dot`, `.label`, `.kbd`, `.skeleton`, `.button`,
`.button--primary`, `.avatar`, `.avatar--local`, `.avatar--remote`, `.nameplate`, `.ground`,
`.platform`, `.ladder`, `.visually-hidden`, and the `data-skin="high-contrast"` variant.

**Borrowed patterns (cited, not copied):** RPG/MMO HUD element placement — roster/status top-right,
persistent help bottom-left, player identity where the eye returns (game-UI fundamentals,
design-ai; Unreal wiki "HUD design": left column for messages, centre for critical game info,
right for player state). Per-player colour linking of avatar, nameplate and roster swatch so a
body is identifiable before its label is read (shared-screen side-scroller convention,
promptdict game-UI genre roundup). Integer-scale pixel rendering and nearest filtering (MDN
"Crisp pixel art look with image-rendering"; Nerulio "Game UI Scale Preview" on integer scale,
safe areas and contrast). 3:1 floor for meaningful graphics (W3C WAI, "Understanding SC 1.4.11
Non-text Contrast").

---

## Flow

The player is already in the map; the HUD only reports and answers.

1. Player opens `http://localhost:2567` in a tab. The stage paints the map and their own avatar
   immediately; the roster is a skeleton and the pill says `Joining` (**loading**).
2. The room attaches. The pill becomes `Connected`, the roster fills in, the skeleton is gone
   (**success**, one player: the `You are the only one here` callout appears — **empty**).
3. Player opens the same address in a second tab. In tab A the callout disappears, the roster
   reads `Players 2/8`, and a lilac avatar appears in the world (**success**).
4. Player runs, jumps, drops through a platform and climbs the ladder with the keys the bottom-left
   hint lists. The hint hides under <kbd>H</kbd> and stays hidden on the next visit.
5. If the room drops, the pill becomes `Reconnecting`, the world freezes at last known positions,
   the roster keeps its last names (**warning**). If retries fail, the world dims behind an ink
   scrim and the dialog offers `Reconnect` (**error**).
6. Player presses <kbd>Enter</kbd> on `Reconnect`, the room re-attaches and the HUD returns to
   **success**.

## Screens

### Game HUD — `hud.html`

All six states are stacked in one file, each under a heading naming it; `#state-<name>` (a
3-line mock-only selector, no framework, nothing cross-origin) shows one state alone so it can
be captured at exactly 1280 × 704 — one stage, no page furniture.

![success](hud-success-1280.png) ![loading](hud-loading-1280.png) ![empty](hud-empty-1280.png)
![warning](hud-warning-1280.png) ![error](hud-error-1280.png)
![high contrast](hud-high-contrast-1280.png)

Stage: `1280 × 704` (`--stage-w` × `--stage-h`, 40 × 22 tiles of `--tile`). Letterboxed on
`--page-bg`, never scaled. Corner insets `--space-4`.

| Element | Anchor | Built from | Look, by token |
| --- | --- | --- | --- |
| Map plaque | top-left | `.panel` | `--surface-panel`, 2px `--border-ink` ring + `--elevation-panel` + `--bevel`; name `--text-md` `--text-primary`; sub `--text-2xs` `--text-muted` uppercase |
| Connection pill | top-right, above roster | `.pill` | `--surface-scrim`, ink ring, `--text-xs` uppercase + `--tracking-label`; dot `--space-2` in the state colour |
| Roster | top-right, under pill | `.panel` + rows | `--text-secondary` label, `--text-xs` `--text-primary` rows, `--space-3` swatch with 2px ink border, row gap `--space-1` |
| Controls hint | bottom-left | `.panel` + `.kbd` | label `--text-secondary`; rows `--text-xs` `--text-secondary` uppercase; chips `--surface-chip` / `--text-on-chip` with `--elevation-raised` |
| You chip | bottom-right | `.panel` + row | as roster; name in `--nameplate-local` |
| Nameplate | 8px above an avatar, centred | `.nameplate` | `--surface-scrim`, ink ring, `--text-xs` uppercase; local `--nameplate-local`, remote `--nameplate-remote` |
| Avatar | world coords from the server | `.avatar` | `--avatar-w` × `--avatar-h`, fill `--avatar-local` / `--avatar-remote`, `--avatar-outline` ink border (task #3's solid rect) |
| Empty callout | bottom-centre, `--space-12` up | `.panel` | title `--text-sm` `--text-primary`; body `--text-sm` `--text-secondary`; URL chip `--surface-sunken` |
| Reconnect dialog | centre-ish, `--space-12` up | `.panel` + `.button--primary` | `--elevation-float`; world behind `--surface-scrim`; title `--text-md` `--state-danger`; body `--text-sm` `--text-secondary` |
| Skeleton | in place of roster rows | `.skeleton` | `--skeleton` ↔ `--skeleton-hi`, `steps(2,end)` 1.2s, off under `prefers-reduced-motion` |

World pieces are drawn with `.ground`, `.platform`, `.ladder` and decorative `.cloud` / `.hill`
from the system, so the stand-in map and the real one read the same. The real layout is data in
`packages/shared/src/world.ts`; these mocks are not the map. Identical world block in all six
states so a reviewer can diff the chrome alone.

## States — what changes

| State | Pill | Roster | Anything else |
| --- | --- | --- | --- |
| success (2 players) | `Connected` `--state-success` | `Players 2/8`, `Pip · You`, `Jo` | nameplates on both avatars |
| loading | `Joining` `--state-warning` | label skeleton + one row skeleton, `aria-busy="true"` | own avatar shown; nothing waits on the network |
| empty (1 player) | `Connected` | `Players 1/8`, `Pip · You` | bottom-centre callout with the URL |
| warning (reconnecting) | `Reconnecting` `--state-warning` | `Players 2/8`, last known names kept | positions frozen; **no** red, **no** dialog — it may self-heal |
| error (disconnected) | `Disconnected` `--state-danger` | hidden | scrim over the world, `Reconnect` dialog, focus lands on the button |
| high contrast + hint hidden | `Connected` | `Players 2/8` | `data-skin="high-contrast"`: opaque ink panels, white text, #FFD400 / #7FC8FF avatars |

## Interactions

Step 1's HUD has exactly one control and two keys. Movement keys belong to the game
(`packages/client` input), listed here so the copy and the hint cannot drift from them.

- <kbd>←</kbd> / <kbd>A</kbd> run left, <kbd>→</kbd> / <kbd>D</kbd> run right; <kbd>Space</kbd> /
  <kbd>↑</kbd> jump; <kbd>↓</kbd> / <kbd>S</kbd> + <kbd>Space</kbd> drop through a one-way
  platform; <kbd>↑</kbd> climb a ladder, <kbd>↓</kbd> descend, <kbd>Space</kbd> release.
- <kbd>H</kbd> toggles the controls hint. Hidden state persists between visits (dev-only storage,
  `window.__slop` absent in production per PRD requirement 7). Focus is never on the hint, so
  hiding it cannot strand focus.
- <kbd>Esc</kbd> dismisses the "only one here" callout. It also dismisses itself when a second
  player joins.
- `Reconnect` — the only focusable element in the disconnected state. Pointer: re-enters the room.
  Keyboard: <kbd>Tab</kbd> reaches it in one stop from the page start, <kbd>Enter</kbd> or
  <kbd>Space</kbd> activates. While the dialog is open, <kbd>Tab</kbd> stays inside it and
  <kbd>Esc</kbd> does nothing — there is nowhere else to go.
- The pill, roster, plaque, hint and nameplates are not interactive: no hover, no cursor change,
  no focus stop. This matters for the two-tab check — the player's keys must never be captured by
  chrome.
- Hover: `Reconnect` only — background `--surface-panel`, label `--accent-gold`. Active: the button
  shifts down 4px and its shadow drops (the ink offset is the press feedback).
- Focus visible: 2px `--state-focus` outline, `outline-offset` 2px, plus a 4px `--border-ink`
  ring so the cyan holds ≥ 3:1 against sky as well as against panel.

## Copy (exact)

- Map plaque: `"Fernhollow Glade"`, `"Map 1 of 1"`.
- Pill: `"Connected"` / `"Joining"` / `"Reconnecting"` / `"Disconnected"`.
- Roster: `"Players 2/8"`, `"Players 1/8"`, `"Players 0/8"`; rows `"Pip · You"`, `"Jo"`, `"Pip"`.
- Hint: `"Controls"`, `"Run"`, `"Jump"`, `"Drop through"`, `"Climb ladder"`, `"Hide this"`; chips
  `"←"`, `"→"`, `"Space"`, `"↓"`, `"↑"`, `"H"`.
- You chip: `"You"`, `"Pip"`.
- Nameplates: `"You · Pip"` in the controlling tab, `"Jo"` for the other player.
- Loading roster, for a screen reader: `"Loading player list"`.
- Empty callout: `"You are the only one here"`, `"Open this address in a second tab to bring a
  friend into the same map."`, and the URL verbatim as served (`http://localhost:2567`).
- Disconnect dialog: title `"Lost connection"`, body `"Your character has been left in
  Fernhollow Glade. Reconnect to carry on where you stopped."`, button `"Reconnect"`.

No exclamation marks, no apologetic voice, no "oops". The map name in the dialog body is the
live one, not a string literal — the client interpolates it.

## Accessibility

- **Focus order:** page → `Reconnect` (disconnected state only) → nothing else. Every other HUD
  element is `aria-hidden="false"` but non-interactive and carries no `tabindex`. Keyboard paths
  above; the game's own keys are read from the document level so they work with focus on `body`.
- **Labels / roles:** roster `role="status"` + `aria-label="Players in this map"` and
  `aria-live="polite"` so a join or leave is announced once, in words ("Players 2/8"); loading
  roster `aria-busy="true"` with the text `"Loading player list"` in place of the visuals;
  empty callout `role="status"`; dialog `role="alertdialog"` with `aria-labelledby` /
  `aria-describedby`. Skeletons are `aria-hidden="true"`.
- **Not colour-only:** the connection state differs in wording as well as hue; local vs remote
  differs by the word `"You"` in the nameplate and roster, and by position (the local avatar is
  the one that responds to keys), not by fill colour alone; every meter (Step 2) prints its
  number inside the bar.
- **Contrast (measured, WCAG AA / SC 1.4.11):** primary text on panel 14.2:1, secondary 8.1:1,
  muted 5.2:1, gold 9.0:1, danger 5.4:1, success 9.3:1, warning 9.9:1, cream on the scrim over
  sky 16.5:1, cream on `--state-danger-fill` 5.0:1, focus ring on panel 10.9:1. Chrome never sits
  on sky directly: an avatar's 2px ink outline is what carries it (bare fill on grass is 1.9:1,
  on sky 1.1:1; with the ink outline the silhouette reads 7.4:1). Full table in
  `design/system/README.md` §2.
- **Text size:** nothing below `--text-2xs` 10px, and it is used only for the plaque subtitle.
  Everything the player must act on is `--text-sm` 14px or larger.
- **Motion:** the only animation is the skeleton pulse, `steps(2,end)`, disabled under
  `prefers-reduced-motion: reduce` (it holds its lit frame instead).
- **Keyboard-only play:** Step 1 needs no pointer at all; the one pointer control has a keyboard
  equivalent.
- **High contrast:** `data-skin="high-contrast"` is the same layout with opaque ink surfaces,
  pure-white text and lifted identity fills — drawn as its own state above, not promised.
- **Zoom:** the stage is a fixed 1280 × 704 box; at browser zoom it letterboxes and scrolls
  rather than reflowing. Acceptable for Step 1 (desktop only per the brief); revisit if a
  settings screen arrives.

## System changes

None beyond what `design/system/tokens.css` already defines — this design is the system's first
consumer. Two named gaps, recorded rather than invented here:

1. `--font-hud` is a monospace stack until a licensed pixel font lands (`design/system/README.md` §3).
2. `.cloud` / `.hill` in the mock are decorative world art. They belong with the map renderer
   (`packages/client`), not with UI; the client may draw them as generated textures instead. Only
   their colours are tokens.

## Out of scope

Everything PRD #1 excludes: HP/EXP/level meters (defined in the system, deliberately absent from
this HUD), monsters and combat, loot/inventory/currency/shop UI, minimap, chat, quests, jobs and
skill bars, party frames, title screen, settings menu, character select, mobile layouts, sound.
Also out of scope: the map layout itself (data in `packages/shared`, owned by the Engineer), real
sprites (they replace the placeholder rects with the feature that needs them), and any Nexon-derived
art, name or layout — the palette, map name, character names and chrome here are original.
