import { CHANNEL_LIST_TTL_MS, MAX_CHANNELS, MAX_PLAYERS } from '@slopstory/shared';

// Structure, classes and copy come from design/world/channels.html and design/world/README.md §5
// ("Copy (exact)", "Interactions and keyboard", "Accessibility"); every value is a token from
// design/system/tokens.css. No Phaser and no SDK import: like hud.ts this stays jsdom-testable.

export interface ChannelRow {
  channel: number;
  players: number;
}

export interface ChannelSnapshot {
  open: boolean;
  /** the `.dialog__sub` text */
  sub: string;
  /** the `[role="alert"]` text, null when hidden */
  alert: string | null;
  /** `.skeleton` nodes in the list */
  skeletons: number;
  /** textContent of every focusable node in the dialog, in tab order */
  focusStops: string[];
  /** the footer hint's text, the `<kbd>` spans flattened into one line */
  hint: string;
  button: { label: string; disabled: boolean };
  rows: Array<{
    no: string;
    pop: string | null;
    pill: string | null;
    here: string | null;
    selected: boolean;
    fillClass: string;
    disabled: boolean;
  }>;
  /** GET /channels requests made by this dialog */
  polls: number;
}

export interface ChannelList {
  snapshot(): ChannelSnapshot;
  destroy(): void;
}

const SUB_LOADING = 'Loading populations…';
const SUB_LIVE = `The same map, different players · ${MAX_PLAYERS} per channel`;
const SUB_STALE = 'Last known populations · not live';
const DISCONNECTED = 'Disconnected — the channel list is not live.';
const HERE = 'You are here';
const WAS_HERE = 'You were here';
const UNKNOWN = 'Unknown';
const HINT_CHOOSE =
  '<span class="kbd">↑</span><span class="kbd">↓</span> Choose · <span class="kbd">Enter</span> Join · <span class="kbd">Esc</span> Close';
const HINT_BACK = '<span class="kbd">Esc</span> Back';

type Bucket = { pill: string; pillClass: string; fill: string };

const OPEN: Bucket = { pill: 'Open', pillClass: 'pill--ok', fill: 'meter__fill--open' };
const BUSY: Bucket = { pill: 'Busy', pillClass: 'pill--warn', fill: 'meter__fill--busy' };
const FULL: Bucket = { pill: 'Full', pillClass: 'pill--bad', fill: 'meter__fill--full' };
// a number the client can no longer trust is grey and says so: `Unknown` on a plain pill, never a state hue
const STALE: Bucket = { pill: UNKNOWN, pillClass: 'pill', fill: 'meter__fill--stale' };

/** design/world/README.md §5: `Open` (< 25%), `Busy` (25–99%), `Full` (= `MAX_PLAYERS`). */
function bucketOf(players: number): Bucket {
  if (players >= MAX_PLAYERS) return FULL;
  if (players * 4 >= MAX_PLAYERS) return BUSY;
  return OPEN;
}

// Screen-local anchoring copied from the mock's <style>; the system classes come from tokens.css.
const SHEET = `
  .channels { list-style: none; margin: var(--space-4) 0 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-1); }
  .channel { display: grid; grid-template-columns: calc(var(--tile) * 2.5) 1fr calc(var(--tile) * 3) calc(var(--tile) * 5); align-items: center; gap: var(--space-3); padding: var(--space-2); border: var(--border-1) solid transparent; }
  /* selected is a raised fill AND a 2 px ink edge, never colour alone (WCAG 1.4.1 / 1.4.11) */
  .channel[aria-selected="true"] { background: var(--surface-raised); border-color: var(--border-ink); box-shadow: var(--bevel); }
  .channel__no { font-size: var(--text-sm); color: var(--text-secondary); letter-spacing: var(--tracking-label); text-transform: uppercase; }
  .channel__pop { font-size: var(--text-xs); color: var(--text-primary); letter-spacing: var(--tracking-label); }
  .channel__here { font-size: var(--text-2xs); color: var(--accent-gold); letter-spacing: var(--tracking-label); text-transform: uppercase; justify-self: start; }
  .channel .pill { justify-self: start; }
  .channel--here .channel__no { color: var(--accent-gold); }
  .hint { font-size: var(--text-2xs); color: var(--text-muted); letter-spacing: var(--tracking-label); text-transform: uppercase; white-space: nowrap; }
  .full-msg { font-size: var(--text-xs); color: var(--state-danger); letter-spacing: var(--tracking-label); text-transform: uppercase; }
`;

