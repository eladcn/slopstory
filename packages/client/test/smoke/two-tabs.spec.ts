import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLIMB_SPEED,
  MAIN_WORLD,
  PLAYER_H,
  PLAYER_NAMES,
  PLAYER_W,
  REMOTE_LERP_MS,
  RUN_SPEED,
} from '@slopstory/shared';
import { type Browser, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from '../../../server/test/helpers/server';
import { launchBrowser, openPage, poll, type SmokePage } from './browser';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const ground = MAIN_WORLD.platforms.find((p) => !p.oneWay)!;
const ledge = MAIN_WORLD.platforms.find((p) => p.oneWay)!;
const GROUND_Y = ground.y - PLAYER_H;
const LEDGE_Y = ledge.y - PLAYER_H;
const LEDGE_STAND_RIGHT = ledge.x + ledge.w - PLAYER_W;
const LADDER = MAIN_WORLD.ladders[0]!;
const deck = MAIN_WORLD.platforms.find((p) => p.oneWay && p.y === LADDER.y)!;
const DECK_Y = deck.y - PLAYER_H;
const WORLD_EDGE_X = MAIN_WORLD.width - PLAYER_W;

// the shape of window.__slop.state() as declared in src/devtools.ts
interface SlopState {
  id: string;
  x: number;
  y: number;
  anim: string;
  serverX: number;
}

type Held = [moveX: number, jump: boolean, down: boolean, up: boolean];

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// drawn y carries local-smoothing noise (~1e-9 px), so stand-y checks get a sub-pixel tolerance
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.5;
// ~2 poll steps of climb travel (a poll samples ~11 px at CLIMB_SPEED): wider than the reported-y
// smoothing lag, so the landing frame — onGround already true, y still settling onto the deck, which
// correctly reads idle — can never be sampled as if it were mid-climb
const MID_CLIMB_MARGIN = 24;
const state = (page: Page): Promise<SlopState> => page.evaluate(() => window.__slop!.state());
const hold = (page: Page, [mx, j, d, u]: Held): Promise<unknown> =>
  page.evaluate((m, jump, down, up) => window.__slop!.input(m, jump, down, up), mx, j, d, u);
const release = (page: Page): Promise<unknown> => page.evaluate(() => window.__slop!.stop());
const slopReady = (page: Page): Promise<unknown> =>
  poll(
    () => page.evaluate(() => typeof window.__slop),
    (t) => t === 'object',
    '__slop ready',
  );

/** Chrome logs every non-2xx as a console error, and the gate's one anonymous GET /auth/me answers 401
 * on a cold visit by design — a fresh tab has no session to find. That line is the visit working, not a
 * fault; every other console error and every page error still counts. */
const DESIGNED_PROBE_401 = /Failed to load resource:.*\bauth\/me$/;

/** The page opens on the account gate, so a smoke tab enters the way a visitor does: as a guest. */
async function enterAsGuest(page: Page): Promise<void> {
  await poll(
    () =>
      page.evaluate(() => {
        const guest = [...document.querySelectorAll('button')].find(
          (b) => b.textContent === 'Play as guest',
        );
        if (!guest) return false;
        guest.click();
        return true;
      }),
    (entered) => entered,
    'the gate to offer Play as guest',
  );
}

/** Hold inputs, one poll tick per sample, until the state satisfies `stop` — input is the only lever. */
async function driveUntil(
  page: Page,
  what: string,
  stop: (s: SlopState) => boolean,
  inputFor: (s: SlopState, frame: number) => Held,
  ms = 60_000,
): Promise<SlopState> {
  let frame = 0;
  return poll(
    async () => {
      const s = await state(page);
      if (!stop(s)) await hold(page, inputFor(s, frame++));
      return s;
    },
    (s) => stop(s),
    what,
    ms,
  );
}

let browser: Browser;
let dev: TestServer;
let prod: TestServer | undefined;
const opened: { label: string; errors: string[] }[] = [];

async function open(label: string, url: string): Promise<SmokePage> {
  const smoke = await openPage(browser, label, url, DESIGNED_PROBE_401);
  opened.push({ label, errors: smoke.errors });
  await enterAsGuest(smoke.page);
  return smoke;
}

beforeAll(async () => {
  const distIndex = path.join(repoRoot, 'packages/client/dist/index.html');
  if (!existsSync(distIndex)) {
    // CI's `npm run build` normally guarantees this; locally the prod tab still needs it
    await new Promise<void>((resolve, reject) => {
      const build = spawn('npm', ['run', 'build', '-w', '@slopstory/client'], {
        cwd: repoRoot,
        stdio: 'ignore',
        // Vitest exports NODE_ENV=test, which makes Vite emit a dev bundle that still installs
        // __slop — the prod tab would then find the devtools it is meant to prove absent.
        env: { ...process.env, NODE_ENV: 'production' },
      });
      const timer = setTimeout(() => {
        build.kill('SIGKILL');
        reject(new Error('client build timed out after 60 s'));
      }, 60_000);
      build.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`client build exited with code ${code}`));
      });
    });
  }
  browser = await launchBrowser();
  dev = await startTestServer({ dev: true });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await dev?.stop();
  await prod?.stop();
});

