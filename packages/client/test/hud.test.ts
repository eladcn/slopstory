import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  ANNOUNCE_LIFETIME_MS,
  HP_BASE,
  HP_PER_LEVEL,
  KIND_CHARACTER,
  KIND_GUEST,
  LOOKS,
  MAIN_WORLD,
  MAX_PLAYERS,
  PLAYER_NAMES,
  VIEWPORT_H,
  baseMaxHp,
  expToNext,
  type WorldTheme,
} from '@slopstory/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from '../../server/test/helpers/server';
import { createHud, type Hud, syncSound, wireRoom, wireSound } from '../src/hud';
import { createAudio, loopPoints } from '../src/audio';
import { FakeManager } from './sound-fakes';
import { createPrediction, type Prediction } from '../src/prediction';
import type { Room } from '@colyseus/sdk';

// Node's global WebSocket has no terminate()/pong hook, so the clients here ride `ws` (see reap.test.ts).
delete (globalThis as { WebSocket?: unknown }).WebSocket;
const { Client } = await import('@colyseus/sdk');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tokensCss = readFileSync(path.join(repoRoot, 'design/system/tokens.css'), 'utf8');
const ORIGIN = 'http://localhost:2567'; // the address the design's callout quotes
const JO = PLAYER_NAMES[1]!;
// a guest row is the dealt name, the WORD Guest, and ` · You` last on the seat's own row
const GUEST_YOU = `${PLAYER_NAMES[0]} · Guest · You`;
const GUEST_PEER = `${JO} · Guest`;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const text = (el: Element | null | undefined): string => el?.textContent ?? '';

async function until(what: string, probe: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(10);
  }
}

interface Mounted {
  dom: JSDOM;
  doc: Document;
  root: HTMLElement;
  hud: Hud;
}

function mount(mapName: string = MAIN_WORLD.name): Mounted {
  const dom = new JSDOM('<div id="app"></div>', { url: ORIGIN });
  const doc = dom.window.document;
  const root = doc.getElementById('app')!;
  return { dom, doc, root, hud: createHud(root, { mapName, url: dom.window.location.origin }) };
}

function key(m: Mounted, code: string): KeyboardEvent {
  const event = new m.dom.window.KeyboardEvent('keydown', {
    code,
    bubbles: true,
    cancelable: true,
  });
  m.doc.dispatchEvent(event);
  return event;
}

const pill = (root: HTMLElement): string => text(root.querySelector('.pill'));
const pillClass = (root: HTMLElement): string => root.querySelector('.pill')?.className ?? '';
const rosterLabel = (root: HTMLElement): string =>
  text(root.querySelector('.hud-right .label:not(.skeleton)'));
const rosterRows = (root: HTMLElement): Element[] => [
  ...root.querySelectorAll('.roster .roster__row'),
];

// the bottom-right status strip: step 1's You chip, grown
const strip = (root: HTMLElement): HTMLElement => root.querySelector<HTMLElement>('.hud-me')!;
const stripSkeletons = (root: HTMLElement): Element[] => [
  ...strip(root).querySelectorAll('.skeleton'),
];
const stripLevel = (root: HTMLElement): string => text(strip(root).querySelector('.status__level'));
const rowAt = (root: HTMLElement, which: 'hp' | 'exp'): HTMLElement =>
  strip(root).querySelector<HTMLElement>(`.status__row--${which}`)!;
const rowLabel = (root: HTMLElement, which: 'hp' | 'exp'): string =>
  text(rowAt(root, which).querySelector('.status__label'));
const rowText = (root: HTMLElement, which: 'hp' | 'exp'): string =>
  `${rowLabel(root, which)} ${text(rowAt(root, which).querySelector('.meter__value'))}`;
const fillAt = (root: HTMLElement, which: 'hp' | 'exp'): HTMLElement =>
  rowAt(root, which).querySelector<HTMLElement>('.meter__fill')!;
const valueAt = (root: HTMLElement, which: 'hp' | 'exp'): HTMLElement =>
  rowAt(root, which).querySelector<HTMLElement>('.meter__value')!;

// the hit feedback: the bar over a mob's body, the top-centre chip, and the floats rising off it
const mobBarsIn = (root: HTMLElement): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>('.mob__bar'),
];
const floatsIn = (root: HTMLElement): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>('.float'),
];
const chipIn = (root: HTMLElement): HTMLElement | null =>
  root.querySelector<HTMLElement>('.hud-target');
const bannerIn = (root: HTMLElement): HTMLElement | null =>
  root.querySelector<HTMLElement>('.hud-announce');
const fillOf = (el: Element | null): HTMLElement | null =>
  el?.querySelector<HTMLElement>('.meter__fill') ?? null;
const MOB = { id: 'slime-0', name: 'Bramblet', hp: 18, maxHp: 30 };
// past FLOAT_LIFETIME_MS in src/hud.ts, which is itself past the sheet's 900 ms rise
const FLOAT_GONE_MS = 2000;

interface NetPlayer {
  x: number;
  y: number;
  name: string;
}

const raw = (room: Room, id: string): NetPlayer | undefined =>
  room.state?.players?.get(id) as NetPlayer | undefined;

function socketOf(room: Room): { terminate(): void } {
  const ws = (room.connection.transport as { ws?: { terminate(): void } }).ws;
  if (!ws) throw new Error('room has no ws socket to terminate');
  return ws;
}

async function hold(prediction: Prediction, ms: number, moveX: -1 | 0 | 1): Promise<void> {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    prediction.step(prediction.predict.tick(performance.now()), moveX, false);
    await wait(16);
  }
}

async function attach(prediction: Prediction): Promise<void> {
  prediction.attach();
  for (let i = 0; i < 200 && !prediction.attachLocal(); i++) await wait(16);
  expect(prediction.attachLocal()).toBe(true);
}

let server: TestServer;
const joined: Room[] = [];

async function join(): Promise<Room> {
  const room = await new Client(BASE_URL(server.port)).joinOrCreate('map');
  joined.push(room);
  return room;
}

/** The join a signed-in browser makes: `options.headers` ride the matchmake request and the upgrade. */
async function joinWithCookie(cookie: string): Promise<Room> {
  const room = await new Client(BASE_URL(server.port), { headers: { cookie } }).joinOrCreate('map');
  joined.push(room);
  return room;
}

const PASSWORD = 'longenough';

