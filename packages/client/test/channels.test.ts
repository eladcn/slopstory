import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  CHANNEL_LIST_TTL_MS,
  MAIN_WORLD,
  MAP_IS_FULL,
  MAX_CHANNELS,
  MAX_PLAYERS,
} from '@slopstory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountChannelList, type ChannelList } from '../src/channels';
import { firstJoinFailure } from '../src/scenes/GameScene';

// The first-join seam lives on the scene, and the scene's module pulls Phaser in with it: the engine is
// the one thing jsdom cannot hand a canvas, and the helper under test here touches none of it.
vi.mock('phaser', () => ({ default: { Scene: class {} } }));

// jsdom only, with `fetch` stubbed, exactly like gate.test.ts reads the gate: no Phaser, no SDK.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tokensCss = readFileSync(path.join(repoRoot, 'design/system/tokens.css'), 'utf8');
const ORIGIN = 'http://localhost:2567';
const MAP = MAIN_WORLD.name;
const SERVER_SAYS_FULL = MAP_IS_FULL; // the server's own refusal, packages/server/src/MapRoom.ts
// design/world/channels.html's footer, written out here rather than read from the mock: the module's own
// hint is what is under test. textContent flattens the `<kbd>` chips, so the two arrows arrive adjacent.
const HINT_CHOOSE = '↑↓ Choose · Enter Join · Esc Close';
const HINT_BACK = 'Esc Back';
// the mock's skeleton row is three skeleton pieces: the label, the bar, the number
const SKELETONS_PER_ROW = 3;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const text = (el: Element | null | undefined): string => el?.textContent ?? '';

async function until(what: string, probe: () => boolean, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(10);
  }
}

const rowsOf = (players: number[]): Array<{ channel: number; players: number }> =>
  players.map((count, index) => ({ channel: index + 1, players: count }));

/** The mock's own spread, grown to all six: an Open, a Busy and a Full row, with a player standing in 2. */
const BUSY_COUNT = MAX_PLAYERS / 4; // the design's Busy threshold, 25%
const SOMEONE = 1;
const ALMOST_FULL = MAX_PLAYERS - 1;
const MOCK = rowsOf([0, 13, BUSY_COUNT, MAX_PLAYERS, SOMEONE, 0]);
const FULL_AT = MOCK.findIndex((r) => r.players >= MAX_PLAYERS);
const BUSY_AT = MOCK.findIndex((r) => r.players === BUSY_COUNT);
const HERE_AT = 1; // `current: 2` in the fixtures
const PICK_AT = FULL_AT; // in the refusal fixture this row sits below the cap, so its Join is live

const realFetch = globalThis.fetch;

interface Mounted {
  dom: JSDOM;
  doc: Document;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  list: ChannelList;
  /** every GET /channels this dialog made, in order */
  calls: string[];
  joins: number[];
}

const mounted: Mounted[] = [];

function mount(
  opts: {
    /** the answer to GET /channels, by request number; throw or answer !ok to drop the connection */
    answer: (request: number) => unknown;
    current?: number;
    /** resolves to the server's own message on refusal */
    join?: (channel: number) => Promise<string | undefined>;
  } = { answer: () => MOCK },
): Mounted {
  const dom = new JSDOM(
    `<!doctype html><html><head><style>${tokensCss}</style></head>` +
      `<body><div id="app"><canvas id="world" width="1280" height="704"></canvas></div></body></html>`,
    { url: ORIGIN },
  );
  const doc = dom.window.document;
  const root = doc.getElementById('app')!;
  const canvas = doc.getElementById('world') as HTMLCanvasElement;
  canvas.tabIndex = -1;
  canvas.focus(); // the scene focuses the canvas before opening, so focus has somewhere to come back to
  const calls: string[] = [];
  const joins: number[] = [];
  let request = 0;
  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    const body = opts.answer(request++);
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const list = mountChannelList(root, {
    mapName: MAP,
    current: () => opts.current,
    onJoin: async (channel) => {
      joins.push(channel);
      return opts.join ? opts.join(channel) : undefined;
    },
    onClose,
  });
  const m: Mounted = { dom, doc, root, canvas, list, calls, joins };
  mounted.push(m);
  return m;
}