it('two tabs sync: A running right agrees between serverX and B lerped render within one window', async () => {
  const a = await open('sync-A', BASE_URL(dev.port));
  const b = await open('sync-B', BASE_URL(dev.port));
  await slopReady(a.page);
  await slopReady(b.page);

  const aid = await a.page.evaluate(() => window.__slop!.state().id);
  await poll(
    () => b.page.evaluate(() => window.__slop!.peers()),
    (peers) => peers.includes(aid),
    `B sees peer ${aid}`,
  );

  await hold(a.page, [1, false, false, false]);
  await poll(
    () => b.page.evaluate((id: string) => window.__slop!.remote(id), aid),
    (r) => r !== undefined,
    'B renders A',
  );

  const pairs: [number, number][] = [];
  for (let i = 0; i < 20; i++) {
    const [serverX, remote] = await Promise.all([
      state(a.page).then((s) => s.serverX),
      b.page.evaluate((id: string) => window.__slop!.remote(id), aid),
    ]);
    expect(remote, `B has no remote render for ${aid}`).toBeDefined();
    pairs.push([serverX, remote!.x]);
  }
  await release(a.page);

  const maxGap = Math.max(...pairs.map(([sx, bx]) => Math.abs(sx - bx)));
  console.log(
    `[two-tabs] sync over 20 samples: max |serverX - remote.x| = ${maxGap.toFixed(2)} px ` +
      `(window RUN_SPEED=${RUN_SPEED} px/s, REMOTE_LERP_MS=${REMOTE_LERP_MS})`,
  );
  // one interpolation window, not 1 px: the spec measured 28.22 px max at this speed
  expect(pairs.every(([sx, bx]) => Math.abs(sx - bx) <= 60)).toBe(true);
}, 120_000);

it('holding right takes the avatar to the world edge and the clamp keeps it there', async () => {
  const tab = await open('edge', BASE_URL(dev.port));
  await slopReady(tab.page);

  await driveUntil(
    tab.page,
    'reached the world edge',
    (s) => s.serverX >= WORLD_EDGE_X - 1,
    () => [1, false, false, false],
  );
  await wait(500); // still holding — the clamp must not leak
  const atEdge = await state(tab.page);
  await release(tab.page);
  expect(atEdge.serverX).toBeGreaterThanOrEqual(WORLD_EDGE_X - 1);
}, 120_000);

it('a jump comes back down to exactly the resting position', async () => {
  const tab = await open('jump', BASE_URL(dev.port));
  await slopReady(tab.page);

  let prevY: number | undefined;
  const rest = await poll(
    () => state(tab.page),
    (s) => {
      const settled = prevY !== undefined && s.y === prevY && s.anim !== 'jump';
      prevY = s.y;
      return settled;
    },
    'player at rest on the ground',
  );
  const restY = rest.y;

  await hold(tab.page, [0, true, false, false]);
  let sawJumpAnim = false;
  await poll(
    async () => {
      const s = await state(tab.page);
      sawJumpAnim ||= s.anim === 'jump';
      return s;
    },
    (s) => s.y < restY || sawJumpAnim,
    'avatar left the ground',
  );
  expect(sawJumpAnim, 'anim should read jump while airborne').toBe(true);
  await release(tab.page);

  const landed = await poll(
    () => state(tab.page),
    (s) => s.y === restY,
    `avatar back at resting y=${restY}`,
  );
  expect(landed.y).toBe(restY);
  expect(landed.anim).toBe('idle');
}, 120_000);