/** One account, registered on the first run and logged in on every run after it. */
async function sessionToken(handle: string): Promise<string> {
  const body = JSON.stringify({ handle, password: PASSWORD });
  const post = (route: string): Promise<Response> =>
    fetch(`${BASE_URL(server.port)}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  let res = await post('/auth/register');
  if (res.status === 409) res = await post('/auth/login');
  if (!res.ok) throw new Error(`no session for ${handle}: ${res.status}`);
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`register handed back no session cookie for ${handle}`);
  return token;
}

// The room never disposes, so every test hands its seats back: names are dealt in join order.
async function leave(...rooms: Room[]): Promise<void> {
  await Promise.allSettled(rooms.map((room) => room.leave(true)));
}

/** The SDK only retries a room that has been up past `reconnection.minUptime` (5 s). */
const UPTIME_MS = 5300;

beforeAll(async () => {
  server = await startTestServer();
}, 60_000);

afterAll(async () => {
  await leave(...joined);
  await server?.stop();
});

describe('game HUD', () => {
  it('opens on the loading mock: Joining pill, skeleton roster, plaque and hint in place', () => {
    const { root, hud } = mount();

    expect(pill(root)).toBe('Joining');
    expect(pillClass(root)).toBe('pill pill--warn');

    const panel = root.querySelector('.hud-right .panel')!;
    expect(panel.getAttribute('role')).toBe('status');
    expect(panel.getAttribute('aria-live')).toBe('polite');
    expect(panel.getAttribute('aria-label')).toBe('Players in this map');
    expect(panel.getAttribute('aria-busy')).toBe('true');
    expect(text(panel.querySelector('.visually-hidden'))).toBe('Loading player list');
    expect(panel.querySelectorAll('.skeleton[aria-hidden="true"]').length).toBe(2);

    expect(text(root.querySelector('.hud-map .hud-map__name'))).toBe(MAIN_WORLD.name);
    expect(text(root.querySelector('.hud-map__sub'))).toBe('Map 1 of 1');
    expect(text(root.querySelector('.hud-controls .label'))).toBe('Controls');
    expect(text(root.querySelector('.hud-me .label'))).toBe('You');
    expect(root.querySelector('.hud-callout[role="status"]')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('[role="alertdialog"]')?.hasAttribute('hidden')).toBe(true);

    hud.destroy();
  });

  it('holds the status strip as a skeleton until the server speaks, in the chip it already had', () => {
    const { root, hud } = mount();
    const panel = strip(root);

    // one bottom-right panel: the You chip grown, not a second one beside it
    expect(root.querySelectorAll('.hud-me').length).toBe(1);
    expect(panel.className).toContain('panel');
    expect(text(panel.querySelector('.label'))).toBe('You');
    expect(panel.getAttribute('aria-busy')).toBe('true');

    // nothing is invented before the first snapshot: level and both meters are skeletons
    expect(stripSkeletons(root).length).toBe(3);
    expect(panel.querySelectorAll('.meter')).toHaveLength(2);
    expect(panel.querySelectorAll('.meter__value')).toHaveLength(0);
    expect(text(panel.querySelector('.visually-hidden'))).toBe(
      'Loading your health and experience',
    );
    expect([...panel.querySelectorAll('.status__label')].map(text)).toEqual(['HP', 'EXP']);

    hud.destroy();
  });

  it("prints the server's level, HP and EXP in the strip on a first join, with the design copy", async () => {
    const joining = new Client(BASE_URL(server.port)).joinOrCreate('map');
    const { root, hud } = mount();
    const a = await joining;
    joined.push(a);

    // the room exists and the world is drawn, yet the strip still holds nothing but skeletons
    expect(strip(root).getAttribute('aria-busy')).toBe('true');
    expect(stripSkeletons(root).length).toBe(3);

    const unwire = wireRoom(hud, a);
    try {
      await until(
        'the strip to print both meters',
        () => strip(root).querySelectorAll('.meter__value').length === 2,
      );

      const self = a.state!.players.get(a.sessionId) as unknown as {
        level: number;
        exp: number;
        hp: number;
        maxHp: number;
      };
      expect([self.level, self.exp, self.hp, self.maxHp]).toEqual([1, 0, baseMaxHp(), baseMaxHp()]);

      expect(stripLevel(root)).toBe(`Lv ${self.level}`);
      expect(rowText(root, 'hp')).toBe(`HP ${self.hp} / ${self.maxHp}`);
      expect(rowText(root, 'exp')).toBe(`EXP ${self.exp} / ${expToNext(self.level)}`);
      expect(strip(root).textContent).not.toContain('!');

      expect(strip(root).getAttribute('aria-busy')).toBeNull();
      expect(stripSkeletons(root).length).toBe(0);
      expect(strip(root).querySelectorAll('.visually-hidden')).toHaveLength(0);

      // the number and the fill behind it are both token pairs from the design system, not client colours
      expect(valueAt(root, 'exp').className).toBe('meter__value');
      expect(fillAt(root, 'exp').className).toBe('meter__fill meter__fill--xp');
      expect(fillAt(root, 'hp').className).toBe('meter__fill meter__fill--hp');
      expect(tokensCss).toMatch(/\.meter__value\s*\{[^}]*color:\s*var\(--text-primary\)/);
      expect(tokensCss).toMatch(/\.meter__fill--xp\s*\{\s*background:\s*var\(--meter-xp\)/);
      expect(tokensCss).toMatch(/--meter-xp:\s*#[0-9a-fA-F]+;/);

      console.log(
        `[strip] fresh join reads Lv ${self.level}, ${rowText(root, 'hp')}, ${rowText(root, 'exp')}`,
      );

      // the scene calls this every frame; an unchanged snapshot touches no node (no optimistic fill)
      const value = valueAt(root, 'exp');
      const fill = fillAt(root, 'exp');
      hud.updateSelf({ level: self.level, exp: self.exp, hp: self.hp, maxHp: self.maxHp });
      hud.updateSelf({ level: self.level, exp: self.exp, hp: self.hp, maxHp: self.maxHp });
      expect(valueAt(root, 'exp')).toBe(value);
      expect(fillAt(root, 'exp')).toBe(fill);
    } finally {
      unwire();
      hud.destroy();
      await leave(a);
    }
  }, 30_000);

  it('says HP · LOW in words and clamps a ratio it was not given', () => {
    const { root, hud } = mount();

    // nothing damages a player yet, so this drives the public interface with the values the
    // server will one day send for a wounded one
    hud.updateSelf({ level: 1, exp: 0, hp: 8, maxHp: 60 });
    expect(rowLabel(root, 'hp')).toBe('HP · LOW');
    expect(rowAt(root, 'hp').querySelector('.status__label')!.className).toBe(
      'status__label status__label--low',
    );
    expect(fillAt(root, 'hp').className).toBe('meter__fill meter__fill--hp-low');
    expect(rowText(root, 'hp')).toBe('HP · LOW 8 / 60');
    expect(strip(root).getAttribute('role')).toBe('status');
    expect(strip(root).getAttribute('aria-live')).toBe('polite');

    hud.updateSelf({ level: 1, exp: 1000, hp: -5, maxHp: 60 });
    expect(fillAt(root, 'hp').style.width).toBe('0%');
    expect(fillAt(root, 'exp').style.width).toBe('100%');

    hud.destroy();
  });

  it('reads Connected with both players named within a second of joining', async () => {
    const a = await join();
    const { root, hud } = mount();
    const unwire = wireRoom(hud, a);

    // a join that has already landed still has to move the pill: no state message is coming
    const wired = Date.now();
    await until('the pill to say Connected', () => pill(root) === 'Connected', 1000);
    expect(Date.now() - wired).toBeLessThan(1000);
    expect(rosterLabel(root)).toBe(`Players 1/${MAX_PLAYERS}`);
    expect(root.querySelectorAll('.skeleton').length).toBe(0);
    expect(root.querySelector('.hud-right .panel')?.getAttribute('aria-busy')).toBeNull();

    const peerJoinedAt = Date.now();
    const b = await join();
    await until(
      'the second player in the roster',
      () => rosterLabel(root) === `Players 2/${MAX_PLAYERS}`,
      1000,
    );
    expect(Date.now() - peerJoinedAt).toBeLessThan(1000);

    // a guest seat is marked in words: the dealt name, the WORD Guest, and ` · You` last on own row
    expect(rosterRows(root).map(text)).toEqual([GUEST_YOU, GUEST_PEER]);
    expect(rosterRows(root)[0]?.querySelector('.roster__swatch')).toBeTruthy();
    expect(rosterRows(root)[0]?.className).toBe('roster__row roster__row--you');
    expect(text(root.querySelector('.hud-me .roster__row'))).toBe(PLAYER_NAMES[0]);

    // the canvas tag is the only label over a body now: the DOM carries no plate, boxed or bare
    expect(root.querySelectorAll('.nameplate').length).toBe(0);
    expect(root.querySelectorAll('.nametag').length).toBe(0);

    // a screen reader hears the roster once: an unchanged roster touches no node in the live region
    const row = rosterRows(root)[0];
    const label = root.querySelector('.hud-right .label:not(.skeleton)');
    const same = [
      {
        id: a.sessionId,
        name: PLAYER_NAMES[0]!,
        local: true,
        kind: KIND_GUEST,
        look: LOOKS[0],
      },
      { id: b.sessionId, name: JO, local: false, kind: KIND_GUEST, look: LOOKS[0] },
    ];
    hud.setRoster(same);
    hud.setRoster(same);
    expect(rosterRows(root)[0]).toBe(row);
    expect(root.querySelector('.hud-right .label:not(.skeleton)')).toBe(label);

    unwire();
    hud.destroy();
    await leave(a, b);
  }, 30_000);

  it('drops a hard-killed player from the roster within a second', async () => {
    const a = await join();
    const b = await join();
    const { root, hud } = mount();
    const unwire = wireRoom(hud, a);
    await until('the connected roster', () => rosterLabel(root) === `Players 2/${MAX_PLAYERS}`);

    const started = Date.now();
    await b.leave(false); // no consent: the server drops the socket, the survivor just loses a row
    await until('the roster to shrink', () => rosterRows(root).length === 1, 1000);

    expect(rosterLabel(root)).toBe(`Players 1/${MAX_PLAYERS}`);
    expect(rosterRows(root).map(text)).toEqual([GUEST_YOU]);
    expect(Date.now() - started).toBeLessThan(1000);

    unwire();
    hud.destroy();
    await leave(a);
  }, 30_000);

  it('shows the only-one-here callout with the URL, and hides it on a join or Escape', async () => {
    const a = await join();
    const { root, hud, doc, dom } = mount();
    const unwire = wireRoom(hud, a);
    const callout = root.querySelector<HTMLElement>('.hud-callout[role="status"]')!;

    await until('the single-player roster', () => rosterLabel(root) === `Players 1/${MAX_PLAYERS}`);
    expect(callout.hidden).toBe(false);
    expect(text(callout.querySelector('.hud-map__name'))).toBe('You are the only one here');
    expect(text(callout.querySelector('div:nth-child(2)'))).toBe(
      'Open this address in a second tab to bring a friend into the same map.',
    );
    expect(text(callout.querySelector('.callout__url'))).toBe(ORIGIN);
    expect(callout.getAttribute('role')).toBe('status');

    const b = await join();
    await until('the second player', () => rosterLabel(root) === `Players 2/${MAX_PLAYERS}`);
    expect(callout.hidden).toBe(true);

    await b.leave(false);
    await until(
      'the roster to drop back to one',
      () => rosterLabel(root) === `Players 1/${MAX_PLAYERS}`,
    );
    expect(callout.hidden).toBe(false); // the dismissal resets when the count goes above one again

    key({ dom, doc, root, hud }, 'Escape');
    expect(callout.hidden).toBe(true);

    unwire();
    hud.destroy();
    await leave(a, b);
  }, 30_000);

  it('shows Reconnecting on a drop with the roster kept and the world frozen at last positions', async () => {
    const joinedAt = Date.now();
    const { a, b } = await joinPair();
    const { root, hud } = mount();
    const unwire = wireRoom(hud, a);
    await until('the connected roster', () => rosterLabel(root) === `Players 2/${MAX_PLAYERS}`);

    const pa = createPrediction(a);
    const pb = createPrediction(b);
    await attach(pa);
    await attach(pb);

    const serverXBefore = raw(b, b.sessionId)!.x;

    let pillAtDrop = '';
    let rosterAtDrop = '';
    a.onDrop.once(() => {
      pillAtDrop = pill(root);
      rosterAtDrop = rosterLabel(root);
    });

    await wait(Math.max(0, UPTIME_MS - (Date.now() - joinedAt)));
    socketOf(a).terminate();
    await hold(pb, 1200, 1); // the peer keeps running on the server while this client holds its frame

    expect(pillAtDrop).toBe('Reconnecting');
    expect(rosterAtDrop).toBe(`Players 2/${MAX_PLAYERS}`);
    expect(raw(b, b.sessionId)!.x).toBeGreaterThan(serverXBefore); // the world did move on
    expect(pill(root)).not.toBe('Connected');

    unwire();
    hud.destroy();
    await leave(a, b);
  }, 30_000);

  it('offers a focus-trapped Reconnect dialog when the re-attach fails, and rejoining recovers', async () => {
    const joinedAt = Date.now();
    const { a, b } = await joinPair();
    const { root, hud, doc, dom } = mount();
    let unwire = wireRoom(hud, a);
    let reentered: Room | undefined;

    // the same flow GameScene runs on the button: reconnect by token, fall back to joining again
    hud.setOnReconnect(() => {
      hud.setConnection('joining');
      const client = new Client(BASE_URL(server.port));
      void (async () => {
        let next: Room;
        try {
          next = await client.reconnect(a.reconnectionToken);
        } catch {
          next = await client.joinOrCreate('map');
        }
        joined.push(next);
        reentered = next;
        unwire();
        unwire = wireRoom(hud, next);
      })();
    });

    await until('the connected roster', () => rosterLabel(root) === `Players 2/${MAX_PLAYERS}`);

    let pillAtDrop = '';
    a.onDrop.once(() => {
      pillAtDrop = pill(root); // what the pill reads while the SDK is still trying
    });

    await wait(Math.max(0, UPTIME_MS - (Date.now() - joinedAt)));
    socketOf(a).terminate(); // abnormal close: the SDK drops, burns its retries and leaves with 4003

    const dialog = root.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await until('the lost-connection dialog', () => !dialog.hidden);
    const reconnect = dialog.querySelector<HTMLButtonElement>('button')!;

    expect(pill(root)).toBe('Disconnected');
    expect(pillClass(root)).toBe('pill pill--bad');
    expect(root.querySelector<HTMLElement>('.scrim')?.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>('.hud-right .panel')?.hidden).toBe(true);
    // the roster keeps its last names while the world is held, it only goes quiet
    expect(rosterLabel(root)).toBe(`Players 2/${MAX_PLAYERS}`);
    expect(rosterRows(root).map(text)).toEqual([GUEST_YOU, GUEST_PEER]);
    expect(pillAtDrop).toBe('Reconnecting');
    expect(text(dialog.querySelector('.hud-map__name'))).toBe('Lost connection');
    expect(text(dialog.querySelector('div:not(.hud-map__name)'))).toContain(MAIN_WORLD.name);
    expect(doc.activeElement).toBe(reconnect);
    expect(root.querySelectorAll('button, [tabindex]').length).toBe(1);

    expect(key({ dom, doc, root, hud }, 'Tab').defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(reconnect); // one stop, trapped inside the dialog
    key({ dom, doc, root, hud }, 'Escape');
    expect(dialog.hidden).toBe(false); // nowhere else to go, so Escape does nothing

    // Enter and Space activate it on their own: it is a real button, not a styled span
    expect(reconnect.tagName).toBe('BUTTON');
    expect(reconnect.type).toBe('button');
    expect(reconnect.className).toBe('button button--primary');
    expect(reconnect.textContent).toBe('Reconnect');

    reconnect.click();
    await until('the rejoin', () => pill(root) === 'Connected' && rosterRows(root).length > 0);
    expect(dialog.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('.scrim')?.hidden).toBe(true);
    expect(rosterRows(root).some((row) => text(row).endsWith(' · You'))).toBe(true);

    // The transport's own auto-reconnect can never succeed against this room — the server never calls
    // allowReconnection() — so the SDK's success signal is what stands in for a successful re-attach.
    hud.setConnection('reconnecting');
    expect(pill(root)).toBe('Reconnecting');
    reentered!.onReconnect.invoke();
    expect(pill(root)).toBe('Connected');
    expect(pillClass(root)).toBe('pill pill--ok');

    unwire();
    hud.destroy();
    await leave(a, b, reentered!);
  }, 30_000);

  it('hides the controls hint under H, remembers it next visit, and never eats a movement key', () => {
    const first = mount();
    const hint = first.root.querySelector<HTMLElement>('.hud-controls')!;
    expect(hint.hidden).toBe(false);

    key(first, 'KeyH');
    expect(hint.hidden).toBe(true);

    const secondRoot = first.doc.createElement('div');
    first.doc.body.append(secondRoot);
    const second = createHud(secondRoot, { mapName: MAIN_WORLD.name, url: ORIGIN });
    expect(secondRoot.querySelector<HTMLElement>('.hud-controls')?.hidden).toBe(true);

    for (const code of ['ArrowLeft', 'ArrowRight', 'Space', 'ArrowUp', 'ArrowDown', 'KeyW']) {
      expect(key(first, code).defaultPrevented).toBe(false);
    }

    second.destroy();
    first.hud.destroy();
  });

  it('renders the high-contrast skin the design draws, not one it promises', () => {
    const { root, hud } = mount();
    expect(root.dataset.skin).toBeUndefined();
    hud.setSkin('high-contrast');
    expect(root.getAttribute('data-skin')).toBe('high-contrast');
    expect(tokensCss).toMatch(/\[data-skin="high-contrast"\]\s*\{[^}]*--surface-panel:\s*#000000/);
    hud.destroy();
  });

  it('carries the design copy verbatim, with the map name interpolated', () => {
    const { root, hud } = mount();
    const hint = root.querySelector('.hud-controls')!;

    expect(text(root.querySelector('.hud-map .hud-map__name'))).toBe(MAIN_WORLD.name);
    expect(text(root.querySelector('.hud-map__sub'))).toBe('Map 1 of 1');
    expect(text(hint.querySelector('.label'))).toBe('Controls');
    expect([...hint.querySelectorAll('.kbd')].map(text)).toEqual([
      '←',
      '→',
      'Space',
      '↓',
      'Space',
      '↑',
      'J',
      'M',
      'H',
    ]);
    const hintText = text(hint);
    for (const copy of [
      'Run',
      'Jump',
      'Drop through',
      'Climb ladder',
      'Attack',
      'Mute',
      'Hide this',
    ]) {
      expect(hintText).toContain(copy);
    }
    expect(text(root.querySelector('.hud-me .label'))).toBe('You');
    expect(text(root.querySelector('.hud-callout .hud-map__name'))).toBe(
      'You are the only one here',
    );
    expect(text(root.querySelector('[role="alertdialog"] .hud-map__name'))).toBe('Lost connection');
    expect(text(root.querySelector('[role="alertdialog"] div:not(.hud-map__name)'))).toBe(
      `Your character has been left in ${MAIN_WORLD.name}. Reconnect to carry on where you stopped.`,
    );
    expect(
      root.querySelector('[role="alertdialog"] .hud-map__name')?.getAttribute('style'),
    ).toContain('var(--state-danger)');
    for (const selector of ['.hud-map', '.hud-right .panel', '.hud-controls', '.hud-me']) {
      expect(root.querySelector(selector)?.className).toContain('panel');
    }

    // the dialog body carries the live map name, not a string copied out of the mock
    const other = mount('Otherwood');
    expect(
      text(other.root.querySelector('[role="alertdialog"] div:not(.hud-map__name)')),
    ).toContain('Otherwood');

    hud.destroy();
    other.hud.destroy();
  });

  it('the pill says who is in the seat: `<handle> · Connected` signed in, `Connected` as a guest', async () => {
    const handle = 'pillholder';
    const signedIn = await joinWithCookie(`slop_session=${await sessionToken(handle)}`);
    const own = mount();
    const unwireOwn = wireRoom(own.hud, signedIn);

    // both states, two real joins: nothing here edits state by hand
    const guest = await join();
    const other = mount();
    const unwireOther = wireRoom(other.hud, guest);

    await until(
      'the signed-in pill to carry the handle',
      () => pill(own.root) === `${handle} · Connected`,
    );
    expect(pillClass(own.root)).toBe('pill pill--ok');
    await until('the guest pill to stay as it is dealt', () => pill(other.root) === 'Connected');
    expect(pillClass(other.root)).toBe('pill pill--ok');

    // the handle is the only thing that changed: the guest keeps its dealt name on every surface
    const dealt = raw(guest, guest.sessionId)!.name;
    expect(PLAYER_NAMES).toContain(dealt);
    expect(text(other.root.querySelector('.hud-me .roster__row'))).toBe(dealt);
    expect(rosterRows(other.root).map(text)).toContain(`${dealt} · Guest · You`);

    // and the signed-in tab reads its own name the same way, handle only in the pill
    await until('both seats in the signed-in roster', () => rosterRows(own.root).length === 2);
    expect(rosterRows(own.root).map(text)).toContain(
      `${raw(signedIn, signedIn.sessionId)!.name} · Guest · You`,
    );

    unwireOwn();
    unwireOther();
    own.hud.destroy();
    other.hud.destroy();
    await leave(signedIn, guest);
  }, 30_000);

  // ---------------------------------------------------------------------------
  // #39: a mob the server confirmed damage on shows its hurt in three places at once — the numberless
  // bar over its body, the top-centre chip, and a damage float. All three are DOM, all three are driven
  // by an hp decrease on the wire, and the scene hands their numbers straight to these three methods.
  // ---------------------------------------------------------------------------
  describe('mob hit feedback', () => {
    it('prints the engaged mob in the chip, whose own meter carries no number', () => {
      const { root, hud } = mount();
      hud.setEngagedMob(MOB);

      const chips = root.querySelectorAll('.hud-target');
      expect(chips).toHaveLength(1);
      const chip = chipIn(root)!;
      expect(chip.className).toBe('hud-anchor hud-target panel target');
      expect(chip.getAttribute('role')).toBe('status');
      expect(chip.getAttribute('aria-live')).toBe('polite');
      expect(text(chip.querySelector('.target__name'))).toBe('Bramblet');
      expect(text(chip.querySelector('.target__hp'))).toBe('18 / 30');

      // the chip answers "how hurt" and its own meter answers nothing on its own: no number, no digits
      const meter = chip.querySelector('.meter--sm')!;
      expect(meter).not.toBeNull();
      expect(meter.querySelector('.meter__value')).toBeNull();
      expect(text(meter)).toBe('');
      expect(fillOf(meter)!.style.width).toBe('60%');

      // the scene calls this every frame: a mob whose numbers did not move writes no node
      const number = chip.querySelector('.target__hp');
      hud.setEngagedMob(MOB);
      expect(chipIn(root)).toBe(chip);
      expect(chip.querySelector('.target__hp')).toBe(number);

      hud.destroy();
    });

    it('removes the chip when the mob is gone or forgotten: hidden is not the mechanism, 0 / 30 never prints', () => {
      const { root, hud } = mount();
      hud.setEngagedMob(MOB);
      hud.setEngagedMob(undefined);

      expect(root.querySelector('.hud-target')).toBeNull();
      // nothing is left in the stage to hide, and no zeroed number was ever written
      expect(root.querySelectorAll('.target__hp')).toHaveLength(0);
      expect(text(root)).not.toContain('0 / 30');

      hud.destroy();
    });

    it('draws one numberless bar per mob, updates the same node, and clamps a ratio it was not given', () => {
      const { root, hud } = mount();
      hud.setMobBars([{ ...MOB, hp: 6, worldX: 100, worldY: 200 }], 0);
      expect(mobBarsIn(root)).toHaveLength(1);
      const bar = mobBarsIn(root)[0]!;
      expect(bar.className).toBe('meter meter--sm mob__bar');
      expect(bar.querySelector('.meter__value')).toBeNull();
      expect(text(bar)).toBe(''); // numberless by construction (criterion 1)
      expect(fillOf(bar)!.style.width).toBe('20%');
      // the world→stage conversion the deleted setNameplates used: x off the camera, y off the stage floor
      expect(bar.style.left).toBe('100px');
      expect(bar.style.bottom).toBe(`${VIEWPORT_H - 200}px`);

      const fill = fillOf(bar);
      hud.setMobBars([{ ...MOB, hp: 30, worldX: 100, worldY: 200 }], 40);
      expect(
        mobBarsIn(root),
        'a second call reuses the bar rather than stacking another',
      ).toHaveLength(1);
      expect(fillOf(mobBarsIn(root)[0]!)).toBe(fill); // the same node, not a fresh one
      expect(fillOf(bar)!.style.width).toBe('100%');
      expect(bar.style.left).toBe('60px');

      hud.setMobBars([], 0); // an id no longer live loses its bar
      expect(mobBarsIn(root)).toHaveLength(0);

      hud.setMobBars([{ ...MOB, hp: 40, worldX: 0, worldY: 0 }], 0);
      expect(fillOf(mobBarsIn(root)[0]!)!.style.width).toBe('100%');
      hud.setMobBars([{ ...MOB, hp: -5, worldX: 0, worldY: 0 }], 0);
      expect(fillOf(mobBarsIn(root)[0]!)!.style.width).toBe('0%');

      hud.destroy();
    });

    it('floats one aria-hidden word off the mob and lets go of it when the rise is over', () => {
      const { root, hud } = mount();
      vi.useFakeTimers();
      try {
        hud.spawnFloat('damage', '-12', 100, 200, 0);

        expect(floatsIn(root)).toHaveLength(1);
        const float = floatsIn(root)[0]!;
        expect(float.className).toBe('float float--damage');
        expect(float.getAttribute('aria-hidden')).toBe('true');
        expect(text(float)).toBe('-12');
        expect(float.style.left).toBe('100px');
        expect(float.style.bottom).toBe(`${VIEWPORT_H - 200}px`);

        vi.advanceTimersByTime(FLOAT_GONE_MS); // jsdom never fires animationend: the timer is what frees it
        expect(floatsIn(root)).toHaveLength(0);

        // the kind and the text are parameters, not a damage special case (#40 sends 'exp' through here)
        hud.spawnFloat('exp', '+40 EXP', 100, 200, 0);
        expect(floatsIn(root)).toHaveLength(1);
        expect(floatsIn(root)[0]!.className).toBe('float float--exp');
        expect(text(floatsIn(root)[0]!)).toBe('+40 EXP');
        vi.advanceTimersByTime(FLOAT_GONE_MS);
        expect(floatsIn(root)).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
      hud.destroy();
    });

    it('gives every transient back after ten hit cycles, and takes them all when it is destroyed', () => {
      const { root, hud } = mount();
      vi.useFakeTimers();
      try {
        for (let cycle = 0; cycle < 10; cycle++) {
          hud.setMobBars([{ ...MOB, hp: 30 - cycle * 3, worldX: 100, worldY: 200 }], 0);
          hud.spawnFloat('damage', '-12', 100, 200, 0);
          hud.setEngagedMob({ ...MOB, hp: 30 - cycle * 3 });
          hud.announceLevelUp({
            level: cycle + 2,
            fromMaxHp: HP_BASE,
            toMaxHp: HP_BASE + HP_PER_LEVEL,
          });
          hud.setMobBars([], 0);
          hud.setEngagedMob(undefined);
          vi.advanceTimersByTime(FLOAT_GONE_MS);
        }
      } finally {
        vi.useRealTimers();
      }
      expect(floatsIn(root)).toHaveLength(0);
      expect(mobBarsIn(root)).toHaveLength(0);
      expect(chipIn(root)).toBeNull();
      hud.destroy();

      // and a HUD torn down mid-fight leaves none of its furniture on the page
      const live = mount();
      live.hud.setMobBars([{ ...MOB, worldX: 100, worldY: 200 }], 0);
      live.hud.spawnFloat('damage', '-12', 100, 200, 0);
      live.hud.setEngagedMob(MOB);
      live.hud.announceLevelUp({ level: 2, fromMaxHp: HP_BASE, toMaxHp: HP_BASE + HP_PER_LEVEL });
      expect(mobBarsIn(live.root)).toHaveLength(1);
      live.hud.destroy();
      expect(mobBarsIn(live.root)).toHaveLength(0);
      expect(floatsIn(live.root)).toHaveLength(0);
      expect(chipIn(live.root)).toBeNull();
      expect(bannerIn(live.root)).toBeNull();
    });

    it('leaves the dialog Reconnect button as the only thing Tab can reach', () => {
      const { root, hud } = mount();
      hud.setMobBars([{ ...MOB, worldX: 100, worldY: 200 }], 0);
      hud.setEngagedMob(MOB);
      hud.spawnFloat('damage', '-12', 100, 200, 0);
      hud.spawnFloat('kill', 'Bramblet', 120, 200, 0);
      hud.announceLevelUp({ level: 2, fromMaxHp: HP_BASE, toMaxHp: HP_BASE + HP_PER_LEVEL });

      const stops = [
        ...root.querySelectorAll(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ];
      expect(stops.map(text)).toEqual(['Reconnect']);

      hud.destroy();
    });
  });

  // ---------------------------------------------------------------------------
  // #40: a kill pays EXP and the level-up says what it bought. The banner is the one piece of that which
  // the HUD owns outright: the numbers come off the wire, the copy and the dismissal are design/combat's
  // #state-level-up, and the player's hands stay on the keys while it is up.
  // ---------------------------------------------------------------------------
  describe('the level-up banner', () => {
    it('announces the level and both max HPs in the design copy, as a polite live region', () => {
      const { root, hud } = mount();
      hud.announceLevelUp({ level: 4, fromMaxHp: 60, toMaxHp: 72 });

      const banners = root.querySelectorAll('.hud-announce');
      expect(banners).toHaveLength(1);
      const banner = banners[0]!;
      expect(banner.className).toBe('hud-anchor hud-announce panel announce');
      expect(banner.getAttribute('role')).toBe('status');
      expect(banner.getAttribute('aria-live')).toBe('polite');
      expect(text(banner.querySelector('.announce__title'))).toBe('Level 4');
      expect(text(banner.querySelector('.announce__body'))).toBe('Max HP 60 → 72 · HP refilled');

      // the colour is the design system's, not one this file writes down
      expect(tokensCss).toMatch(/\.announce__title\s*\{[^}]*color:\s*var\(--accent-gold\)/);
      expect(tokensCss).toMatch(/\.announce__body\s*\{[^}]*color:\s*var\(--text-secondary\)/);

      hud.destroy();
    });

    it('takes no focus and holds no control while the fight goes on', () => {
      const { root, hud, doc } = mount();
      hud.updateSelf({ level: 1, exp: 0, hp: HP_BASE, maxHp: HP_BASE });
      const before = doc.activeElement;

      hud.announceLevelUp({ level: 2, fromMaxHp: HP_BASE, toMaxHp: HP_BASE + HP_PER_LEVEL });
      const banner = bannerIn(root)!;
      expect(banner).not.toBeNull();
      expect(doc.activeElement).toBe(before); // the banner never takes the focus the player is mid-swing with
      expect(banner.contains(doc.activeElement)).toBe(false);
      expect(
        banner.querySelector('button, [href], input, select, textarea, [tabindex]'),
      ).toBeNull();

      hud.destroy();
    });

    it('re-raises the one banner the mock has rather than stacking a second, then lets go of it', () => {
      const { root, hud } = mount();
      vi.useFakeTimers();
      try {
        hud.announceLevelUp({ level: 2, fromMaxHp: HP_BASE, toMaxHp: HP_BASE + HP_PER_LEVEL });
        const banner = bannerIn(root)!;
        expect(text(banner.querySelector('.announce__title'))).toBe('Level 2');

        hud.announceLevelUp({
          level: 3,
          fromMaxHp: HP_BASE + HP_PER_LEVEL,
          toMaxHp: HP_BASE + HP_PER_LEVEL * 2,
        });
        expect(root.querySelectorAll('.hud-announce')).toHaveLength(1);
        expect(bannerIn(root)).toBe(banner); // the same node with new text, not a second banner under it
        expect(text(banner.querySelector('.announce__title'))).toBe('Level 3');
        expect(text(banner.querySelector('.announce__body'))).toBe(
          `Max HP ${HP_BASE + HP_PER_LEVEL} → ${HP_BASE + HP_PER_LEVEL * 2} · HP refilled`,
        );

        vi.advanceTimersByTime(ANNOUNCE_LIFETIME_MS - 1); // the re-raise restarted the clock
        expect(bannerIn(root)).toBe(banner);
        vi.advanceTimersByTime(ANNOUNCE_LIFETIME_MS + 1);
        expect(bannerIn(root)).toBeNull();
        expect(root.textContent).not.toContain('HP refilled'); // removed, not hidden
      } finally {
        vi.useRealTimers();
      }
      hud.destroy();
    });
  });

  // ---------------------------------------------------------------------------
  // The map has a theme, and design/sound/ lets the stage say exactly two things about it — the
  // player's own silence, or the browser's. The column under the connection pill carries both, so it is
  // read here rather than trusted from the sheet (it owns no rule of its own).
  // ---------------------------------------------------------------------------
  describe('the sound column', () => {
    const column = (root: HTMLElement): HTMLElement =>
      root.querySelector<HTMLElement>('.hud-sound')!;

    /** A key pressed into a field of the page's own realm, which is where the guard earns its keep. */
    function intoField(m: Mounted, code: string): void {
      const input = m.root.ownerDocument.createElement('input');
      m.root.append(input);
      input.dispatchEvent(
        new m.dom.window.KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }),
      );
    }

    it('holds nothing while the stage is still joining, so it cannot claim a sound nobody permitted', () => {
      const { root, hud } = mount();
      expect([...column(root).children]).toHaveLength(0);
      // the loading screen: the column is the second thing in the top-right column, under the pill
      const right = root.querySelector('.hud-right')!;
      const kids = [...right.children];
      expect(kids.indexOf(column(root))).toBe(1);
      expect(kids[0]!.classList.contains('pill')).toBe(true);
      expect(kids[2]!.classList.contains('panel')).toBe(true);
      hud.destroy();
    });

    it('says "Sound off" in neutral ink for the player\'s own silence, and nothing once they unmute', () => {
      const { root, hud } = mount();
      hud.setSound('muted');
      const word = column(root).querySelector('span')!;
      expect(text(word)).toBe('Sound off');
      expect(word.className).toBe('pill pill--neutral');
      expect(word.getAttribute('role')).toBe('status');
      expect(column(root).querySelector('button')).toBeNull();

      hud.setSound(undefined);
      expect([...column(root).children]).toHaveLength(0);
      hud.destroy();
    });

    it("hands the browser's silence to a real Enable sound button, and the button answers", () => {
      const { root, hud } = mount();
      let taps = 0;
      hud.setOnEnableSound(() => {
        taps++;
      });
      hud.setSound('blocked');

      const button = column(root).querySelector('button')!;
      expect(text(button)).toBe('Enable sound');
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('type')).toBe('button');
      expect(button.className).toBe('pill pill--button pill--warn');
      expect(button.querySelector('.pill__dot')).not.toBeNull();
      button.click();
      expect(taps).toBe(1);

      hud.setSound(undefined);
      expect(column(root).querySelector('button')).toBeNull();
      hud.destroy();
    });

    it('draws once per state, so a rebuild never sweeps the button out from under a keyboard', () => {
      const { root, hud } = mount();
      hud.setSound('blocked');
      const button = column(root).querySelector('button');
      hud.setSound('blocked');
      expect(column(root).querySelector('button')).toBe(button);
      hud.destroy();
    });

    // The rule that puts one of those three states on the screen is the engine's, not a caller's, and
    // `syncSound` is the only translation — so the states are driven through an engine here. A fake is
    // enough: the two reads are all it is asked, which is also why a play count can never move the column.
    it("hands the browser's silence to the button, read off an engine that is only blocked", () => {
      const { root, hud } = mount();
      syncSound(hud, { muted: () => false, blocked: () => true });

      const button = column(root).querySelector('button')!;
      expect(button.tagName).toBe('BUTTON');
      expect(text(button)).toBe('Enable sound');
      hud.destroy();
    });

    it("lets the player's own silence answer before the browser's button does", () => {
      const { root, hud } = mount();
      // muted AND suspended: the choice the player made is the word the stage says
      syncSound(hud, { muted: () => true, blocked: () => true });

      expect(column(root).querySelector('button')).toBeNull();
      const word = column(root).querySelector('span')!;
      expect(text(word)).toBe('Sound off');
      expect(word.className).toBe('pill pill--neutral');
      expect(word.getAttribute('role')).toBe('status');
      hud.destroy();
    });

    it('says nothing about an engine that is neither muted nor blocked', () => {
      const { root, hud } = mount();
      syncSound(hud, { muted: () => false, blocked: () => false });
      expect([...column(root).children]).toHaveLength(0);
      hud.destroy();
    });

    // The button's own arm, not the pointerdown that happens to precede its click: a real engine over a
    // suspended context, installed by the production `wireSound`, with no key or pointer event dispatched.
    it('wakes a suspended engine from the button alone, and asks for the bed exactly once', () => {
      const { root, hud } = mount();
      const mgr = new FakeManager();
      mgr.state = 'suspended';
      const eng = createAudio(mgr, { volume: 0.6, isMuted: () => false, persist: () => {} });
      const THEME: WorldTheme = {
        file: 'fernhollow-glade.ogg',
        key: 'fernhollow-glade',
        durationSec: 107.663,
        loopFadeMs: 400,
      };
      wireSound(hud, () => eng, THEME);
      syncSound(hud, eng); // the blocked state reaches the column the way the scene puts it there

      const button = column(root).querySelector('button')!;
      expect(text(button)).toBe('Enable sound');

      button.click();
      expect(mgr.resumes).toBe(1);
      expect(mgr.plays).toEqual([{ key: 'fernhollow-glade', loop: true }]);
      expect(eng.loop()).toEqual(loopPoints(THEME.durationSec, THEME.loopFadeMs));
      expect([...column(root).children]).toHaveLength(0); // the context is up, so the button has nothing left to say

      // per-key idempotence: the second gesture wakes again but never stacks a second bed
      button.click();
      expect(mgr.plays).toHaveLength(1);
      expect(mgr.resumes).toBe(2);
      hud.destroy();
    });

    // #107's accessibility half: the word is the whole answer to a key the player cannot hear, so the
    // live region speaks it and the tab order never lands on it — the key is the control.
    it('makes the muted word a statement a screen reader hears, never a control a keyboard lands on', () => {
      const m = mount();
      let taps = 0;
      m.hud.setOnMute(() => taps++);
      m.hud.setOnEnableSound(() => taps++);
      m.hud.setSound('muted');

      const word = column(m.root).querySelector('span')!;
      expect(word.tagName).toBe('SPAN');
      expect(word.getAttribute('aria-live')).toBe('polite');
      expect(word.hasAttribute('tabindex')).toBe(false);
      expect([...column(m.root).querySelectorAll('button,[tabindex]')]).toHaveLength(0);

      // the pointer and the activation keys a control would answer: this word answers none of them
      const mounted = [...column(m.root).children];
      word.click();
      for (const code of ['Enter', 'Space']) {
        const event = new m.dom.window.KeyboardEvent('keydown', {
          code,
          bubbles: true,
          cancelable: true,
        });
        expect(word.dispatchEvent(event)).toBe(true);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(taps).toBe(0);
      expect([...column(m.root).children]).toEqual(mounted);
      m.hud.destroy();
    });

    it("leaves the Enable sound button as the column's only focus stop", () => {
      const { root, hud } = mount();
      hud.setSound('blocked');

      const stops = [...column(root).querySelectorAll('button,[tabindex]')];
      expect(stops).toHaveLength(1);
      const button = stops[0] as HTMLElement;
      expect(button.tagName).toBe('BUTTON');
      expect(root.ownerDocument.activeElement).not.toBe(button);
      button.focus();
      expect(root.ownerDocument.activeElement).toBe(button);
      // one silence at a time: while the button is the stop to reach, no word is spoken beside it
      expect(column(root).querySelector('[role="status"]')).toBeNull();
      hud.destroy();
    });

    it('hides only the hint under H, and the muted word survives the key that hid it', () => {
      const m = mount();
      m.hud.setSound('muted');
      const word = column(m.root).querySelector('span')!;
      const hint = m.root.querySelector<HTMLElement>('.hud-controls')!;
      expect(hint.hidden).toBe(false);

      key(m, 'KeyH');
      expect(hint.hidden).toBe(true);
      expect(column(m.root).contains(word)).toBe(true);
      expect(text(word)).toBe('Sound off');
      expect(word.className).toBe('pill pill--neutral');
      expect(word.getAttribute('role')).toBe('status');
      expect(word.getAttribute('aria-live')).toBe('polite');

      key(m, 'KeyH');
      expect(hint.hidden).toBe(false);
      expect(column(m.root).contains(word)).toBe(true);
      expect(text(word)).toBe('Sound off');
      m.hud.destroy();
    });

    it("makes the M Mute row the J Attack row's own shape, not a word bolted onto the hint", () => {
      const { root, hud } = mount();
      const rows = [...root.querySelectorAll<HTMLElement>('.controls-list li')];

      const shapeOf = (copy: string, letter: string): void => {
        const row = rows.find((li) => text(li).includes(copy))!;
        expect(row.tagName).toBe('LI');
        expect(row.closest('.controls-list')).not.toBeNull();
        expect([...row.querySelectorAll('.kbd')].map(text)).toEqual([letter]);
        expect(text(row).replace(/\s+/g, ' ').trim()).toBe(`${letter} ${copy}`);
      };
      shapeOf('Attack', 'J');
      shapeOf('Mute', 'M');
      // the neighbour it was cut from: the mute row sits straight after the attack row
      expect(rows.indexOf(rows.find((li) => text(li).includes('Mute'))!)).toBe(
        rows.indexOf(rows.find((li) => text(li).includes('Attack'))!) + 1,
      );
      hud.destroy();
    });

    // the column's anchor rule lives in hud.ts's own injected <style>, not in tokens.css, so the gap is
    // read off the mounted document — the sheet a real page actually carries.
    it("hangs the column under the pill with the design's --space-2 gap, read off the HUD's mounted <style>", () => {
      const { root, hud } = mount();
      const kids = [...root.querySelector('.hud-right')!.children];
      expect(kids.indexOf(column(root))).toBe(1);
      expect(kids[0]!.classList.contains('pill')).toBe(true);

      const sheet = root.ownerDocument.querySelector('style')?.textContent ?? '';
      const rule = /\.hud-right\s*\{[^}]*\}/.exec(sheet)?.[0] ?? '';
      expect(rule).toContain('gap: var(--space-2)');
      expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(rule).not.toContain('0x');
      hud.destroy();
    });

    it('says the same two words in the high-contrast skin, which changes ink and not kind', () => {
      const { root, hud } = mount();
      hud.setSkin('high-contrast');
      expect(root.getAttribute('data-skin')).toBe('high-contrast');

      hud.setSound('muted');
      const word = column(root).querySelector('span')!;
      expect(text(word)).toBe('Sound off');
      expect(word.className).toBe('pill pill--neutral');
      expect(word.getAttribute('role')).toBe('status');
      expect(word.getAttribute('aria-live')).toBe('polite');

      hud.setSound('blocked');
      const button = column(root).querySelector('button')!;
      expect(button.tagName).toBe('BUTTON');
      expect(text(button)).toBe('Enable sound');
      expect(root.getAttribute('data-skin')).toBe('high-contrast');
      hud.destroy();
    });

    it('answers M with the mute, and leaves the letter to the field that holds it', () => {
      const m = mount();
      const taps: boolean[] = [];
      m.hud.setOnMute(() => taps.push(true));

      key(m, 'KeyM');
      expect(taps).toHaveLength(1);

      intoField(m, 'KeyM');
      expect(taps).toHaveLength(1);

      key(m, 'KeyH'); // the keys that were here before M are untouched, and the column outlives them
      expect(taps).toHaveLength(1);
      expect(m.root.querySelector('.hud-controls')!.hasAttribute('hidden')).toBe(true);
      expect(column(m.root)).not.toBeNull();
      m.hud.destroy();
    });
  });
});

describe('the chosen name and the guest word', () => {
  const swatchAt = (root: HTMLElement, which: number): HTMLElement =>
    rosterRows(root)[which]!.querySelector<HTMLElement>('.roster__swatch')!;

  it("wears each character its own look's tunic token, and the row text byte for byte as before", () => {
    const { root, hud } = mount();
    hud.setRoster([
      { id: 'stranger', name: 'Vesperine', local: false, kind: KIND_CHARACTER, look: 'Vesper' },
      { id: 'mine', name: 'Odo', local: true, kind: KIND_CHARACTER, look: 'Ember' },
    ]);

    // one call, two bodies, two looks: each swatch wears its own tunic, by token name, never a value
    expect(swatchAt(root, 0)!.style.background).toBe('var(--hero-look-2-tunic)');
    expect(swatchAt(root, 1)!.style.background).toBe('var(--hero-look-3-tunic)');
    expect(tokensCss).toContain('--hero-look-2-tunic:');
    expect(tokensCss).toContain('--hero-look-3-tunic:');
    // the strip's own row answers the same one rule
    expect(strip(root).querySelector<HTMLElement>('.roster__swatch')!.style.background).toBe(
      'var(--hero-look-3-tunic)',
    );

    // a character says nothing about its kind: the row text is what it always was
    expect(rosterRows(root).map(text)).toEqual(['Vesperine', 'Odo · You']);
    expect(rosterLabel(root)).toBe(`Players 2/${MAX_PLAYERS}`); // both counted, whatever they are

    hud.destroy();
  });

  it('marks a guest with the word in a .nametag__kind span the class owns, and keeps the seat token', () => {
    const { root, hud } = mount();
    hud.setRoster([
      { id: 'mine', name: 'Nim', local: true, kind: KIND_GUEST, look: LOOKS[0] },
      { id: 'stranger', name: 'Tuk', local: false, kind: KIND_GUEST, look: LOOKS[0] },
    ]);

    const [mine, stranger] = rosterRows(root);
    expect(text(stranger!)).toBe('Tuk · Guest');
    expect(text(mine!)).toBe('Nim · Guest · You'); // the word before the local marker, never after
    expect(mine!.textContent?.endsWith(' · You')).toBe(true);

    const word = mine!.querySelector<HTMLElement>('.nametag__kind')!;
    expect(word).not.toBeNull();
    expect(word.textContent).toBe(' · Guest'); // the leading space makes the row read `Nim · Guest`
    expect(word.style.color).toBe(''); // the class owns the colour, never the node
    expect(mine!.querySelector('button, [href], input, [tabindex]')).toBeNull(); // a word, not a control

    // a guest keeps the plain seat tokens: own row local, a stranger remote
    expect(swatchAt(root, 0)!.style.background).toBe('var(--avatar-local)');
    expect(swatchAt(root, 1)!.style.background).toBe('var(--avatar-remote)');

    hud.destroy();
  });

  it('re-speaks when a look changes and stays silent on an identical frame', () => {
    const { root, hud } = mount();
    const ember = { id: 'one', name: 'Ash', local: false, kind: KIND_CHARACTER, look: 'Ember' };
    hud.setRoster([ember]);
    const row = rosterRows(root)[0];

    hud.setRoster([{ ...ember }]); // an idle frame with the same numbers writes no node
    expect(rosterRows(root)[0]).toBe(row);

    hud.setRoster([{ ...ember, look: 'Ash' }]); // the look is part of who the seat is
    expect(rosterRows(root)[0]).not.toBe(row);
    expect(swatchAt(root, 0)!.style.background).toBe('var(--hero-look-4-tunic)');

    hud.destroy();
  });
});

async function joinPair(): Promise<{ a: Room; b: Room }> {
  const a = await join();
  const b = await join();
  for (
    let i = 0;
    i < 500 && !(a.state.players.has(b.sessionId) && b.state.players.has(a.sessionId));
    i++
  ) {
    await wait(20);
  }
  expect(a.state.players.has(b.sessionId)).toBe(true);
  return { a, b };
}