let closes = 0;
const onClose = (): void => {
  closes += 1;
};

beforeEach(() => {
  closes = 0;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const m of mounted) m.list.destroy();
  mounted.length = 0;
});

const dialog = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('.dialog')!;
const scrim = (m: Mounted): HTMLElement | null => m.root.querySelector('.scrim');
const listbox = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('.channels')!;
const primary = (m: Mounted): HTMLButtonElement =>
  m.root.querySelector<HTMLButtonElement>('.dialog__foot button')!;
const channelRows = (m: Mounted): HTMLElement[] => [
  ...m.root.querySelectorAll<HTMLElement>('.dialog .channel'),
];
const computed = (m: Mounted, el: Element): CSSStyleDeclaration =>
  m.dom.window.getComputedStyle(el);

function key(m: Mounted, keyName: string): KeyboardEvent {
  const event = new m.dom.window.KeyboardEvent('keydown', {
    key: keyName,
    bubbles: true,
    cancelable: true,
  });
  m.doc.dispatchEvent(event);
  return event;
}

/** The first poll has answered: the rows are numbers, not skeletons. */
async function live(m: Mounted, polls = 1): Promise<void> {
  await until('the poll to answer', () => m.list.snapshot().polls >= polls);
  await until('the rows to fill in', () => m.list.snapshot().rows.every((r) => r.pop !== null));
}

const selectedOf = (m: Mounted): HTMLElement | undefined =>
  channelRows(m).find((li) => li.getAttribute('aria-selected') === 'true');

describe("the channel list opens on the mock's loading state", () => {
  it('draws the dialog over the world without tearing anything down', async () => {
    const m = mount({ answer: () => new Promise<never>(() => {}) as never });
    const s = m.list.snapshot();

    expect(s.open).toBe(true);
    expect(scrim(m), 'no scrim over the world').not.toBeNull();
    expect(dialog(m).getAttribute('role')).toBe('dialog');
    expect(dialog(m).getAttribute('aria-modal')).toBe('true');
    expect(dialog(m).getAttribute('aria-busy')).toBe('true');
    expect(dialog(m).getAttribute('aria-labelledby')).toBe(
      dialog(m).querySelector('.dialog__title')?.id,
    );
    expect(text(dialog(m).querySelector('.dialog__title'))).toBe(`Channels · ${MAP}`);
    expect(s.sub).toBe('Loading populations…');
    expect(s.hint).toBe(HINT_BACK); // nothing to choose yet, so the foot only offers the way out
    expect(s.rows).toHaveLength(MAX_CHANNELS);
    expect(s.skeletons).toBe(MAX_CHANNELS * SKELETONS_PER_ROW);
    expect(s.rows.every((r) => r.pop === null && r.fillClass === '')).toBe(true);
    expect(s.button).toEqual({ label: 'Join channel', disabled: true });
    expect(primary(m).hasAttribute('aria-disabled')).toBe(true);
    // the mock's own foot: a disabled Join while loading is not anybody's primary action
    expect(primary(m).className).toBe('button');
    expect(listbox(m).getAttribute('role')).toBe('listbox');
    expect(listbox(m).getAttribute('aria-label')).toBe('Channels');
    expect(listbox(m).getAttribute('tabindex')).toBe('0');
    // opening the dialog is additive: the page it lands on is untouched, and it never steals focus
    expect(m.root.querySelector('#world'), 'the world node was taken out').not.toBeNull();
    expect(m.doc.activeElement).toBe(m.canvas);
  });
});

