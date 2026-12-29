# The account gate — PRD #48 (question 6)

Four screens, one job: turn a stranger with a URL into a named character that comes back.
Register/sign-in, character creation with its validation words, the Continue screen for a
returning account, and the one-active-session notice. Guest play is shown beside them so the
difference is visible in the same file.

Desktop only: a fixed `1280 x 704` stage, 1 source px = 2 CSS px, `--tile` 32. Phones are out
of scope. Every colour, size and shadow comes from `../system/tokens.css` by name; there is no
hex literal in this folder.

| Screen | States | Mock |
| --- | --- | --- |
| Gate (sign in / create account) | success, create tab, duplicate handle, weak + mismatched password, submitting, server unreachable, throttled, high contrast | `account.html` `#state-gate*` |
| Character creation | normal, empty, `That name is taken`, reserving | `#state-create*` |
| Continue | normal, loading, session no longer stands | `#state-continue*` |
| One session per account | signed in somewhere else | `#state-kicked` |
| The guest path (for comparison) | guest and signed-in side by side | `#state-guest` |

Screenshots: `account-<state>-1280.png`, each the stage exactly, rendered by the headless
shell at `--window-size=1280,704`. The mock's own `?state=` hook leaves one stage on the page.

## Who has it

The returning desktop player. They played for an hour last night, they want *their* character
tonight wearing the name they chose. Secondarily the first-time visitor, who must reach the
game in one keystroke and not feel stopped by a form.

## The flow

1. **Cold visit.** No session cookie → the gate opens over the live map (`#state-gate`). The
   world is already drawn behind the scrim and the channel bands are still scrolling: the game
   is not waiting for the form, so the form reads as a door, not a wall.
2. **Two paths, equal weight.** `Sign in` and `Create account` are tabs; `Play as guest` sits
   inside the dialog under an `or`, not in a corner. First `Tab` + `Enter` on a cold visit is
   the guest path — the PRD's "nothing gates the first minute behind a form" (req 7).
3. **Register.** Tab to `Create account`, fill three fields, submit. Duplicate handle →
   `That name is taken` under the handle field, focus returned to it, nothing else cleared
   (`#state-gate-taken`). Weak password or a mismatched repeat → one message per faulty field
   (`#state-gate-invalid`). Success → step 4.
4. **Create the character.** `Name your character` (`#state-create`): the name, one of four
   looks, and a preview of the body as other players will see it, name tag included. Submit →
   `Reserving Pip…` (`#state-create-submitting`) → straight into the world. The name is chosen
   **here and nowhere else**: requirement 3 forbids a name field on any in-world message.
5. **Return visit.** A cookie names an account with a character → `Welcome back, Pip`
   (`#state-continue`), no form: the body, its level/HP/EXP/map/channel, and one
   `Continue as Pip`. A cookie whose account has no character → `That character is gone`
   (`#state-continue-error`) with two exits, `Create a character` and `Play as guest`.
6. **Second browser signs in.** This tab's socket is closed within a second
   (`#state-kicked`): the world desaturates and freezes, `Signed in somewhere else`, one
   button `Play here instead`. The other tab keeps playing.

## The screens, element by element

### Gate (544 px wide = 17 tiles, centred on the stage)