let dialogSeq = 0;

/** The mock's row and footer rules, injected once per document the way `hud.ts` injects its own. */
function ensureSheet(doc: Document): void {
  if (doc.getElementById('slop-channels-style')) return;
  const style = doc.createElement('style');
  style.id = 'slop-channels-style';
  style.textContent = SHEET;
  doc.head.append(style);
}

const MARKUP = (id: string): string => `
  <div class="scrim"></div>
  <div class="dialog" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
    <div class="dialog__title" id="${id}-title"></div>
    <div class="dialog__sub"></div>
    <ul class="channels" role="listbox" aria-label="Channels" tabindex="0"></ul>
    <p class="full-msg" id="${id}-full" role="alert" hidden></p>
    <div class="dialog__foot">
      <span class="hint"></span>
      <button class="button" type="button"></button>
    </div>
  </div>
`;

/**
 * The channel list of design/world/channels.html: a modal listbox over the live map, polling
 * `GET /channels` and joining through `onJoin`. It draws only what the server answered — a number
 * that has not arrived is a skeleton, and a number it can no longer trust is grey.
 */
export function mountChannelList(
  root: HTMLElement,
  opts: {
    /** `MAIN_WORLD.name` — the title interpolates it */
    mapName: string;
    /** the wire channel this tab stands in (`state.channel`) */
    current: () => number | undefined;
    /** resolves to the server's own message on refusal */
    onJoin: (channel: number) => Promise<string | undefined>;
    /** called once, on Esc and on a successful join */
    onClose: () => void;
  },
): ChannelList {
  const doc = root.ownerDocument;
  const id = `slop-channels-${++dialogSeq}`;
  ensureSheet(doc);

  const tpl = doc.createElement('template');
  tpl.innerHTML = MARKUP(id);
  const added = [...tpl.content.children];
  for (const node of added) root.append(node);

  const dialog = doc.getElementById(id)!;
  const q = <T extends HTMLElement>(selector: string): T => {
    const el = dialog.querySelector<T>(selector);
    if (!el) throw new Error(`channel list markup is missing ${selector}`);
    return el;
  };
  const title = q<HTMLElement>('.dialog__title');
  const sub = q<HTMLElement>('.dialog__sub');
  const list = q<HTMLElement>('.channels');
  const alertEl = q<HTMLElement>('.full-msg');
  const hint = q<HTMLElement>('.hint');
  const primary = q<HTMLButtonElement>('.dialog__foot button');
  title.textContent = `Channels · ${opts.mapName}`;

  /** last known populations, undefined until the first poll answers */
  let numbers: ChannelRow[] | undefined;
  /** what the server itself said when it refused the last join */
  let refusedMessage = '';
  let down = false; // the last poll failed: what is on screen is last known, not live
  let selected = 0;
  let refused: number | undefined; // the channel the server just said no to
  let joining = false;
  let torn = false;
  let notified = false;
  let polls = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  /** The same clamped ratio `hud.ts`'s `percent()` produces, as the percentage the sheet wants. */
  function percent(players: number): string {
    return `${Math.round(Math.min(1, Math.max(0, players / MAX_PLAYERS)) * 100)}%`;
  }

  function span(className: string, text = ''): HTMLElement {
    const el = doc.createElement('span');
    if (className) el.className = className;
    el.textContent = text;
    return el;
  }

  /** The mock's loading row: a skeleton bar and a skeleton number where the populations will go. */
  function skeletonRow(channel: number): HTMLElement {
    const li = doc.createElement('li');
    li.className = 'channel';
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    const meter = span('meter meter--sm skeleton');
    meter.setAttribute('aria-hidden', 'true');
    li.append(
      span('channel__no skeleton', `Ch ${channel}`),
      meter,
      span('channel__pop skeleton', `00/${MAX_PLAYERS}`),
      span(''),
    );
    return li;
  }

  function row(r: ChannelRow, index: number): HTMLElement {
    const here = r.channel === opts.current();
    const bucket = down ? STALE : bucketOf(r.players);
    const li = doc.createElement('li');
    li.className = here ? 'channel channel--here' : 'channel';
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(index === selected));
    if (down) li.setAttribute('aria-disabled', 'true');
    else li.removeAttribute('aria-disabled');
    if (refused === r.channel) li.setAttribute('aria-describedby', alertEl.id);
    else li.removeAttribute('aria-describedby');

    const meter = span('meter meter--sm');
    meter.setAttribute('aria-hidden', 'true');
    const fill = span(`meter__fill ${bucket.fill}`);
    fill.style.width = percent(r.players);
    meter.append(fill);

    li.append(
      span('channel__no', `Ch ${r.channel}`),
      meter,
      span('channel__pop', `${r.players}/${MAX_PLAYERS}`),
    );
    // "you are here" replaces the pill rather than recolouring it, and past tense marks a stale list
    li.append(here ? span('channel__here', down ? WAS_HERE : HERE) : pill(bucket));
    return li;
  }

  function pill(bucket: Bucket): HTMLElement {
    const el = span(`pill ${bucket.pillClass}`);
    el.append(span('pill__dot'), doc.createTextNode(bucket.pill));
    return el;
  }

  /** The selected row is Full, or the server has already said no to it: its Join is dead. */
  function joinBlocked(): boolean {
    if (numbers === undefined) return true; // loading: there is nothing to join yet
    if (refused === selected + 1) return true;
    return (numbers[selected]?.players ?? 0) >= MAX_PLAYERS;
  }

  function render(): void {
    const loading = numbers === undefined && !down;
    if (loading) dialog.setAttribute('aria-busy', 'true');
    else dialog.removeAttribute('aria-busy');
    sub.textContent = down ? SUB_STALE : numbers === undefined ? SUB_LOADING : SUB_LIVE;

    // always MAX_CHANNELS rows, in every state: the list never grows when the answer arrives
    const rows =
      numbers ?? Array.from({ length: MAX_CHANNELS }, (_, i) => ({ channel: i + 1, players: 0 }));
    list.replaceChildren(...rows.map((r, i) => (numbers ? row(r, i) : skeletonRow(r.channel))));

    const message = down
      ? DISCONNECTED
      : refused === undefined
        ? null
        : `${refusedMessage} — channel ${refused} has no room. Pick another.`;
    if (message === null) {
      alertEl.hidden = true;
      alertEl.textContent = '';
    } else {
      alertEl.hidden = false;
      alertEl.textContent = message;
    }

    hint.innerHTML = down || loading ? HINT_BACK : HINT_CHOOSE;
    const reconnect = down;
    const blocked = reconnect ? false : loading || joinBlocked();
    // the mock draws a disabled Join as a plain button: while the list is loading it is no one's primary action
    primary.className = loading ? 'button' : 'button button--primary';
    primary.disabled = blocked;
    if (blocked) primary.setAttribute('aria-disabled', 'true');
    else primary.removeAttribute('aria-disabled');
    primary.textContent = reconnect
      ? 'Reconnect'
      : loading
        ? 'Join channel'
        : `Join channel ${selected + 1}`;
  }

  function move(delta: number): void {
    selected = Math.min(MAX_CHANNELS - 1, Math.max(0, selected + delta));
    refused = undefined; // the player is choosing again; the old refusal is no longer about this row
    render();
  }

  function commit(): void {
    if (down || joining || primary.disabled) return;
    const channel = selected + 1;
    joining = true;
    void opts.onJoin(channel).then((message) => {
      joining = false;
      if (message === undefined) close();
      else if (!torn) {
        // the server's own words, verbatim, on the row the player actually picked
        refusedMessage = message;
        refused = channel;
        selected = channel - 1;
        render();
      }
    });
  }

  function activate(): void {
    if (down) void poll();
    else commit();
  }

  function focusStops(): HTMLElement[] {
    return [...dialog.querySelectorAll<HTMLElement>('[tabindex="0"], button:not([disabled])')];
  }

  function cycle(): void {
    const stops = focusStops();
    if (stops.length === 0) return;
    const at = stops.indexOf(doc.activeElement as HTMLElement);
    stops[(at + 1) % stops.length]?.focus();
  }

  function close(): void {
    destroy();
    if (notified) return;
    notified = true;
    opts.onClose();
  }

  function onKeydown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        close();
        return;
      case 'ArrowUp':
        event.preventDefault();
        move(-1);
        return;
      case 'ArrowDown':
        event.preventDefault();
        move(1);
        return;
      case 'Enter':
        event.preventDefault();
        activate();
        return;
      case 'Tab':
        event.preventDefault(); // trapped: the listbox and the primary button are the only stops
        cycle();
        return;
    }
  }

  async function poll(): Promise<void> {
    polls += 1;
    try {
      const response = await fetch('/channels');
      if (!response.ok) throw new Error(`channels answered ${response.status}`);
      const body: unknown = await response.json();
      if (!Array.isArray(body)) throw new Error('channels answered no list');
      const seen = new Map<number, number>();
      for (const entry of body as Partial<ChannelRow>[]) {
        if (typeof entry.channel === 'number' && typeof entry.players === 'number') {
          seen.set(entry.channel, entry.players);
        }
      }
      // all six rows, always, in order: a channel the answer skipped is one nobody joined
      numbers = Array.from({ length: MAX_CHANNELS }, (_, i) => ({
        channel: i + 1,
        players: seen.get(i + 1) ?? 0,
      }));
      down = false;
    } catch {
      down = true; // the interval keeps ticking, so the list can come back on its own
    }
    if (!torn) render();
  }

  render();
  void poll();
  timer = setInterval(() => void poll(), CHANNEL_LIST_TTL_MS);
  doc.addEventListener('keydown', onKeydown);
  primary.addEventListener('click', () => activate());

  function destroy(): void {
    if (torn) return;
    torn = true;
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    doc.removeEventListener('keydown', onKeydown);
    for (const node of added) node.remove();
  }

  return {
    snapshot(): ChannelSnapshot {
      return {
        open: dialog.isConnected,
        sub: sub.textContent ?? '',
        alert: alertEl.hidden ? null : (alertEl.textContent ?? ''),
        skeletons: list.querySelectorAll('.skeleton').length,
        focusStops: focusStops().map((el) => el.textContent ?? ''),
        hint: hint.textContent ?? '',
        button: { label: primary.textContent ?? '', disabled: primary.disabled },
        rows: [...list.querySelectorAll<HTMLElement>('.channel')].map((li) => {
          const pop = li.querySelector<HTMLElement>('.channel__pop');
          return {
            no: li.querySelector('.channel__no')?.textContent ?? '',
            pop:
              pop === null || pop.classList.contains('skeleton') ? null : (pop.textContent ?? ''),
            pill: li.querySelector('.pill')?.textContent ?? null,
            here: li.querySelector('.channel__here')?.textContent ?? null,
            selected: li.getAttribute('aria-selected') === 'true',
            fillClass:
              li.querySelector('.meter__fill')?.className.replace('meter__fill ', '') ?? '',
            disabled: li.getAttribute('aria-disabled') === 'true',
          };
        }),
        polls,
      };
    },
    destroy,
  };
}