describe('the first poll', () => {
  it("fills every row with the mock's copy, thresholds and clamped widths", async () => {
    const m = mount({ answer: () => MOCK, current: 2 });
    await live(m);

    const s = m.list.snapshot();
    expect(m.calls.every((url) => url === '/channels')).toBe(true);
    expect(s.sub).toBe(`The same map, different players · ${MAX_PLAYERS} per channel`);
    expect(s.hint).toBe(HINT_CHOOSE); // the mock's foot: the keys the list actually answers
    expect(s.skeletons).toBe(0);
    expect(s.rows.map((r) => r.no)).toEqual(
      Array.from({ length: MAX_CHANNELS }, (_, i) => `Ch ${i + 1}`),
    );
    expect(s.rows.map((r) => r.pop)).toEqual(MOCK.map((r) => `${r.players}/${MAX_PLAYERS}`));

    const open = s.rows[4]!;
    const busy = s.rows[BUSY_AT]!;
    const full = s.rows[FULL_AT]!;
    expect(open.pill).toBe('Open');
    expect(open.fillClass).toBe('meter__fill--open');
    expect(busy.pill).toBe('Busy');
    expect(busy.fillClass).toBe('meter__fill--busy');
    expect(full.pill).toBe('Full');
    expect(full.fillClass).toBe('meter__fill--full');

    const widths = channelRows(m).map(
      (li) => li.querySelector<HTMLElement>('.meter__fill')?.style.width ?? '',
    );
    expect(widths).toEqual(
      MOCK.map((r) => `${Math.round((Math.min(r.players, MAX_PLAYERS) / MAX_PLAYERS) * 100)}%`),
    );
    // the pill word and the bar are two signals for the same fact (WCAG 1.4.1)
    expect(text(channelRows(m)[FULL_AT]!.querySelector('.pill'))).toBe('Full');
    expect(channelRows(m)[FULL_AT]!.querySelector('.pill')?.className).toContain('pill--bad');
    expect(text(channelRows(m)[BUSY_AT]!.querySelector('.pill .pill__dot'))).toBe('');

    // "you are here" replaces the pill on the row the tab stands in, and only on that one
    expect(s.rows[HERE_AT]!.here).toBe('You are here');
    expect(s.rows[HERE_AT]!.pill).toBeNull();
    expect(channelRows(m)[HERE_AT]!.className).toContain('channel--here');
    expect(s.rows.filter((r) => r.here !== null)).toHaveLength(1);
    expect(s.button).toEqual({ label: 'Join channel 1', disabled: false });
    expect(primary(m).className).toBe('button button--primary');
  });
});

describe('arrow keys and focus', () => {
  it('moves one selection, re-labels the button, and is never colour alone', async () => {
    const m = mount({ answer: () => MOCK, current: 2 });
    await live(m);

    expect(selectedOf(m)).toBe(channelRows(m)[0]);
    expect(key(m, 'ArrowDown').defaultPrevented).toBe(true);
    expect(m.list.snapshot().rows.filter((r) => r.selected)).toHaveLength(1);
    expect(selectedOf(m)).toBe(channelRows(m)[HERE_AT]);
    expect(m.list.snapshot().button).toEqual({
      label: `Join channel ${HERE_AT + 1}`,
      disabled: false,
    });

    key(m, 'ArrowDown');
    const picked = channelRows(m)[BUSY_AT]!;
    const plain = channelRows(m)[0]!;
    expect(selectedOf(m)).toBe(picked);
    expect(m.list.snapshot().button.label).toBe(`Join channel ${BUSY_AT + 1}`);
    // the selected row is a raised fill AND an ink edge, so it reads without colour
    expect(computed(m, picked).backgroundColor).not.toBe(computed(m, plain).backgroundColor);
    expect(computed(m, picked).borderTopColor).not.toBe(computed(m, plain).borderTopColor);
    expect(computed(m, plain).borderTopColor).toBe('rgba(0, 0, 0, 0)');

    // clamped, never wrapped
    for (let i = 0; i < MAX_CHANNELS + 2; i++) key(m, 'ArrowUp');
    expect(selectedOf(m)).toBe(channelRows(m)[0]);
    expect(m.list.snapshot().button.label).toBe('Join channel 1');
    for (let i = 0; i < MAX_CHANNELS + 2; i++) key(m, 'ArrowDown');
    expect(selectedOf(m)).toBe(channelRows(m)[MAX_CHANNELS - 1]);
    key(m, 'ArrowUp');
    expect(selectedOf(m)).toBe(channelRows(m)[MAX_CHANNELS - 2]);

    // two stops, listbox then primary button, and Tab never leaves them
    const s = m.list.snapshot();
    expect(s.focusStops).toHaveLength(2);
    expect(s.focusStops[0]).toContain('Ch 1');
    expect(s.focusStops[1]).toBe(s.button.label);
    listbox(m).focus();
    expect(key(m, 'Tab').defaultPrevented).toBe(true);
    expect(m.doc.activeElement).toBe(primary(m));
    key(m, 'Tab');
    expect(m.doc.activeElement).toBe(listbox(m));
  });
});