| Element | Tokens | Copy (exact) |
| --- | --- | --- |
| Brand | `--accent-gold` `--text-xl`, ink halo (`--border-ink`) | `SlopStory` |
| Tagline | `--text-2xs` `--text-muted` caps | `Fernhollow Glade · a world with other people in it` |
| Tabs ×2 | `.tab`, selected = `--surface-panel` + `--accent-gold` + `inset 0 2px 0 --accent-gold-deep` | `Sign in` / `Create account` |
| Handle label | `.field__label` (`--text-xs` `--text-secondary` caps) | `Handle` |
| Handle input | `.input` — `--surface-sunken` fill, `--world-stone` 2px edge, `--elevation-inset`, `--text-base` `--text-primary` | placeholder `pip` |
| Handle hint | `.field__hint` `--text-2xs` `--text-muted` | `3-16 letters, numbers, dot, dash, underscore` |
| Password label | `.field__label` | `Password` |
| Show / Hide | `.button--ghost.field__toggle`, `aria-pressed` | `Show` / `Hide` |
| Password hint | `.field__hint` | `At least 8 characters` |
| Repeat label | `.field__label` | `Repeat password` |
| Primary CTA | `.button.button--primary` (`--accent-gold` on `--text-on-accent` ink) | `Sign in` / `Create account` / `Try again` |
| Divider | `.divider` `--text-2xs` `--text-muted`, hairlines `--surface-raised` | `or` |
| Guest CTA | `.button` (secondary, `--surface-raised`) | `Play as guest` |
| Footnote | `.status-line` `--text-2xs` `--text-muted` | `A guest keeps nothing. Your name is dealt to you and your level goes when the tab closes.` |
| Errors | `.field__error` `--state-danger` `role="alert"`, plus `aria-invalid` on the input | `That name is taken` · `Use at least 8 characters` · `The passwords do not match` |
| Server down | `.pill--bad` + `role="alert"` | `Cannot reach the server` · `The server did not answer. Try again, or play as guest.` |
| Throttled | `.pill--warn` + `role="alert"` | `Wait 42s` · `Too many attempts. You can try again in 42 seconds.` |
| Submitting | `aria-busy` on the dialog, `role="status"` | `Signing in…` |

The refusal wording is the server's, quoted from PRD #48 (`That name is taken`) or written
once here and sent verbatim by the server. The client never re-phrases a rule it does not own.

### Character creation (608 px = 19 tiles)

Two columns. Left: the name field with its live counter, then the four `.look` cards. Right:
the preview — a `--surface-sunken` well with the chosen body at real size on a `.shadow`, the
`.nametag` above its head at `--nametag-gap`, i.e. exactly how the world will draw it.

| Element | Copy (exact) |
| --- | --- |
| Title / sub | `Name your character` · `Every player will read this over your head · one character per account` |
| Name label / hint | `Character name` · `2-12 letters, numbers, apostrophe, dash` (+ `· N characters left`) |
| Look names | `Hollow` · `Vesper` · `Ember` · `Ash` |
| Chosen mark | `Chosen` (`--accent-gold`, appears only on the selected card) |
| Preview caption | `As other players see you` |
| CTA / back | `Enter Fernhollow Glade` · `Not me — go back` |
| Foot hint | empty field: `Type a name to continue`; chosen: `Your name cannot be changed later`; after a refusal: `Pick another name — the look is kept` |
| Refusal | `That name is taken` |
| In flight | `Reserving Pip…` |

Why the name is 2–12 and the handle 3–16: the tag over the head has to stay narrow enough to
clear the HUD panels (the crowd-clearance rule in `design/world/README.md`), and the handle
never appears in the world, so it can be longer.

### Continue (544 px)