it('down+jump drops through the one-way ledge and nothing pops the player back', async () => {
  const tab = await open('drop', BASE_URL(dev.port));
  await slopReady(tab.page);

  // the proven hop-run from prediction.test.ts, driven through __slop.input in the page
  await driveUntil(
    tab.page,
    'stood on the ledge',
    (s) => near(s.y, LEDGE_Y) && s.anim !== 'jump',
    (s, f) => {
      const onGround = near(s.y, GROUND_Y) || near(s.y, LEDGE_Y);
      return [s.x > LEDGE_STAND_RIGHT ? -1 : 1, onGround && f % 4 === 0, false, false];
    },
  );
  const onLedge = await state(tab.page);
  await release(tab.page);
  expect(near(onLedge.y, LEDGE_Y)).toBe(true);

  await driveUntil(
    tab.page,
    'dropped through the ledge to the ground',
    (s) => near(s.y, GROUND_Y) && s.anim !== 'jump',
    () => [0, true, true, false],
  );
  await release(tab.page);

  const ys: number[] = [];
  const deadline = Date.now() + 800;
  while (Date.now() < deadline) {
    ys.push((await state(tab.page)).y);
    await wait(50);
  }
  expect(ys.length).toBeGreaterThan(0);
  expect(ys.every((y) => !near(y, LEDGE_Y))).toBe(true);
}, 120_000);

it('up on the ladder climbs at CLIMB_SPEED and stands the player on the high deck', async () => {
  const tab = await open('ladder', BASE_URL(dev.port));
  await slopReady(tab.page);

  await driveUntil(
    tab.page,
    'reached the ladder',
    // on serverX — drawn x lags the server while running. Window must be wider than one poll step
    // (~17 px at RUN_SPEED) or the run skips over it in a single sample
    (s) =>
      near(s.y, GROUND_Y) && Math.abs(s.serverX + PLAYER_W / 2 - (LADDER.x + LADDER.w / 2)) < 28,
    () => [1, false, false, false],
  );

  const t0 = Date.now();
  const ladderCenter = LADDER.x + LADDER.w / 2;
  const animsMidClimb: string[] = [];
  const climbed = await driveUntil(
    tab.page,
    'stood on the high deck',
    (s) => near(s.y, DECK_Y),
    // run input still in flight can drift the avatar off the ladder; re-center while still holding up,
    // because the server ignores moveX once the player is on a ladder
    (s) => {
      // the pose is server-authored on Player.anim, so a sample inside the climb proves the pose;
      // one climb step is ~2 px, so the margin keeps the landing frame (onGround already true, y
      // still a hair off the deck, which correctly reads idle) out of the window
      if (s.y > DECK_Y + MID_CLIMB_MARGIN && s.y < GROUND_Y - MID_CLIMB_MARGIN)
        animsMidClimb.push(s.anim);
      const dx = ladderCenter - (s.serverX + PLAYER_W / 2);
      const moveX = near(s.y, GROUND_Y) && Math.abs(dx) > 12 ? Math.sign(dx) : 0;
      return [moveX, false, false, true];
    },
  );
  const climbMs = Date.now() - t0;
  await release(tab.page);
  expect(near(climbed.y, DECK_Y)).toBe(true);
  expect(climbMs).toBeGreaterThanOrEqual((LADDER.h / CLIMB_SPEED) * 1000 * 0.8);
  // a climber has onGround false, so without the climb pose playerAnim answers 'jump' and climbing is
  // indistinguishable from a fall — the pose must be visible in the other channel the game has: the wire
  expect(animsMidClimb.length).toBeGreaterThan(0);
  expect(animsMidClimb.every((a) => a === 'climb')).toBe(true);
}, 120_000);

it('the production build exposes no window.__slop while the dev serve does', async () => {
  prod = await startTestServer();
  const prodTab = await open('prod', BASE_URL(prod.port));
  // the game really booted there (canvas) — so a missing __slop is absence, not a page that never loaded
  await prodTab.page.waitForFunction('!!document.querySelector("canvas")', { timeout: 60_000 });
  const prodType = await prodTab.page.evaluate(() => typeof window.__slop);

  const devTab = await open('dev-probe', BASE_URL(dev.port));
  await slopReady(devTab.page);
  const devType = await devTab.page.evaluate(() => typeof window.__slop);

  expect(prodType).toBe('undefined');
  expect(devType).toBe('object');
}, 120_000);