describe('Escape', () => {
  it('removes every node it added, hands focus back and stops the poll', async () => {
    const m = mount({ answer: () => MOCK, current: 1 });
    await live(m);

    // open: the poll is on a TTL leash, never a free-running loop
    const before = m.calls.length;
    await wait(3 * CHANNEL_LIST_TTL_MS);
    const whileOpen = m.calls.length - before;
    expect(whileOpen).toBeGreaterThanOrEqual(2);
    expect(whileOpen).toBeLessThanOrEqual(4);

    key(m, 'Escape');
    const s = m.list.snapshot();
    expect(s.open).toBe(false);
    expect(scrim(m)).toBeNull();
    expect(m.root.querySelector('.dialog')).toBeNull();
    expect(m.root.querySelectorAll('.channel')).toHaveLength(0);
    expect(m.doc.querySelector('#slop-channels-style'), 'the sheet leaked').not.toBeNull();
    expect(m.root.children).toHaveLength(1); // only the canvas is left under the root
    expect(m.doc.activeElement, 'focus did not return to the canvas').toBe(m.canvas);
    expect(closes).toBe(1);

    // a leaked interval is a defect: nothing arrives once the dialog is gone
    const closed = m.calls.length;
    await wait(3 * CHANNEL_LIST_TTL_MS);
    expect(m.calls.length, 'the poll kept running after Escape').toBe(closed);
    await wait(3 * CHANNEL_LIST_TTL_MS);
    expect(m.calls.length, 'the poll kept running after Escape').toBe(closed);

    // destroy is idempotent, and so is the close it stands for
    m.list.destroy();
    m.list.destroy();
    expect(closes).toBe(1);
  }, 30_000);
});

describe('a failed poll', () => {
  it('puts the dialog in the designed error state and Reconnect brings it back', async () => {
    let broken = false;
    const m = mount({ answer: () => (broken ? new Error('connection gone') : MOCK), current: 2 });
    await live(m);

    broken = true;
    await until('the alert to appear', () => m.list.snapshot().alert !== null);
    const s = m.list.snapshot();
    expect(s.alert).toBe('Disconnected — the channel list is not live.');
    expect(s.sub).toBe('Last known populations · not live');
    expect(s.hint).toBe(HINT_BACK); // a stale list has nothing to choose either
    expect(s.rows.map((r) => r.pop)).toEqual(MOCK.map((r) => `${r.players}/${MAX_PLAYERS}`));
    expect(s.rows.every((r) => r.fillClass === 'meter__fill--stale')).toBe(true);
    // every row that had a pill now says it does not know; the standing row still says where it is
    expect(s.rows.filter((_, i) => i !== HERE_AT).every((r) => r.pill === 'Unknown')).toBe(true);
    expect(s.rows[HERE_AT]!.pill).toBeNull();
    expect(s.rows.every((r) => r.disabled)).toBe(true);
    // a stale list speaks in the past tense
    expect(s.rows[HERE_AT]!.here).toBe('You were here');
    expect(s.button).toEqual({ label: 'Reconnect', disabled: false });

    broken = false;
    const polls = s.polls;
    primary(m).click();
    await until('Reconnect to re-poll', () => m.list.snapshot().polls > polls);
    await until('the list to go live again', () => m.list.snapshot().alert === null);
    const back = m.list.snapshot();
    expect(back.sub).toBe(`The same map, different players · ${MAX_PLAYERS} per channel`);
    expect(back.rows[FULL_AT]!.pill).toBe('Full');
    expect(back.rows[FULL_AT]!.fillClass).toBe('meter__fill--full');
    expect(back.rows.every((r) => !r.disabled)).toBe(true);
    expect(back.rows[HERE_AT]!.here).toBe('You are here');
  });

  it('a first poll that never answers keeps the skeletons and still offers Reconnect', async () => {
    const m = mount({ answer: () => new Error('connection gone') });
    await until('the alert to appear', () => m.list.snapshot().alert !== null);
    const s = m.list.snapshot();
    expect(s.alert).toBe('Disconnected — the channel list is not live.');
    expect(s.hint).toBe(HINT_BACK);
    expect(s.rows).toHaveLength(MAX_CHANNELS);
    expect(s.skeletons).toBe(MAX_CHANNELS * SKELETONS_PER_ROW);
    expect(s.button).toEqual({ label: 'Reconnect', disabled: false });
  });
});