`Welcome back, Pip` / `Signed in pip`, the body on its shadow with its tag, then a two-column
`.stats` grid (owned by `design/system/tokens.css` — see System changes) — `Level 4`, `HP 72 / 72`,
`EXP 410 / 900`, `Map Fernhollow Glade`,
`Channel 2` — `Last seen 9 hours ago · your place on the map is where you left it`, and
`Continue as Pip` beside a `Sign in as someone else` text link. Numbers come from the saved
character (PRD #48 req 6); the screen prints them, it never computes them.

### One session per account

`role="alertdialog"`, `Signed in somewhere else`, sub `Pip · Fernhollow Glade · channel 2`,
body `Your account signed in from another browser, so this tab is no longer playing. Anything
you press here does nothing. Your progress was saved before the connection closed.`, one
button `Play here instead`, focused on arrival. The world behind is `saturate(.35)
brightness(.8)` and frozen: a live-looking world you can no longer affect would be a lie. The
hero is drawn in `sprite-hero--hurt_0` — the body that just stopped.

`Play here instead` re-signs in here (PRD #48 req 5: a new sign-in on the same browser keeps
working), which drops the *other* session rather than this one. It is the only button because
the player must acknowledge that someone else is wearing their name.

### The guest path

The same world and HUD, plus the two words that are not a colour: the tag reads
`Nim · Guest` and the roster row reads `Nim · Guest`, in `--text-muted`
(`.nametag__kind`, 5.2:1 on the scrim over sky). A guest carries no gold: `--nameplate-local`
gold is a *character*'s colour, so a guest can never be mistaken for the local player.
The roster swatch is the character's **look** colour, not chrome gold — a gold swatch above an
ember body is two identities on one person.

## Interactions and keyboard

| Where | Key | Result |
| --- | --- | --- |
| Gate | `Tab` | tabs → handle → password → Show → CTA → guest. The Show button sits in the DOM **after** the input it acts on and is placed back onto the label line by CSS, so typing a password and revealing it is one `Tab`, not a round trip. |
| Gate | `Enter` in any field | submits the visible tab |
| Gate | `←`/`→` on a tab | moves between the two tabs and takes focus with the selection. The pair is **one** stop: the selected tab carries `tabindex="0"`, the unselected one `tabindex="-1"`, in every gate state (`role="tablist"`). The client moves both the selection and the `tabindex` on the arrow keys. |
| Gate | `Esc` | **nothing.** There is no way out of the gate except through one of its three doors — closing the dialog would leave the player in a world they cannot join. |
| Creation | `Tab` | name → four look radios → back link → CTA |
| Creation | `↑↓←→` on a look | moves the selection (native radio group), focus ring drawn by the card |
| Creation | `Enter` | submits when the name is valid; a disabled CTA does nothing at all |
| Continue | `Enter` | `Continue as Pip` |
| Kicked | `Tab`/`Enter` | only `Play here instead` is reachable; `Esc` does nothing |

Focus is managed three ways: on the gate, focus starts in the handle field; after a refusal it
returns to the field at fault; the kicked dialog takes focus on arrival and holds it, because
nothing else on that screen can be done.

`aria-live`: refusals are `role="alert"` (assertive, tied to the field by
`aria-describedby`); in-flight lines are `role="status"`; the dialog carries `aria-busy="true"`
while a request is running.

## Accessibility

- **Contrast, measured on the surface each element is drawn on.** Input text `--text-primary`
  on `--surface-sunken` **17.3:1**; placeholder `--text-muted` **6.3:1**; hint **5.2:1**;
  error `--state-danger` **5.4:1**; label `--text-secondary` **8.1:1**; unselected tab **9.9:1**;
  selected tab **9.0:1**; primary button ink on gold **11.0:1**; link **8.1:1**. All clear
  4.5:1 for text.
- **Control edges (SC 1.4.11).** An input's border is `--world-stone` at **3.6:1** on the
  panel, not the ink border: `--surface-sunken` is 1.2:1 on `--surface-panel`, so an
  ink-edited sunken field would read as a hole in the chrome rather than a control. The look
  cards and the ghost button use the same edge.
- **Nothing is carried by colour alone (SC 1.4.1).** An invalid field is a danger border *and*
  a message the input names; a selected tab changes surface, wording colour and gains a top
  inset line; a chosen look changes surface, thickens its edge *and* prints `Chosen`; a guest
  is a word (`Guest`), not a hue.
- **The hidden radio cannot draw a focus ring,** so `.look:has(input:focus-visible)` draws it:
  cyan `--state-focus` outside a 4px ink ring, the same double ring as everywhere else, so it
  holds on both `--surface-sunken` and `--surface-raised`. Four options with no visible keyboard
  position is not a control.
- **The tab pair is one stop, not two.** Both tabs are native buttons, so without a roving
  `tabindex` each would take its own `Tab`; the selected tab carries `tabindex="0"` and the
  unselected one `tabindex="-1"` in all eight gate states, and `←`/`→` move the selection and
  the `0` together (APG tabs pattern). The focus counts below are measured with that in place.
- **Every state keeps at least one focus stop.** The two in-flight states use
  `aria-disabled="true"` + `aria-busy="true"` rather than `disabled`, so the dialog still has
  somewhere for focus to sit; `disabled` is reserved for the validation case (`Type a name to
  continue`), where the button genuinely must not be reachable.
- **Labels are real:** every `input` has a `<label for>`; the look group is a
  `role="radiogroup"` with an accessible name; dialogs are `role="dialog" aria-modal="true"`
  with `aria-labelledby`.
- **Autofill works and is respected:** `autocomplete="username"`, `current-password`,
  `new-password`. Password managers are the accessible path to a password field.
- **Reduced motion:** the skeleton's pulse is already `steps(2)` and flattens to a static
  `--skeleton-hi` under `prefers-reduced-motion`; the throttle countdown is text, not an
  animation.
- **High contrast** (`data-skin="high-contrast"`) is drawn as its own state
  (`account-gate-contrast-1280.png`): opaque ink surfaces, pure-white text, inner white lines.

## System changes

Additive to `design/system/tokens.css` — no existing token renamed, repurposed or moved. The
map contract (`--tile`, the stage, the avatar and its 2 px ink outline, the platform, the
hero/mob palettes, the parallax bands) is untouched.

- **Tokens:** `--hero-look-1..4-tunic` / `-dark` (four tunic pairs; look 1 is the existing
  hero tunic re-expressed so the picker and the atlas read one source).
- **`.roster`, `.roster__row`, `.roster__row--you`, `.roster__swatch` moved into the system**
  rather than being copied into this mock's `<style>` block. They had lived only in the
  per-mock blocks of `design/hud/`, `design/combat/` and `design/world/identity.html`, so a
  fourth screen using them rendered bare inherited text with no swatch boxes at all — four
  screens now name them and one stylesheet owns them, which is what the brief's "every value a
  screen uses is named in the system" means. The rules are byte-identical to the copies the
  earlier mocks carry (those are frozen reference and keep their own); identity.html's local
  `max-height`/`overflow` on `.roster` stays mock-local.
- **`.stats` and `.stats > .label` moved into the system** for the same reason as `.roster*`.
  They lived only in this mock's `<style>` block, and they are needed by a consumer outside
  `design/`: the Continue screen is built by the client in PRD #48 step 3 (#72), whose criteria
  forbid a new token, so the rules had to belong to the system sheet before that task could read
  them — a client cannot import a per-mock `<style>` block. They are
  **byte-identical** to the two lines this mock still carries: `design/account/account.html`
  is a merged design and stays frozen reference with its own copy, and `design/system/`
  `tokens.css` is now the stylesheet that owns them for every consumer. The grid is the point,
  not the numbers: an inline `min-width` on a `<span>` is ignored, which is how `LEVEL4` and
  `MAPFernhollow Glade` reached a render before the grid replaced it. The label column is
  `calc(var(--tile) * 3)` — wide enough for `Channel` at `--text-xs` — and the row gap is
  `--space-2`; both are existing tokens, so nothing is added, renamed or repurposed.
- **Classes:** `.scrim`, `.dialog`, `.dialog__title/__sub/__body/__foot`, `.field`,
  `.field__label`, `.input`, `.field__hint`, `.field__error`, `.field__toggle`, `.tabs`,
  `.tab`, `.looks`, `.look`, `.look__name`, `.look__state`, `.button--ghost`,
  `.button--ghost[aria-pressed]`, `.link`, `.brand`, `.brand__name`, `.brand__tag`,
  `.divider`, `.nametag__kind`, `.sprite--look-2/3/4`, and
  `.look:has(input:focus-visible)`.
- **Two fixes found by rendering, not by reading:** `.field` needed `position:relative` for the
  absolutely-placed Show button, and `.tab` needed `white-space:nowrap` — a wrapping label made
  the tab pair uneven, which is visible on `design/system/components-1280.png` before the fix.
- `design/system/components.html` gains §13 (form controls and the dialog) and §14 (the four
  looks), and now links `../world/sprites.css` for the hero frames.

## Decisions (reversible, with the assumption they rest on)

1. **The gate is a dialog over the live world, not a separate page.** Assumption: the era's
   login sat on a character-select scene, and the cheapest way to make a form feel like part of
   a game is to keep the game on screen; it also reuses `.dialog` and the scrim rather than
   inventing a page frame. Reversible — a full page is one wrapper.
2. **Guest play is a first-class button inside the gate.** Assumption: PRD #48 req 7 and its
   "no registration wall before play"; the era shipped the same "skip" affordance.
3. **One dialog for both account paths, switched by tabs.** Assumption: two screens that differ
   by three fields invite the player to hunt; measured, the taller of the two is 640 px of the
   704 stage, so both fit without scrolling and nothing jumps when the tab changes.
4. **A look is a tunic-pair swap, not a costume set.** Assumption: PRD #25 step 5 owns real
   looks; until the licensed art lands, a tunic swap is the only change that cannot break the
   silhouette or any measured contrast, and the four names let the picker be built now.
5. **`Show` is a button, not a checkbox.** Assumption: it is an action with a visible result;
   `aria-pressed` carries its state and the label flips to `Hide`, so it never reads as a tickbox
   whose meaning depends on position.
6. **The Continue screen shows real numbers.** Assumption: PRD #48 req 6 says they persist, and
   a returning player's first question is "did I lose anything". They are printed from saved
   state only.
7. **The kicked dialog has one button and no `Esc`.** Assumption: the fact ("someone else is
   you now") must be acknowledged; a dismissal would leave a frozen world on screen pretending
   to be live.
8. **`Play as guest` is secondary-styled, never gold.** Assumption: gold is the game's
   reward colour and the local character's tag colour; making the guest path gold would put the
   cheapest path in the loudest colour.
9. **The password is asked twice at registration instead of adding a strength meter.**
   Assumption: with no e-mail there is no recovery, so the confirmation is the only guard
   against locking yourself out; a meter would be a client-side opinion about a rule the server
   owns.
10. **Character names are 2–12 characters; handles 3–16.** Assumption: tag width is bounded by
    the HUD panels (the crowd-clearance certification), and the handle never appears in the
    world. If the owner wants longer names, the fix is the tag's ellipsis rule, not the field.

## Out of scope

Anything past the four screens: password recovery (PRD out of scope, no mail), a second
character per account (the row permits N, the screen offers one), character or account deletion,
a channel list on the Continue screen (`design/world/` owns that), an in-world rename (PRD #48
req 3 forbids it), CAPTCHA, 2FA, OAuth, and every phone layout. The look sheet PRD #25 step 5
asks for is a different deliverable from the four tunic pairs here: it needs the licensed art.

## The renders

Gate — sign in, create account, duplicate handle, weak/mismatched password, submitting, server
unreachable, throttled, high contrast:

![gate](account-gate-1280.png) ![create account](account-gate-create-1280.png)
![duplicate handle](account-gate-taken-1280.png) ![weak + mismatched](account-gate-invalid-1280.png)
![submitting](account-gate-submitting-1280.png) ![server unreachable](account-gate-error-1280.png)
![throttled](account-gate-throttled-1280.png) ![high contrast](account-gate-contrast-1280.png)

Character creation — normal, empty, name refused, reserving:

![creation](account-create-1280.png) ![empty](account-create-empty-1280.png)
![name taken](account-create-taken-1280.png) ![reserving](account-create-submitting-1280.png)

Continue — normal, loading, session no longer stands; then the one-session notice and the
guest path beside a signed-in character:

![continue](account-continue-1280.png) ![continue loading](account-continue-loading-1280.png)
![character gone](account-continue-error-1280.png) ![signed in somewhere else](account-kicked-1280.png)
![guest and character](account-guest-1280.png)

## Borrowed, with credit

- Modal dialog with focus containment, tablist roving tabindex, radiogroup arrow keys and
  `aria-disabled` on a busy control: W3C ARIA Authoring Practices Guide, dialog / tabs /
  listbox / radiogroup patterns — https://www.w3.org/WAI/ARIA/apg/patterns/
- Field-level error messaging (message tied to the field by `aria-describedby`, colour never
  alone) and the 3:1 non-text contrast floor for control edges: WCAG 2.2, SC 1.4.1 and 1.4.11 —
  https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html
- `autocomplete` values for sign-in and new-account fields: WHATWG HTML, *Autofill* —
  https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#autofill
- The era's own gate: an MMO login/character-select scene that stays on the game's art rather
  than a web page, and a "skip/quick play" path that keeps the first minute free — the era
  interface study of the Curio collection — https://curioresearch.com/maplestory/
- Password-visibility toggles as buttons with a label flip (`Show`/`Hide`) rather than a
  checkbox: GOV.UK Design System, text input pattern —
  https://design-system.service.gov.uk/components/text-input/