/** The signed-in twin of `open`: the cookie goes on the tab before it loads, so the upgrade carries it. */
async function openSignedIn(
  label: string,
  url: string,
  handle: string,
  token: string,
): Promise<SmokePage> {
  const tab = await openPage(browser, label, url, DESIGNED_PROBE_401);
  opened.push({ label, errors: tab.errors });
  await tab.page.setCookie({ name: 'slop_session', value: token, url });
  await tab.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await poll(
    () =>
      tab.page.evaluate((h: string) => {
        const cta = document.querySelector<HTMLButtonElement>('.dialog__foot .button--primary');
        if (!cta || cta.textContent !== `Continue as ${h}`) return false;
        cta.click();
        return true;
      }, handle),
    (entered) => entered,
    'the gate to offer Continue as the handle',
  );
  return tab;
}

/** The account behind the signed-in tab: registered on the first run, logged in on every run after. */
async function sessionToken(base: string, handle: string): Promise<string> {
  const body = JSON.stringify({ handle, password: 'longenough' });
  const post = (route: string): Promise<Response> =>
    fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  let res = await post('/auth/register');
  if (res.status === 409) res = await post('/auth/login');
  if (!res.ok) throw new Error(`no session for ${handle}: ${res.status}`);
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`no slop_session in the register response for ${handle}`);
  return token;
}

const pillText = (page: Page): Promise<string> =>
  poll(
    () => page.evaluate(() => document.querySelector('.pill')?.textContent ?? ''),
    (t) => t.includes('Connected'),
    'the pill to read Connected',
  );
const rows = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.roster .roster__row')].map((r) => r.textContent ?? ''),
  );
const plates = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...document.querySelectorAll('.nameplate')].map((p) => p.textContent ?? ''));

/** The name this tab's own roster row is drawn under — the seat the server dealt it. */
async function ownName(tab: SmokePage): Promise<string> {
  const [list] = await poll(
    () => Promise.all([rows(tab.page), tab.page.evaluate(() => window.__slop!.peers())]),
    ([drawn, peers]) => drawn.length === peers.length && drawn.length >= 2,
    'the roster to carry every seat the wire mentions',
  );
  const mine = list.filter((row) => row.endsWith(' · You'));
  expect(mine).toHaveLength(1); // exactly one row claims this tab
  return mine[0]!.replace(' · You', '');
}

it('a signed-in tab and a guest tab read their own seats and each other', async () => {
  const base = BASE_URL(dev.port);
  const handle = 'twotabber';
  const token = await sessionToken(base, handle);

  const guest = await open('identity-guest', base);
  const signed = await openSignedIn('identity-signed', base, handle, token);
  await slopReady(guest.page);
  await slopReady(signed.page);

  // each tab has been told about the other
  const guestId = await guest.page.evaluate(() => window.__slop!.state().id);
  const signedId = await signed.page.evaluate(() => window.__slop!.state().id);
  await poll(
    () => signed.page.evaluate(() => window.__slop!.peers()),
    (peers) => peers.includes(guestId),
    'the signed-in tab to see the guest',
  );
  await poll(
    () => guest.page.evaluate(() => window.__slop!.peers()),
    (peers) => peers.includes(signedId),
    'the guest tab to see the signed-in player',
  );

  // own seat: the server's answer, and nothing for a guest
  expect(await signed.page.evaluate(() => window.__slop!.account())).toEqual({ handle });
  expect(await guest.page.evaluate(() => window.__slop!.account())).toEqual({ handle: '' });
  expect(await pillText(signed.page)).toBe(`${handle} · Connected`);
  expect(await pillText(guest.page)).toBe('Connected');

  // what each tab draws: its own seat under its dealt name, and the other tab under its own
  const guestName = await ownName(guest);
  const signedName = await ownName(signed);
  expect(PLAYER_NAMES).toContain(guestName);
  expect(PLAYER_NAMES).toContain(signedName);

  await poll(
    () => rows(signed.page),
    (list) => list.includes(guestName),
    'the signed-in tab to draw the guest by name',
  );
  await poll(
    () => rows(guest.page),
    (list) => list.includes(signedName),
    'the guest tab to draw the signed-in player by name',
  );
  await poll(
    () => plates(signed.page),
    (list) => list.includes(guestName) && list.includes(`You · ${signedName}`),
    'the signed-in tab to plate both seats',
  );
  await poll(
    () => plates(guest.page),
    (list) => list.includes(signedName) && list.includes(`You · ${guestName}`),
    'the guest tab to plate both seats',
  );
}, 120_000);

it('no page in this file logged a single page or console error', () => {
  for (const { label, errors } of opened) expect(errors, label).toEqual([]);
});