describe('a refused join', () => {
  it("keeps the dialog open on the rejected row with the server's own words", async () => {
    const m = mount({
      answer: () => rowsOf(MOCK.map((r, i) => (i === PICK_AT ? ALMOST_FULL : r.players))),
      current: HERE_AT + 1,
      join: async () => SERVER_SAYS_FULL,
    });
    await live(m);

    for (let i = 0; i < PICK_AT; i++) key(m, 'ArrowDown');
    expect(m.list.snapshot().button).toEqual({
      label: `Join channel ${PICK_AT + 1}`,
      disabled: false,
    });
    key(m, 'Enter');
    await until('the refusal to reach the screen', () => m.list.snapshot().alert !== null);

    const s = m.list.snapshot();
    expect(s.open).toBe(true);
    expect(m.joins).toEqual([PICK_AT + 1]);
    expect(s.alert).toBe(`${SERVER_SAYS_FULL} — channel ${PICK_AT + 1} has no room. Pick another.`);
    expect(s.button).toEqual({ label: `Join channel ${PICK_AT + 1}`, disabled: true });
    expect(primary(m).getAttribute('aria-disabled')).toBe('true');
    expect(s.rows[PICK_AT]!.selected).toBe(true);
    expect(channelRows(m)[PICK_AT]!.getAttribute('aria-describedby')).toBe(
      m.root.querySelector('.full-msg')?.id,
    );
    // being standing somewhere and having just been refused are different facts, on different rows
    expect(s.rows[HERE_AT]!.here).toBe('You are here');
    expect(s.rows[PICK_AT]!.here).toBeNull();
    expect(s.sub).toBe(`The same map, different players · ${MAX_PLAYERS} per channel`);

    // choosing again clears the refusal and the button comes back
    key(m, 'ArrowDown');
    expect(m.list.snapshot().alert).toBeNull();
    expect(m.list.snapshot().button).toEqual({
      label: `Join channel ${PICK_AT + 2}`,
      disabled: false,
    });
  });

  it('a successful join closes the dialog and calls onClose once', async () => {
    const m = mount({ answer: () => MOCK, current: 1, join: async () => undefined });
    await live(m);
    key(m, 'ArrowDown');
    key(m, 'Enter');
    await until('the dialog to close', () => !m.list.snapshot().open);
    expect(m.joins).toEqual([HERE_AT + 1]);
    expect(closes).toBe(1);
    expect(m.root.querySelector('.dialog')).toBeNull();
  });
});

describe('a Full channel', () => {
  it('says Full and its Join is dead, but the number is still printed', async () => {
    const m = mount({ answer: () => MOCK });
    await live(m);
    const full = m.list.snapshot().rows[FULL_AT]!;
    expect(full.pop).toBe(`${MAX_PLAYERS}/${MAX_PLAYERS}`);
    expect(full.pill).toBe('Full');

    for (let i = 0; i < FULL_AT; i++) key(m, 'ArrowDown');
    expect(m.list.snapshot().button).toEqual({
      label: `Join channel ${FULL_AT + 1}`,
      disabled: true,
    });
    key(m, 'Enter');
    await wait(50);
    expect(m.joins, 'a Full channel was joined').toEqual([]);
    expect(m.list.snapshot().open).toBe(true);
  });
});

describe("the first join's refusal", () => {
  it("answers the room's own cap with the list, over the world that never started", () => {
    expect(firstJoinFailure(new Error(MAP_IS_FULL))).toBe('channels');
  });

  it('answers anything else with the dead-connection scrim', () => {
    expect(firstJoinFailure(new Error('no more rooms'))).toBe('disconnected');
    expect(firstJoinFailure(MAP_IS_FULL)).toBe('disconnected'); // the server's words in a non-Error are no answer
  });
});
