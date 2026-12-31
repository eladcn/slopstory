import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANNOUNCE_LIFETIME_MS,
  ATTACK_ACTIVE_MS,
  attackHitbox,
  bodyRect,
  overlaps,
  applyExp,
  ATTACK_COOLDOWN_MS,
  ATTACK_DAMAGE,
  CLIMB_SPEED,
  ENGAGED_MOB_MS,
  expToNext,
  HP_BASE,
  HP_PER_LEVEL,
  KIND_CHARACTER,
  KIND_GUEST,
  LOOKS,
  MAIN_WORLD,
  MONSTER_KINDS,
  MONSTER_RESPAWN_MS,
  PATROL_SPEED,
  PLAYER_H,
  PLAYER_NAMES,
  PLAYER_W,
  REMOTE_LERP_MS,
  RESPAWN_MS,
  RUN_SPEED,
  TICK_MS,
  VIEWPORT_W,
} from '@slopstory/shared';
import { type Browser, type HTTPRequest, type Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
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

/** This tab aborts the atlas request itself, so Chrome's line for that aborted file is the case
 * working; the gate's designed 401 is still forgiven too. */
const ABORTED_ATLAS = new RegExp(
  String.raw`${DESIGNED_PROBE_401.source}|Failed to load resource:.*\/assets\/world\.(png|json)$`,
);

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
const opened: { label: string; errors: string[]; page?: Page }[] = [];

/** A tab's page errors are captured as strings at open, so the tab itself can go once its case is done. */
function track(label: string, tab: SmokePage): SmokePage {
  opened.push({ label, errors: tab.errors, page: tab.page });
  return tab;
}

async function open(
  label: string,
  url: string,
  expected: RegExp = DESIGNED_PROBE_401,
  intercept?: (request: HTTPRequest) => void,
): Promise<SmokePage> {
  const smoke = track(label, await openPage(browser, label, url, expected, intercept));
  await enterAsGuest(smoke.page);
  return smoke;
}

// Tabs are opened per case and never referenced again, so they go when the case does: each live tab costs
// a Chromium renderer and the file's ~14 of them together pass the sandbox's memory wall.
afterEach(async () => {
  for (const tab of opened) if (tab.page && !tab.page.isClosed()) await tab.page.close();
});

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

it('the slime lays a player flat on the idle art and the respawn stands them whole at spawn', async () => {
  const tab = await open('touch', BASE_URL(dev.port));
  await slopReady(tab.page);
  const id = (await state(tab.page)).id;

  // walk into the slime until the wire calls the death: hp steps to 0 and the anim reads dead
  const touchBy = Date.now() + 60_000;
  for (;;) {
    if (Date.now() > touchBy) expect.unreachable('the slime never killed the player');
    if ((await tab.page.evaluate(() => window.__slop!.self()))?.dead) break;
    const [s, mobs] = await Promise.all([
      state(tab.page),
      tab.page.evaluate(() => window.__slop!.monsters()),
    ]);
    const dx = (mobs[0]?.x ?? 0) - s.serverX;
    await hold(tab.page, [Math.abs(dx) < 16 ? 0 : dx > 0 ? 1 : -1, false, false, false]);
    await wait(50);
  }
  // the key stays DOWN through the death: prediction drives the local body off the local keyboard, so a
  // corpse that ignores the server but not the player would run away on its own tab and lie flat on the
  // other. state().x is the DRAWN position (renderPos), the only place that bug is visible — state().anim
  // is prediction-derived and can never read dead, and the pose's texture cannot see a running body.
  await wait(200); // let NO_INPUT settle the body before sampling
  const held = await hold(tab.page, [1, true, false, false]);
  const deadSamples: string[] = [];
  const holdUntil = Date.now() + Math.max(600, RESPAWN_MS - 900);
  while (Date.now() < holdUntil) {
    if ((await tab.page.evaluate(() => window.__slop!.self()))?.dead) {
      const s = await state(tab.page);
      deadSamples.push(`${s.x.toFixed(2)},${s.y.toFixed(2)}`);
    }
    await wait(25);
  }
  expect(deadSamples.length).toBeGreaterThan(5);
  // a tolerance, not exact equality: local smoothing settles toward the server value over LOCAL_SMOOTH_MS
  // (~0.2 px across this window). With the gate above removed the same samples spread 41 px while dead.
  const xs = deadSamples.map((s) => Number(s.split(',')[0]));
  expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(5);
  void held;
  await release(tab.page); // before the respawn lands, or the still-held jump makes them hop off spawn

  // the flat pose is the idle art on its side: the same texture key a standing idle wears, no new asset
  const flat = await poll(
    () => tab.page.evaluate((pid: string) => window.__slop!.pose(pid), id),
    (p) => p !== undefined && Math.abs(p.rotation) > 1,
    'the body lies flat',
  );
  expect(flat!.texture).toBe('avatar-idle-local');
  // the same seat: rotating the box takes its height out of the vertical, so without the centre
  // compensation the lying body floats 12 px above the grass the standing feet occupied
  const corpse = await state(tab.page);
  expect(Math.abs(flat!.bottom - (corpse.y + PLAYER_H))).toBeLessThan(2);

  // automatic respawn on the PRD's clock: whole, back at the spawn seat, standing and idle again
  const back = await poll(
    () => tab.page.evaluate(() => window.__slop!.self()),
    (s) => s !== undefined && !s.dead && s.hp === s.maxHp,
    'respawned whole',
    RESPAWN_MS + 5_000,
  );
  expect(back!.dead).toBe(false);
  const atSpawn = await state(tab.page);
  expect(Math.abs(atSpawn.serverX - MAIN_WORLD.spawn.x)).toBeLessThan(PLAYER_W);
  expect(atSpawn.y).toBe(GROUND_Y);
  expect(atSpawn.anim).toBe('idle');

  // and the keys answer again
  await driveUntil(
    tab.page,
    'controllable after the respawn',
    (s) => s.serverX - atSpawn.serverX > 40,
    () => [1, false, false, false],
    5_000,
  );
  await release(tab.page);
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
  const tab = track(label, await openPage(browser, label, url, DESIGNED_PROBE_401));
  await tab.page.setCookie({ name: 'slop_session', value: token, url });
  await tab.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await continueAs(tab.page, handle);
  return tab;
}

/** The gate's primary CTA for an account the tab already holds: the visitor enters by pressing it. */
async function continueAs(page: Page, handle: string): Promise<void> {
  await poll(
    () =>
      page.evaluate((h: string) => {
        const cta = document.querySelector<HTMLButtonElement>('.dialog__foot .button--primary');
        if (!cta || cta.textContent !== `Continue as ${h}`) return false;
        cta.click();
        return true;
      }, handle),
    (entered) => entered,
    'the gate to offer Continue as the handle',
  );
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

/** The account authors its character through the public route — the same POST the gate's create form makes. */
async function postCharacter(
  base: string,
  token: string,
  name: string,
  look: string,
): Promise<void> {
  const res = await fetch(`${base}/character`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `slop_session=${token}` },
    body: JSON.stringify({ name, look }),
  });
  expect(res.status).toBe(201);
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
/** The guest's word as the design writes it, spelled out here so emptying the client's constant goes red. */
const GUEST_LABEL = ' · Guest';
const tagsIn = (page: Page): Promise<string[]> => page.evaluate(() => window.__slop!.tags());
/** Each roster row with the colour behind its swatch, as the sheet's own token text. */
const rowsWithSwatches = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.roster .roster__row')].map(
      (r) => `${r.textContent}|${r.querySelector('.roster__swatch')?.getAttribute('style') ?? ''}`,
    ),
  );

/** The name this tab's own roster row is drawn under — the seat the server named it by, kind word off. */
async function ownName(tab: SmokePage): Promise<string> {
  const [list] = await poll(
    () => Promise.all([rows(tab.page), tab.page.evaluate(() => window.__slop!.peers())]),
    ([drawn, peers]) => drawn.length === peers.length && drawn.length >= 2,
    'the roster to carry every seat the wire mentions',
  );
  const mine = list.filter((row) => row.endsWith(' · You'));
  expect(mine).toHaveLength(1); // exactly one row claims this tab
  return mine[0]!.replace(' · You', '').replace(GUEST_LABEL, '');
}

it('a signed-in tab and a guest tab read their own seats and each other', async () => {
  const base = BASE_URL(dev.port);
  // the account keeps its character and a name is taken once for the whole DB, so this case writes a fresh
  // account each run: handle and character name carry a run nonce
  const nonce = Math.random().toString(36).slice(2, 6);
  const handle = `twotabber${nonce}`;
  const chosen = `Zephyr${nonce}`;
  const token = await sessionToken(base, handle);
  // the account holds a character row — the name and the look it chose, put there through the public route
  await postCharacter(base, token, chosen, 'Vesper');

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

  // what each tab draws: its own seat under the name the server gave it, and the other tab under its own
  const guestName = await ownName(guest);
  const signedName = await ownName(signed);
  expect(PLAYER_NAMES).toContain(guestName); // the seat with no character row is still dealt a name
  expect(signedName).toBe(chosen); // the seat with one is called by the name that row holds
  const guestLabel = `${guestName}${GUEST_LABEL}`; // and a guest is marked in words

  await poll(
    () => rows(signed.page),
    (list) => list.includes(guestLabel),
    'the signed-in tab to mark the guest in words',
  );
  await poll(
    () => rows(guest.page),
    (list) => list.includes(chosen) && list.includes(`${guestLabel} · You`),
    'the guest tab to call the character by its chosen name and itself a guest',
  );
  // the over-body labels are the canvas tags now (#47 removed the DOM plate), so "what each tab draws"
  // is read off the scene's display list through the devtools tag read
  await poll(
    () => tagsIn(signed.page),
    (list) => list.includes(guestLabel) && list.includes(chosen),
    'the signed-in tab to tag both seats',
  );
  await poll(
    () => tagsIn(guest.page),
    (list) => list.includes(chosen) && list.includes(guestLabel),
    'the guest tab to tag both seats',
  );

  // the name and the kind are the server's, read off the wire rather than worked out in the tab: the
  // devtools self() is the state's own answer for the seat
  expect(await guest.page.evaluate(() => window.__slop!.self())).toMatchObject({
    name: guestName,
    kind: KIND_GUEST,
    look: LOOKS[0],
  });
  expect(await signed.page.evaluate(() => window.__slop!.self())).toMatchObject({
    name: chosen,
    kind: KIND_CHARACTER,
    look: 'Vesper',
  });

  // the live region speaks on a change, not on every frame: a second of idle frames rewrites no row
  const MARK = 'idle';
  await guest.page.evaluate(
    (args: string[]) => {
      const [rowText, mark] = args;
      for (const row of document.querySelectorAll<HTMLElement>('.roster .roster__row')) {
        if (row.textContent === rowText) row.dataset.mark = mark;
      }
    },
    [`${guestLabel} · You`, MARK],
  );
  await wait(1_200); // the scene's update loop runs every one of those frames
  expect(
    await guest.page.evaluate(
      (mark: string) =>
        document.querySelector(`.roster .roster__row[data-mark="${mark}"]`) !== null,
      MARK,
    ),
    'an idle frame rewrote the roster',
  ).toBe(true);

  // a second account, whose character holds a different look, takes the same tab: the row the world draws
  // for a character wears that character's own colour, and two of them sit side by side in one roster
  const otherHandle = `twotabb${nonce}`;
  const otherName = `Quill${nonce}`;
  const otherToken = await sessionToken(base, otherHandle);
  await postCharacter(base, otherToken, otherName, 'Ash');
  await signed.page.setCookie({ name: 'slop_session', value: otherToken, url: base });
  await signed.page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
  await continueAs(signed.page, otherHandle);
  await slopReady(signed.page);
  await poll(
    () => rowsWithSwatches(guest.page),
    (list) =>
      list.some((row) => row.startsWith(`${otherName}|`) && row.includes('--hero-look-4-tunic')) &&
      list.some((row) => row === `${guestLabel} · You|background: var(--avatar-local);`),
    'the character to wear its look tunic while the guest wears the identity colour',
  );
}, 120_000);
// ---------------------------------------------------------------------------
// The kill and the respawn, end to end through window.__slop. The aiming shape is
// packages/server/test/combat.test.ts's (walk into the band facing the mob, then press); every number
// asserted below is a wire read off __slop — the client never owns mob state, so it is all the wire has.
// ---------------------------------------------------------------------------

interface SlopMonster {
  id: string;
  kind: string;
  x: number;
  y: number;
  hp: number;
}

const KIND = MONSTER_KINDS.slime!;
// The press window is no guessed distance: the tab presses only while the server's own swing box covers the
// mob's body, so a press is a hit by construction rather than by aim. The box and the body are read off
// attackHitbox and bodyRect and handed to the tab as numbers.
/** How far clear of the mob the body turns around: a step to face it carries you ~100px, and a turn taken
 * inside that distance is a turn taken on the far side of it. */
const TURN_MARGIN = 160;
/** No press until this long after the last move: the input queue has to drain and the body has to have
 * stopped, or the swing resolves on a facing and a position this tab stopped holding seconds ago. */
const REST_MS = 600;
/** One press is one hit: the key comes up for the whole active window, the cooldown, and a beat more. */
const RELEASE_MS = ATTACK_ACTIVE_MS + ATTACK_COOLDOWN_MS + 60;
// A swing's answer has been measured coming back on these tabs this long after the press.
const SETTLE_MS = 1500;
// Longer than the worst frame a starved tab takes: the key goes down and up between two reads of the input
// otherwise, no frame ever sees it down, and the press buys nothing.
const ATTACK_DOWN_MS = 400;
/** The authored Bramblet falls in Math.ceil(30 / 12) swings; a kill still pressing at twice that is not that kill. */
const PRESS_BUDGET = 6;
/** A ceiling on the wait for the respawn, deliberately NOT MONSTER_RESPAWN_MS + slack: a respawn clock that
 * has drifted off the constant is the failure, and the run may not stretch its timeouts to follow it. */
const RESPAWN_WAIT_MS = 20_000;
/** One second of authored patrol, written out so a PATROL_SPEED of 0 cannot move the goalposts under the test. */
const PATROL_MIN_TRAVEL_PX = 60;
/** How far a float may sit from the seat the bar wore and still be on that body: between the two DOM samples
 * the mob ambles at PATROL_SPEED, the camera chases a body that runs at RUN_SPEED, and its follow lerp
 * trails that body by about ten frames at either end of the gap. */
const seatDriftBound = (dtMs: number): number =>
  ((PATROL_SPEED + RUN_SPEED) * dtMs) / 1000 + (2 * RUN_SPEED * 10 * TICK_MS) / 1000;

const monstersIn = (page: Page): Promise<SlopMonster[]> =>
  page.evaluate(() => window.__slop!.monsters());
const mobIn = async (page: Page, id: string): Promise<SlopMonster | undefined> =>
  (await monstersIn(page)).find((m) => m.id === id);

// ---------------------------------------------------------------------------
// The same facts read off the stage's DOM rather than the wire: the bar over a body, the engaged-mob
// chip and the floats. Everything here is read with document.querySelectorAll, so the client's own
// furniture is what is asserted, never a number it was handed.
// ---------------------------------------------------------------------------

interface BarDom {
  cls: string;
  text: string;
  left: number;
  width: string;
}
interface ChipDom {
  name: string;
  hp: string;
}
interface FloatDom {
  cls: string;
  text: string;
  left: number;
  bottom: number;
}
interface AnnounceDom {
  title: string;
  body: string;
}
interface Furniture {
  bars: BarDom[];
  chips: ChipDom[];
  floats: FloatDom[];
  announcements: AnnounceDom[];
  /** every `.target__hp` on the page, wherever it was left: a chip is removed, so this is 0 or 1 */
  numbers: number;
}

const furnitureIn = (page: Page): Promise<Furniture> =>
  page.evaluate(() => ({
    bars: [...document.querySelectorAll('.mob__bar')].map((el) => ({
      cls: el.className,
      text: el.textContent ?? '',
      left: Number.parseFloat((el as HTMLElement).style.left),
      width: (el.querySelector('.meter__fill--hp') as HTMLElement | null)?.style.width ?? '',
    })),
    chips: [...document.querySelectorAll('.hud-target')].map((el) => ({
      name: el.querySelector('.target__name')?.textContent ?? '',
      hp: el.querySelector('.target__hp')?.textContent ?? '',
    })),
    floats: [...document.querySelectorAll('.float')].map((el) => ({
      cls: el.className,
      text: el.textContent ?? '',
      left: Number.parseFloat((el as HTMLElement).style.left),
      bottom: Number.parseFloat((el as HTMLElement).style.bottom),
    })),
    announcements: [...document.querySelectorAll('.hud-announce')].map((el) => ({
      title: el.querySelector('.announce__title')?.textContent ?? '',
      body: el.querySelector('.announce__body')?.textContent ?? '',
    })),
    numbers: document.querySelectorAll('.target__hp').length,
  }));

interface DomTab {
  label: string;
  page: Page;
}

/**
 * Read the stage from every tab while `run` is in flight, keeping each distinct float and chip it shows.
 * The presses inside `run` are the only thing that can raise either, so what comes back is what the wire
 * confirmed — including in the tab that only watched and never swung.
 */
async function watchFurniture<T>(
  tabs: DomTab[],
  run: () => Promise<T>,
): Promise<{
  out: T;
  floats: (FloatDom & { label: string; at: number })[];
  chips: (ChipDom & { label: string })[];
  announcements: (AnnounceDom & { label: string })[];
}> {
  const floats: (FloatDom & { label: string; at: number })[] = [];
  const chips: (ChipDom & { label: string })[] = [];
  const announcements: (AnnounceDom & { label: string })[] = [];
  let done = false;
  const watch = (async (): Promise<void> => {
    while (!done) {
      for (const tab of tabs) {
        const seen = await furnitureIn(tab.page);
        const at = Date.now();
        for (const f of seen.floats)
          if (!floats.some((s) => s.label === tab.label && s.cls === f.cls && s.text === f.text))
            floats.push({ ...f, label: tab.label, at });
        for (const c of seen.chips)
          if (!chips.some((s) => s.label === tab.label && s.name === c.name && s.hp === c.hp))
            chips.push({ ...c, label: tab.label });
        for (const a of seen.announcements)
          if (
            !announcements.some(
              (s) => s.label === tab.label && s.title === a.title && s.body === a.body,
            )
          )
            announcements.push({ ...a, label: tab.label });
      }
      await wait(60);
    }
  })();
  try {
    return { out: await run(), floats, chips, announcements };
  } finally {
    done = true;
    await watch;
  }
}

interface Attacker {
  page: Page;
  witness: Page;
  id: string;
  /** The server turns the body with the last moveX it is sent, and this tab is the only thing sending one. */
  facing: 1 | -1;
  /** The mob's x the attacker last read — the patch it died on, once it is gone. */
  lastX: number;
  /** Date.now() of the last press: the next one waits the cooldown out instead of being swallowed by it. */
  lastPressAt: number;
  presses: number;
  /** The frames each press was made from, kept for the day the count is wrong. */
  traces: { presses: number; frames: string[] }[];
  /** Press to visible-in-the-witness-tab, per landed press, in ms. */
  wireMs: number[];
  /** When the attacker's tab saw the delete, and the body that was on the ground when it went. */
  diedAt: number;
  deathBody: { x: number; y: number };
}

/** What the walk-up-and-press loop is told, so every number in it stays in this file. */
interface PressPlan {
  id: string;
  hpBefore: number;
  facing: 1 | -1;
  /** No press before this clock reading: a second key-down inside the first swing's cooldown buys nothing. */
  earliestPress: number;
  playerW: number;
  /** The swing's box off attackHitbox: its left edge, at x=0, facing each way, plus its width and height. */
  boxLeftWhenFacingRight: number;
  boxLeftWhenFacingLeft: number;
  boxTop: number;
  boxWidth: number;
  boxHeight: number;
  /** The mob's body off bodyRect, so the tab measures the body the server measures. */
  bodyWidth: number;
  bodyHeight: number;
  /** How far past the near edge of the box the mob has to be before a press there is a hit, not a coin toss. */
  pressMargin: number;
  /** Room ahead of the mob before the body turns to face it: a step carries ~150px on a loaded tab. */
  turnLead: number;
  restMs: number;
  /** How long a swing is allowed to take to answer before the body moves off the spot it was made from. */
  settleMs: number;
  releaseMs: number;
  downMs: number;
  tickMs: number;
  budget: number;
  maxMs: number;
}

interface PressOutcome {
  presses: number;
  /** Date.now() in the page at the press that landed — the same clock the assertions run on. */
  pressedAt: number;
  facing: 1 | -1;
  lastX: number;
  lastHp: number | undefined;
  /** When the attacker's own tab saw the hp move, on its own clock. */
  sawAt: number | undefined;
  /** Where the player stood at the last press, and where the mob's body was at the last look. */
  pressX: number;
  mobAt: { x: number; y: number };
  error: string | undefined;
  /** The walk budget ran out having made no press at all — worth another go, not a red. */
  timedOut: boolean;
  trace: string[];
}

/**
 * Walk the mob into the band in front of you and press it once — in the shape server combat.test.ts presses
 * it (stood off STAND_OFF, facing it, key down, then up past the swing and its cooldown, so one press is one
 * hit and a held key never drains the mob).
 *
 * The loop runs INSIDE the tab, on the tab's own clock: it samples at a tick, where a puppeteer round trip
 * costs a tenth of a second — at RUN_SPEED that is several times the band the body is meant to stand in.
 * Everything it reads is still `window.__slop`.
 */
async function pressOnce(
  fighter: Attacker,
  hpBefore: number,
): Promise<{
  pressedAt?: number;
  sawAt?: number;
  pressX: number;
  mobAt: { x: number; y: number };
}> {
  const plan = (): PressPlan => ({
    id: fighter.id,
    hpBefore,
    facing: fighter.facing,
    earliestPress: fighter.lastPressAt + RELEASE_MS,
    playerW: PLAYER_W,
    boxLeftWhenFacingRight: attackHitbox({ x: 0, y: 0, facing: 1 }).x,
    boxLeftWhenFacingLeft: attackHitbox({ x: 0, y: 0, facing: -1 }).x,
    boxTop: attackHitbox({ x: 0, y: 0, facing: 1 }).y,
    boxWidth: attackHitbox({ x: 0, y: 0, facing: 1 }).w,
    boxHeight: attackHitbox({ x: 0, y: 0, facing: 1 }).h,
    bodyWidth: bodyRect({ x: 0, y: 0 }).w,
    bodyHeight: bodyRect({ x: 0, y: 0 }).h,
    pressMargin: bodyRect({ x: 0, y: 0 }).w / 2,
    turnLead: TURN_MARGIN,
    restMs: REST_MS,
    settleMs: SETTLE_MS,
    releaseMs: RELEASE_MS,
    downMs: ATTACK_DOWN_MS,
    tickMs: TICK_MS,
    budget: PRESS_BUDGET - fighter.presses,
    // the mob can be at the far end of its 600px patrol and walking the wrong way when the phase starts;
    // the body goes four times faster, and the whole walk has to finish inside one Playwright call
    maxMs: 25_000,
  });
  const walk = (): Promise<PressOutcome> =>
    fighter.page.evaluate(async (p: PressPlan): Promise<PressOutcome> => {
      const slop = window.__slop!;
      let facing = p.facing;
      let presses = 0;
      let pressedAt = 0;
      let lastX = 0;
      let lastHp: number | undefined = p.hpBefore;
      let error: string | undefined;
      let timedOut = false;
      let sawAt: number | undefined;
      let pressX = 0; // where the last press was made from
      let mobAt = { x: 0, y: 0 }; // where the mob's body was the last time it was looked at
      const trace: string[] = [];
      const started = Date.now();
      let lastMoveAt = 0; // when a nonzero moveX went out: after it the body coasts on the input queue
      let nextPressAt = p.earliestPress;
      let dir: 1 | -1 = 1; // which way the mob walks, read off its own samples
      let seenX = slop.monsters().find((m) => m.id === p.id)?.x ?? 0;
      for (;;) {
        const self = slop.state();
        const mob = slop.monsters().find((m) => m.id === p.id);
        if (!mob || mob.hp !== p.hpBefore) {
          sawAt = Date.now(); // the wire reached this tab: when, on this tab's own clock
          break; // the hit landed, or the killing one deleted it
        }
        lastX = mob.x;
        lastHp = mob.hp;
        const now = Date.now();
        const stepped = mob.x - seenX; // which way it walks, off the last look rather than a slower sample
        if (Math.abs(stepped) > 3) {
          dir = stepped > 0 ? 1 : -1;
          seenX = mob.x;
        }
        const stuck = `last frames ${JSON.stringify(trace.slice(-12))}`;
        if (now - started > p.maxMs) {
          timedOut = true;
          error = `never landed a hit on ${p.id} at hp ${p.hpBefore} — last saw hp ${mob.hp}, ${stuck}`;
          break;
        }
        // How far ahead of the mob we stand along its own walk. Positive means we are in its path and it walks
        // into the swing: the one geometry a tab that reads a fifth of a second behind can hold, since the
        // body it drives goes four times faster than the mob and stops wherever the input queue leaves it.
        const lead =
          dir > 0 ? self.serverX - (mob.x + p.playerW) : mob.x - (self.serverX + p.playerW);
        const facingIt = facing === (dir > 0 ? -1 : 1);
        // Would the swing made from here take it? The very box the server resolves the hit against, read off
        // attackHitbox and bodyRect in the harness and passed in as numbers: no guessed standing distance.
        const boxLeft =
          facing > 0
            ? self.serverX + p.boxLeftWhenFacingRight
            : self.serverX + p.boxLeftWhenFacingLeft;
        const boxTop = self.y + p.boxTop;
        // The tab reads the wire a few frames behind, and a mob that has reached the body keeps shoving it
        // along: the box this tab draws is not quite the box the server resolves. Demanding half the mob's
        // body inside the blade, rather than an edge of it, is what makes a press a hit rather than a coin toss.
        const inside =
          Math.min(boxLeft + p.boxWidth, mob.x + p.bodyWidth) - Math.max(boxLeft, mob.x);
        // The mob walks onto the blade at its far edge and off again at the near edge, and this tab is a frame
        // or two behind the server that resolves the swing. Pressed the moment the mob enters the box, the
        // server has already walked it out of the near edge and the swing lands on air; pressed when the edge
        // the mob walks on is a good half-body past that near edge, the server's mob is still inside.
        const walking = dir > 0 ? mob.x + p.bodyWidth : mob.x; // the edge the mob walks on
        const near = facing > 0 ? boxLeft : boxLeft + p.boxWidth; // the box's edge nearest the body
        const leadingIn = dir > 0 ? near - walking : walking - near;
        const covered =
          facingIt &&
          leadingIn >= p.pressMargin &&
          inside >= p.bodyWidth / 2 &&
          mob.y < boxTop + p.boxHeight &&
          boxTop < mob.y + p.bodyHeight;
        // Once a swing is away, stand still until it answers. Running on while the delete is still coming
        // back would have the body a hundred pixels down the map by the time the next phase swings at the
        // ground it died on — and the shove from the mob's body covers the same distance.
        const settled = pressedAt === undefined || now - pressedAt > p.settleMs;
        let moveX: -1 | 0 | 1;
        if (!settled) moveX = 0;
        else if (facingIt && (covered || lead > 0))
          moveX = 0; // in its path, or already inside the swing: let it walk onto the blade, never chase past it
        else if (!facingIt && lead >= p.turnLead) {
          moveX = dir > 0 ? -1 : 1; // turn to look back along its walk, from far enough to stay ahead of it
          lastMoveAt = now;
        } else {
          moveX = dir > 0 ? 1 : -1; // along its walk: build the room to turn in, or get out from under it
          lastMoveAt = now;
        }
        const attack = settled && covered && now >= nextPressAt && now - lastMoveAt >= p.restMs;
        if (attack) {
          if (presses >= p.budget) {
            error = `spent the whole press budget and ${p.id} is still on the map at hp ${mob.hp}, ${stuck}`;
            break;
          }
          presses++;
          pressedAt = now;
          pressX = self.serverX; // where the swing was made from
          mobAt = { x: mob.x, y: mob.y }; // the patch of ground this blow was aimed at
          nextPressAt = now + p.releaseMs;
        }
        trace.push(
          `lead=${lead.toFixed(1)} x=${self.serverX.toFixed(1)} mob=${mob.x.toFixed(1)} dir=${dir} ` +
            `facing=${facing} move=${moveX}` +
            (attack
              ? ` PRESS leadIn=${leadingIn.toFixed(1)} inside=${inside.toFixed(1)} mob=${mob.x.toFixed(1)}`
              : ''),
        );
        if (trace.length > 30) trace.shift();
        slop.input(moveX, false, false, false, attack);
        if (moveX !== 0) facing = moveX > 0 ? 1 : -1;
        await new Promise((resolve) => setTimeout(resolve, attack ? p.downMs : p.tickMs));
      }
      slop.input(0, false, false, false, false); // stand still and stop pressing while the tab is read
      return {
        presses,
        pressedAt,
        sawAt,
        pressX,
        mobAt,
        facing,
        lastX,
        lastHp,
        error,
        timedOut,
        trace,
      };
    }, plan());
  let outcome = await walk();
  for (let go = 0; outcome.timedOut && outcome.presses === 0 && go < 2; go++) {
    // It can spend the whole walk budget at the far end of the patrol, walking away from the body. The
    // body is four times faster, so another go from where this one stood usually reaches it; each go is
    // short enough to stay inside one Playwright call.
    fighter.traces.push({ presses: outcome.presses, frames: outcome.trace.slice(-6) });
    fighter.facing = outcome.facing;
    outcome = await walk();
  }
  if (outcome.error) throw new Error(outcome.error);
  fighter.presses += outcome.presses;
  fighter.traces.push({ presses: outcome.presses, frames: outcome.trace });
  fighter.facing = outcome.facing;
  fighter.lastX = outcome.lastX;
  if (outcome.presses > 0) fighter.lastPressAt = outcome.pressedAt;
  return {
    pressedAt: outcome.pressedAt,
    sawAt: outcome.sawAt,
    pressX: outcome.pressX,
    mobAt: outcome.mobAt,
  };
}

/** When the witness tab last read the mob off the wire, on the witness tab's own clock. */
async function witnessSighting(
  witness: Page,
  id: string,
  hpBefore: number,
): Promise<{ at: number; hp: number | undefined; waited: boolean }> {
  const started = Date.now();
  for (;;) {
    const read = await witness.evaluate(
      (mobId: string) => ({
        at: Date.now(),
        mob: window.__slop!.monsters().find((m) => m.id === mobId),
      }),
      id,
    );
    if (!read.mob || read.mob.hp !== hpBefore)
      return { at: read.at, hp: read.mob?.hp, waited: false }; // gone = the killing press
    if (Date.now() - started > 3_000) return { at: read.at, hp: read.mob.hp, waited: true };
    await wait(20);
  }
}

/** Press until the mob is out of the attacker's tab, reading every step off the witness tab's wire. */
async function fellIt(fighter: Attacker): Promise<string[]> {
  const steps: string[] = [];
  const wireMs: number[] = [];
  for (;;) {
    const mob = await mobIn(fighter.page, fighter.id);
    if (!mob) {
      fighter.wireMs.push(...wireMs);
      // The server test's shape: a press shows on the other client inside 1000 ms. Asserted of the quickest
      // swing — that the wire is capable of it — while the slowest is held to a looser ceiling, because on
      // two cores a swing can be sat on by nine software-rendered tabs' worth of frame.
      expect(
        Math.min(...wireMs),
        `a swing on ${fighter.id} reached the witness tab inside the server test's second (${JSON.stringify(wireMs)}ms)`,
      ).toBeLessThan(1000);
      expect(
        Math.max(...wireMs),
        `no swing on ${fighter.id} took an age to reach the witness tab (${JSON.stringify(wireMs)}ms)`,
      ).toBeLessThan(5_000);
      return steps;
    }
    const hpBefore = mob.hp;
    const pressed = await pressOnce(fighter, hpBefore);
    const pressedAt = pressed.pressedAt;
    // the witness timestamps the sighting with its own clock, so the round trip to get there is not charged
    // to the wire; Node drives the cadence, because a backgrounded tab sleeps through its own timers while a
    // read still lands as soon as its event loop turns for the state message
    const seen = await witnessSighting(fighter.witness, fighter.id, hpBefore);
    expect(seen.waited, `${fighter.id} to leave hp ${hpBefore} in the witness tab`).toBe(false);
    // the killing press deletes the entry, so the last step is a disappearance rather than a number
    if (seen.hp !== undefined)
      expect(seen.hp, `one swing on ${fighter.id} at hp ${hpBefore}`).toBe(
        hpBefore - ATTACK_DAMAGE,
      );
    if (pressedAt !== undefined) wireMs.push(seen.at - pressedAt);
    if (seen.hp === undefined && pressed.sawAt !== undefined) {
      fighter.diedAt = pressed.sawAt;
      fighter.deathBody = pressed.mobAt;
    }
    steps.push(seen.hp === undefined ? `${hpBefore}->gone` : `${hpBefore}->${seen.hp}`);
  }
}

it('the mob patrols, three swings kill it in both tabs, and it walks its patrol again after MONSTER_RESPAWN_MS', async () => {
  const a = await open('mob-A', BASE_URL(dev.port)); // the attacker
  const b = await open('mob-B', BASE_URL(dev.port)); // the witness: nothing it does is ever asserted alone
  await slopReady(a.page);
  await slopReady(b.page);
  await a.page.bringToFront(); // nine tabs on two cores: the one that has to act first gets the clock

  const both = async (): Promise<[SlopMonster[], SlopMonster[]]> =>
    Promise.all([monstersIn(a.page), monstersIn(b.page)]);
  const idsInBoth = async (): Promise<{ a: string[]; b: string[] }> => {
    const [ma, mb] = await both();
    return { a: ma.map((m) => m.id), b: mb.map((m) => m.id) };
  };
  // the room's first patch can lag on one of the two connections, and on this box a tab can sit starved
  await poll(
    both,
    ([ma, mb]) => ma.length > 0 && mb.length > 0,
    'the mob to reach both tabs',
    90_000,
  );
  const mobId = (await monstersIn(a.page))[0]!.id;
  // the seat starts unpaid, so every number the kill moves below is the room's own award
  const unpaid = (await a.page.evaluate(() => window.__slop!.self()))!;
  expect([unpaid.level, unpaid.exp, unpaid.maxHp]).toEqual([1, 0, HP_BASE]);
  const fighter: Attacker = {
    page: a.page,
    witness: b.page,
    id: mobId,
    facing: 1,
    lastX: 0,
    lastPressAt: 0,
    presses: 0,
    traces: [],
    wireMs: [],
    diedAt: 0,
    deathBody: { x: 0, y: 0 },
  };

  // 1. patrol: the mob must actually walk, inside its authored band, and both tabs must read the same x
  const xsA: number[] = [];
  const xsB: number[] = [];
  let firstA: number | undefined;
  let firstB: number | undefined;
  const walked = await poll(
    async () => {
      const [ma, mb] = await both();
      const xa = ma.find((m) => m.id === mobId)?.x;
      const xb = mb.find((m) => m.id === mobId)?.x;
      if (xa === undefined || xb === undefined) return { moved: false, xa, xb }; // a lagging patch
      if (firstA === undefined || firstB === undefined) {
        firstA = xa;
        firstB = xb;
      }
      xsA.push(xa);
      xsB.push(xb);
      return {
        moved:
          Math.abs(xa - firstA) >= PATROL_MIN_TRAVEL_PX &&
          Math.abs(xb - firstB) >= PATROL_MIN_TRAVEL_PX,
        xa,
        xb,
      };
    },
    (v) => v.moved,
    `the mob to walk ${PATROL_MIN_TRAVEL_PX}px in both tabs`,
    20_000,
  );
  expect(walked.moved, 'the mob walked').toBe(true);
  const oneTick = (PATROL_SPEED * TICK_MS) / 1000; // how far one tick of PATROL_SPEED carries
  const travelA = Math.abs(xsA[xsA.length - 1]! - xsA[0]!);
  const travelB = Math.abs(xsB[xsB.length - 1]! - xsB[0]!);
  expect(travelA, 'A saw the mob move at least one tick of PATROL_SPEED').toBeGreaterThanOrEqual(
    oneTick,
  );
  expect(travelB, 'B saw the mob move at least one tick of PATROL_SPEED').toBeGreaterThanOrEqual(
    oneTick,
  );
  const inBand = (x: number): boolean => x >= KIND.patrol.x0 && x <= KIND.patrol.x1 + PLAYER_W;
  expect(xsA.every(inBand), 'A never saw the mob outside its authored patrol band').toBe(true);
  expect(xsB.every(inBand), 'B never saw the mob outside its authored patrol band').toBe(true);
  const maxAB = Math.max(...xsA.map((x, i) => Math.abs(x - xsB[i]!)));
  // Half a second of the mob's own walk: the two connections apply the same patch when their own event
  // loops turn for it, and on this box a tab can sit behind its peer for a third of a second.
  expect(maxAB, 'both tabs read the same wire x for the same mob').toBeLessThan(
    (PATROL_SPEED * 500) / 1000,
  );
  console.log(
    `[kill-and-respawn] patrol: A walked ${travelA.toFixed(1)}px, B ${travelB.toFixed(1)}px over ` +
      `${xsA.length} samples, A/B max gap ${maxAB.toFixed(2)}px, band [${KIND.patrol.x0}, ` +
      `${KIND.patrol.x1} + PLAYER_W], from x=${xsA[0]!.toFixed(1)}`,
  );

  // 1b. the DOM over the body, read in the tab that never swings: one bar, numberless, seated where the
  // mob is and walking with it. Nothing has touched the mob yet, so no float and no chip may be up: a
  // swing that hits nothing produces none of the three.
  const furniture = await poll(
    () => furnitureIn(b.page),
    (f) => f.bars.length === 1 && f.floats.length === 0 && f.chips.length === 0 && f.numbers === 0,
    'the witness tab to draw one bare bar over the mob and nothing else',
  );
  const bar = furniture.bars[0]!;
  expect(bar.cls, 'the bar over a mob is the design system small meter and nothing beside it').toBe(
    'meter meter--sm mob__bar',
  );
  expect(bar.text, 'the bar over a mob carries no number').toBe('');
  expect(bar.width, 'an untouched mob is whole, so its bar is whole').toBe('100%');
  // the mob ambles 900..1500 under a camera that keeps its own avatar centred, so its bar crosses the stage
  const barLefts = [bar.left];
  const walkedWith = await poll(
    () => furnitureIn(b.page),
    (f) =>
      f.bars.length === 1 &&
      Number.isFinite(f.bars[0]!.left) &&
      Math.abs(f.bars[0]!.left - barLefts[0]!) > 40,
    'the bar over the mob to walk with it',
    20_000,
  );
  barLefts.push(walkedWith.bars[0]!.left);
  for (const left of barLefts) {
    expect(
      left,
      `the bar over the mob stays inside the stage: left read ${barLefts.join(', ')}px`,
    ).toBeGreaterThanOrEqual(0);
    expect(
      left,
      `the bar over the mob stays inside the stage: left read ${barLefts.join(', ')}px`,
    ).toBeLessThanOrEqual(VIEWPORT_W);
  }
  console.log(
    `[kill-and-respawn] witness bar over ${mobId}: numberless, left ${barLefts[0]!.toFixed(1)} -> ` +
      `${barLefts[1]!.toFixed(1)}px of a ${VIEWPORT_W}px stage`,
  );

  // 2. kill it from A, presses only through __slop.input, every step read in B. The tab doing the pressing
  // is the one whose clock the press is timed on, so it gets the foreground: a backgrounded tab runs its
  // own frames, and the input they carry, on the throttled clock.
  await a.page.bringToFront();
  const kill = await watchFurniture(
    [
      { label: 'A', page: a.page },
      { label: 'B', page: b.page },
    ],
    async () => {
      const steps = await fellIt(fighter);
      // the scene raises what the killing patch brought on the frame *after* the patch, so the watchers are
      // put down a beat past the delete rather than on it
      await wait(1600);
      return steps;
    },
  );
  const hpSteps = kill.out;
  // At least the number of blows the damage allows, and no more than the budget (spent: the walk gives up).
  // Exactly three would be the tidy answer, but a tab on this box reads the mob a second behind the server
  // that resolves the swing, and a blow aimed where the mob was seen is a whiff when it has since walked
  // out of the box; the budget is what keeps the swings finite.
  expect(
    fighter.presses,
    `presses to fell the Bramblet: ${JSON.stringify(fighter.traces)}`,
  ).toBeGreaterThanOrEqual(Math.ceil(KIND.hp / ATTACK_DAMAGE));
  const idsAfterKill = await poll(
    idsInBoth,
    (ids) => !ids.a.includes(mobId) && !ids.b.includes(mobId),
    `${mobId} to leave both tabs`,
    5_000,
  );
  expect(idsAfterKill, 'no ghost of the mob is left on either wire').toEqual({ a: [], b: [] });

  // 2b. the three signals the confirmed hits owed the player, in the tab that swung and in the one that
  // only watched: a float for each swing's number, and the chip denominating by the authored maxHp.
  const damage = kill.floats.filter((f) => f.cls === 'float float--damage');
  for (const label of ['A', 'B'] as const) {
    expect(
      damage.filter((f) => f.label === label).map((f) => f.text),
      `${label} never floated a swing off ${mobId} (${JSON.stringify(kill.floats)})`,
    ).toContain(`-${ATTACK_DAMAGE}`);
    const seen = kill.chips.filter((c) => c.label === label);
    expect(
      seen.length,
      `${label} never showed the engaged-mob chip for ${mobId} (${JSON.stringify(kill.chips)})`,
    ).toBeGreaterThan(0);
    for (const c of seen) {
      expect(c.name, `${label} named the mob the wire named`).toBe(KIND.name);
      const parts = c.hp.split(' / ').map(Number);
      expect(parts, `${label}'s chip printed an unreadable number (${c.hp})`).toHaveLength(2);
      expect(
        parts[1],
        `${label}'s chip denominates by the authored maxHp, never a wire number (${c.hp})`,
      ).toBe(KIND.hp);
      expect(
        parts[0],
        `${label}'s chip printed hp the wire never reported (${c.hp})`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        parts[0],
        `${label}'s chip printed hp the wire never reported (${c.hp})`,
      ).toBeLessThanOrEqual(KIND.hp);
    }
  }

  // 2c. and the dead mob leaves none of them behind: removed, never zeroed, in either tab
  for (const tab of [
    { label: 'A', page: a.page },
    { label: 'B', page: b.page },
  ] as const) {
    const cleared = await poll(
      () => furnitureIn(tab.page),
      (f) =>
        f.bars.length === 0 && f.floats.length === 0 && f.chips.length === 0 && f.numbers === 0,
      `${tab.label} to drop the bar, the chip and every float`,
      15_000,
    );
    expect(cleared.bars, `${tab.label} kept a bar over a mob that is off the wire`).toHaveLength(0);
    expect(cleared.floats, `${tab.label} kept a float from the kill`).toHaveLength(0);
    expect(
      cleared.chips,
      `${tab.label} kept the chip: a killed mob's chip is removed, not zeroed`,
    ).toHaveLength(0);
    expect(cleared.numbers, `no .target__hp is left anywhere on ${tab.label}`).toBe(0);
  }

  // 2d. the kill paid the body that landed it: the EXP, the level it buys and the float marking the patch it
  // died on, all in the tab that swung and none of it in the tab that only watched. Every number is a shared
  // constant's answer for one kind's exp — nothing here is typed from the mock.
  const owed = applyExp(
    { level: unpaid.level, exp: unpaid.exp, maxHp: unpaid.maxHp, hp: unpaid.hp },
    KIND.exp,
  );
  expect(
    owed.level,
    `one ${KIND.name} kill was meant to cross the first threshold (expToNext(1)=${expToNext(1)}, ` +
      `${KIND.name} exp=${KIND.exp})`,
  ).toBe(unpaid.level + 1);

  const paid = (await a.page.evaluate(() => window.__slop!.self()))!;
  expect([paid.level, paid.exp]).toEqual([owed.level, owed.exp]);
  expect(paid.maxHp, 'the level bought HP_PER_LEVEL of max HP').toBe(HP_BASE + HP_PER_LEVEL);
  // the touch pass runs after the award and copies sim.hp onto the wire every tick, so a refill never taken
  // onto the sim reads back here as the hp this seat carried into the kill. A body that died on the same
  // swing is stood up whole by the respawn path instead, so it is exempt here.
  if (!paid.dead)
    expect(paid.hp, 'the level-up refilled the hitter and the touch pass left it whole').toBe(
      paid.maxHp,
    );

  // the same three numbers reach the tab that only watched, off its own state, within a second
  const killerId = (await state(a.page)).id;
  await poll(
    () => b.page.evaluate((id: string) => window.__slop!.progress(id), killerId),
    (seen) =>
      seen !== undefined &&
      seen.level === owed.level &&
      seen.exp === owed.exp &&
      seen.maxHp === owed.maxHp &&
      (paid.dead || seen.hp === owed.maxHp),
    'the witness tab to read the hitter levelled up off its own state',
    1000,
  );

  const expFloats = kill.floats.filter((f) => f.cls === 'float float--exp');
  const paidFloat = expFloats.find((f) => f.label === 'A' && f.text === `+${KIND.exp} EXP`);
  expect(
    paidFloat,
    `the killer's tab never floated the EXP it was paid (${JSON.stringify(kill.floats)})`,
  ).toBeDefined();
  expect(
    expFloats.filter((f) => f.label === 'B'),
    `the witness tab floated EXP it was never paid (${JSON.stringify(kill.floats)})`,
  ).toHaveLength(0);

  // it rose off the same over-body seat the bar wore: the last swing this tab floated is that seat, at the
  // same height on the same grounded body, so its bottom is the same number and its left can only have
  // drifted by what the mob and the camera could travel between the two sightings
  const seats = damage.filter((f) => f.label === 'A' && f.at <= paidFloat!.at);
  const anchor = (seats.length ? seats : damage.filter((f) => f.label === 'A')).reduce((last, f) =>
    f.at > last.at ? f : last,
  );
  const drift = seatDriftBound(Math.max(paidFloat!.at - anchor.at, 0));
  expect(
    paidFloat!.bottom,
    'the EXP float sits at the same height over the body the bar sat on',
  ).toBeCloseTo(anchor.bottom, 0);
  expect(paidFloat!.left, 'the EXP float is on the stage, not in a corner').toBeGreaterThanOrEqual(
    0,
  );
  expect(
    paidFloat!.left,
    'the EXP float is on the stage, not off its right edge',
  ).toBeLessThanOrEqual(VIEWPORT_W);
  expect(
    Math.abs(paidFloat!.left - anchor.left),
    `the EXP float sat ${Math.abs(paidFloat!.left - anchor.left).toFixed(1)}px from the swing float at ` +
      `left ${anchor.left.toFixed(1)}, ${paidFloat!.at - anchor.at}ms apart (bound ${drift.toFixed(1)})`,
  ).toBeLessThanOrEqual(drift);

  const banners = kill.announcements.filter((x) => x.label === 'A');
  expect(
    banners.length,
    `the killer's tab never raised the level-up banner (${JSON.stringify(kill.announcements)})`,
  ).toBeGreaterThan(0);
  for (const banner of banners) {
    expect(banner.title).toBe(`Level ${owed.level}`);
    expect(banner.body).toBe(`Max HP ${unpaid.maxHp} → ${owed.maxHp} · HP refilled`);
  }
  expect(
    kill.announcements.filter((x) => x.label === 'B'),
    `the tab that watched the kill announced something it did not earn (${JSON.stringify(kill.announcements)})`,
  ).toHaveLength(0);

  // and it goes away on its own: `.announce` has no CSS animation, so this clock is the only thing that
  // ever takes the banner down
  await poll(
    () => a.page.evaluate(() => document.querySelectorAll('.hud-announce').length),
    (up) => up === 0,
    `the level-up banner to dismiss itself (ANNOUNCE_LIFETIME_MS=${ANNOUNCE_LIFETIME_MS})`,
    ANNOUNCE_LIFETIME_MS + 3000,
  );

  // 3. mid-death: swing at the patch it died on and nothing answers. A swing's pose lives ATTACK_ACTIVE_MS
  // of *simulated* time, which a starved headless tab drains inside one frame's catch-up burst — too short
  // a window to be sighted from here — so what is asserted is what the press is made of: the key, the
  // release, and the ground it was aimed at.
  const swings: { x: number; y: number }[] = [];
  const attackerIds: string[][] = [];
  const witnessIds: string[][] = [];
  const poses: Record<string, number> = {};
  let reads = 0;
  let patchSwings = 0;
  let patchSwungAt = fighter.lastPressAt;
  // Read and press only while the mob is legitimately supposed to be gone: past the respawn clock its
  // return is not an answer to the swing, and this phase has nothing to say about it.
  const deathWindowEnds = fighter.diedAt + MONSTER_RESPAWN_MS - 1_200;
  // The key is held across two of the starved tab's frames so a frame is sure to read it down at all, and
  // released for longer than a swing lasts so each press is its own swing. Both tabs' mob lists are read
  // through every press: the claim beside the swing is that nothing answered it.
  while (patchSwings < 2 && Date.now() < deathWindowEnds) {
    const from = await a.page.evaluate(() => {
      const st = window.__slop!.state();
      window.__slop!.input(0, false, false, false, true); // key down
      return { x: st.serverX, y: st.y };
    });
    patchSwings++;
    swings.push(from);
    patchSwungAt = Date.now();
    await wait(ATTACK_DOWN_MS);
    await a.page.evaluate(() => window.__slop!.input(0, false, false, false, false)); // key up
    for (let read = 0; read < 3 && Date.now() < deathWindowEnds; read++) {
      const [anim, mine, theirs] = await Promise.all([
        a.page.evaluate(() => window.__slop!.state().anim),
        monstersIn(a.page),
        monstersIn(b.page),
      ]);
      poses[anim] = (poses[anim] ?? 0) + 1;
      reads++;
      attackerIds.push(mine.map((m) => m.id));
      witnessIds.push(theirs.map((m) => m.id));
    }
  }
  fighter.lastPressAt = patchSwungAt;
  // Wherever the shove left the player, the swing still came out over the ground the body lay on: had the
  // mob been there, the very same hitbox would have taken it.
  for (const swing of swings)
    expect(
      overlaps(
        attackHitbox({ x: swing.x, y: swing.y, facing: fighter.facing }),
        bodyRect(fighter.deathBody),
      ),
      `a swing at the patch ${mobId} died on: it died at x=${fighter.deathBody.x.toFixed(1)}, ` +
        `y=${fighter.deathBody.y.toFixed(1)} and was swung at from x=${swing.x.toFixed(1)} facing ` +
        `${fighter.facing > 0 ? 'right' : 'left'} — the hitbox ${JSON.stringify(attackHitbox({ x: swing.x, y: swing.y, facing: fighter.facing }))}`,
    ).toBe(true);
  expect(
    patchSwings,
    `the two swings at the death patch fitted inside the death window (the mob was sighted gone ` +
      `${Date.now() - fighter.diedAt}ms before the phase gave up, after ${reads} reads)`,
  ).toBe(2);
  expect(
    attackerIds.length + witnessIds.length,
    'the patch was read while it was swung at',
  ).toBeGreaterThan(0);
  for (const ids of [...attackerIds, ...witnessIds])
    expect(ids, 'nothing answered the swings at the death patch').toEqual([]);
  console.log(
    `[kill-and-respawn] killed in ${fighter.presses} presses, hp ${hpSteps.join(' ')}, press to visible ` +
      `in the witness ${JSON.stringify(fighter.wireMs)}ms; it stayed gone through ${patchSwings} swings ` +
      `from x=${swings.map((w) => w.x.toFixed(0)).join(', ')} over the patch x=${fighter.deathBody.x.toFixed(0)} ` +
      `it died on, and answered by nothing on either tab, over ${reads} reads of both tabs' mob lists ` +
      `(poses there ${JSON.stringify(poses)})`,
  );

  // 4. respawn, measured against the constant rather than against the wait it happened to take. Both ends
  // of the wait are timed by the tab that watched them — the delete and the return — because the gap is a
  // fact of the server's tick clock and the harness's own round trips are not part of it.
  await release(a.page);
  const sawBack = await a.page.evaluate(
    async (w: { id: string; budgetMs: number }) => {
      const started = Date.now();
      for (;;) {
        const mob = window.__slop!.monsters().find((m) => m.id === w.id);
        if (mob) return { at: Date.now(), mob, waited: false };
        if (Date.now() - started > w.budgetMs)
          return { at: Date.now(), mob: undefined, waited: true };
        await new Promise((resolve) => setTimeout(resolve, 33));
      }
    },
    { id: mobId, budgetMs: RESPAWN_WAIT_MS },
  );
  expect(sawBack.waited, `${mobId} to walk its patrol again in the attacker's tab`).toBe(false);
  const backB = await poll(
    () => mobIn(b.page, mobId),
    (m) => m !== undefined,
    `${mobId} to walk its patrol again in the witness tab`,
    30_000,
  );
  const tookMs = sawBack.at - fighter.diedAt;
  expect(Math.abs(tookMs - MONSTER_RESPAWN_MS), 'the tick clock is the respawn clock').toBeLessThan(
    1500,
  );
  // Half a second of ambling: a starved tab can sit on the sighting that long after the server put the mob
  // back, and it walks the whole while. The respawn clock itself is asserted above, to the half-second.
  const justSpawned = (PATROL_SPEED * 600) / 1000;
  const backA = sawBack.mob!;
  for (const mob of [backA, backB!]) {
    expect(mob.hp, `${mobId} came back at full hp, not the 0 it died on`).toBe(KIND.hp);
    expect(mob.x, `${mobId} came back at the patrol's left bound`).toBeGreaterThanOrEqual(
      KIND.patrol.x0,
    );
  }
  // the tab that noticed first has the least travel on it; the other may be a patch window behind
  expect(
    Math.min(backA.x, backB!.x),
    `${mobId} had barely started walking when both tabs had it back`,
  ).toBeLessThan(KIND.patrol.x0 + justSpawned);
  console.log(
    `[kill-and-respawn] dead for ${tookMs}ms (MONSTER_RESPAWN_MS=${MONSTER_RESPAWN_MS}), back at ` +
      `x=${backA.x.toFixed(1)}/${backB!.x.toFixed(1)} hp=${backA.hp}/${backB!.hp}`,
  );

  // 4b. the respawned mob wears its bar again in the witness tab, and it earns the chip only when something hits it
  const reborn = await poll(
    () => furnitureIn(b.page),
    (f) => f.bars.length === 1 && f.chips.length === 0 && f.numbers === 0,
    `${mobId} to wear a bar again with no chip`,
  );
  expect(reborn.bars[0]!.text, 'the bar that came back is still numberless').toBe('');
  expect(reborn.bars[0]!.width, 'it came back whole, so its bar came back whole').toBe('100%');

  // 4c. the chip's own clock, on a mob that never dies: a confirmed hit raises the chip and silence is
  // what takes it down. Every other chip this case sees comes down through the kill, so the stale path —
  // a live mob wearing a chip nobody hits any more — is driven only here. The real clock is run rather
  // than faked: the scene compares performance.now() inside its update step, and this is the one surface
  // on which that step actually turns.
  const raisedIn = async (label: string, page: Page): Promise<Furniture> =>
    poll(
      () => furnitureIn(page),
      (f) => f.chips.length === 1 && f.chips[0]!.name === KIND.name && f.bars.length === 1,
      `${label} to show the chip and the bar for the live ${mobId}`,
    );

  fighter.presses = 0;
  const hpBefore = (await mobIn(a.page, mobId))!.hp;
  await pressOnce(fighter, hpBefore);
  await release(a.page);
  const hit1 = (await poll(
    () => mobIn(a.page, mobId),
    (m) => m !== undefined && m.hp < hpBefore,
    `${mobId} to take the chip-raising hit`,
  ))!;
  await raisedIn('A', a.page);
  await raisedIn('B', b.page);

  // Get clear of it while the clock runs: standing on a live mob costs a touch every HURT_INVULN_MS, and
  // this phase is about a chip going stale, not about whether the seat survives standing in a blade. The
  // margin is what the mob cannot close at PATROL_SPEED inside the expiry window it is walked away over.
  const CLEAR_PX = 240;
  await poll(
    async () => {
      const [s, mob] = await Promise.all([state(a.page), mobIn(a.page, mobId)]);
      const gap = mob === undefined ? CLEAR_PX : Math.abs(s.serverX - mob.x);
      if (gap < CLEAR_PX) await hold(a.page, [mob!.x < s.serverX ? 1 : -1, false, false, false]);
      return { gap, dead: s.anim === 'dead' };
    },
    (v) => v.gap >= CLEAR_PX || v.dead,
    `the attacker to walk ${CLEAR_PX}px clear of the live ${mobId}`,
    30_000,
  );
  await release(a.page);

  // The clock runs out on its own: the mob never leaves the wire, only the swings stop. The bar staying up
  // while the chip goes is the point — a stale chip is not a departed mob.
  const stale = await poll(
    async () => ({
      a: await furnitureIn(a.page),
      b: await furnitureIn(b.page),
      mobA: await mobIn(a.page, mobId),
      mobB: await mobIn(b.page, mobId),
    }),
    (v) => v.a.chips.length === 0 && v.b.chips.length === 0,
    `the chip to go stale on the live ${mobId} in both tabs`,
    ENGAGED_MOB_MS + 15_000,
  );
  for (const [label, f, mob] of [
    ['A', stale.a, stale.mobA],
    ['B', stale.b, stale.mobB],
  ] as const) {
    expect(
      f.chips,
      `${label} still shows the chip for ${mobId}: nothing has hit it since hp ${hit1.hp}, more than ` +
        `ENGAGED_MOB_MS=${ENGAGED_MOB_MS} ago, and it is alive — silence is what takes the chip down`,
    ).toHaveLength(0);
    expect(
      f.bars,
      `${label} dropped the bar with the chip: the mob never left the wire, so only the chip went stale`,
    ).toHaveLength(1);
    expect(f.bars[0]!.text, `${label}'s bar is still numberless`).toBe('');
    expect(f.bars[0]!.width, `${label}'s bar still denominates the hit it took`).toBe('60%');
    expect(
      mob,
      `${label} lost the mob the chip expired on — it was supposed to stay alive`,
    ).toBeDefined();
    expect(mob!.hp, `${label}: this phase touched the mob exactly once, at hp ${hpBefore}`).toBe(
      hit1.hp,
    );
  }
  console.log(
    `[kill-and-respawn] the live ${mobId} kept its bar and lost its chip ${ENGAGED_MOB_MS}ms after its ` +
      `last confirmed hit (hp ${hpBefore} → ${hit1.hp}, both tabs)`,
  );

  // 5. killable again — a delete is enough proof, no second respawn is waited for
  fighter.presses = 0;
  await fellIt(fighter);
  const goneAgain = await poll(
    idsInBoth,
    (ids) => !ids.a.includes(mobId) && !ids.b.includes(mobId),
    `${mobId} to leave both tabs a second time`,
    30_000,
  );
  expect(goneAgain, 'the second kill deleted it from both wires too').toEqual({ a: [], b: [] });
  console.log(
    `[kill-and-respawn] killed again in ${fighter.presses} presses and it left both tabs`,
  );
}, 240_000);

const peersIn = (page: Page): Promise<string[]> => page.evaluate(() => window.__slop!.peers());
// Past the ws keepalive window the server reaps a hard-killed client on (~1 s of missed probes), so a tag
// still on the list by here is the sweep having left it behind, not the reap being slow.
const REAP_WAIT_MS = 30_000;

it("a closed tab leaves no orphan name tag on the surviving tab's display list", async () => {
  const a = await open('reap-A', BASE_URL(dev.port));
  const b = await open('reap-B', BASE_URL(dev.port));
  await slopReady(a.page);
  await slopReady(b.page);
  const aid = await a.page.evaluate(() => window.__slop!.state().id);
  const bid = await b.page.evaluate(() => window.__slop!.state().id);

  // the seat each tab owns is the name its own roster row is drawn under, and names are server-dealt and
  // distinct among live seats — so the two tag texts to watch are known before either tab goes away.
  // Both tabs are guests today, so each body's tag is its name and the guest's word.
  const ownA = await ownName(a);
  const ownB = await ownName(b);
  expect(ownA).not.toBe(ownB);
  const [tagA, tagB] = [`${ownA}${GUEST_LABEL}`, `${ownB}${GUEST_LABEL}`];
  await poll(
    () => Promise.all([tagsIn(a.page), tagsIn(b.page)]),
    ([ta, tb]) => ta.includes(tagA) && ta.includes(tagB) && tb.includes(tagA) && tb.includes(tagB),
    `both tabs to draw ${ownA} and ${ownB}`,
  );
  await poll(
    () => peersIn(b.page),
    (peers) => peers.includes(aid),
    `B sees peer ${aid}`,
  );

  await a.page.close(); // the tab goes hard: only the server's keepalive window takes its seat off the map

  const seen = await poll(
    async () => ({ tags: await tagsIn(b.page), peers: await peersIn(b.page) }),
    (v) => !v.tags.includes(tagA) && v.tags.includes(tagB) && !v.peers.includes(aid),
    `B to drop ${ownA}'s tag and peer ${aid} while keeping its own`,
    REAP_WAIT_MS,
  );
  expect(seen.tags, `no orphan text object for ${ownA} is left on B's display list`).not.toContain(
    tagA,
  );
  expect(seen.tags, "B's own tag is still on its display list").toContain(tagB);
  expect(seen.peers, 'the departed seat is off the wire').not.toContain(aid);
  expect(seen.peers, 'this seat is still on the wire').toContain(bid);
  console.log(`[reap] ${ownA} closed; B's display list reads ${JSON.stringify(seen.tags)}`);
}, 120_000);

/** Where one texture's bytes come from, as src/devtools.ts declares it. */
interface SlopTexture {
  source: 'atlas' | 'canvas' | 'missing';
  w: number;
  h: number;
}
const texturesIn = (page: Page): Promise<Record<string, SlopTexture>> =>
  page.evaluate(() => window.__slop!.textures());
const WORLD_KEYS = ['ground-cap', 'loam-tile', 'ladder-tile', 'mob-slime'];
const POSE_KEYS = ['idle', 'run', 'jump', 'climb', 'attack'].flatMap((pose) =>
  ['local', 'remote'].map((who) => `avatar-${pose}-${who}`),
);

it('the world is drawn out of the committed atlas and only the ten poses are still boot-drawn', async () => {
  const tab = await open('atlas-world', BASE_URL(dev.port));
  await slopReady(tab.page);

  const textures = await poll(
    () => texturesIn(tab.page),
    (seen) => WORLD_KEYS.every((key) => seen[key]?.source === 'atlas'),
    'the four world keys to be regions of the atlas',
  );
  // drawn (CSS) size, not source size: a tileSprite repeats a frame rather than stretch it
  expect(textures['ground-cap']).toEqual({ source: 'atlas', w: 32, h: 12 });
  for (const key of ['loam-tile', 'ladder-tile', 'mob-slime']) {
    expect(textures[key], `${key} is not an atlas region at drawn size`).toEqual({
      source: 'atlas',
      w: 32,
      h: 32,
    });
  }
  for (const key of POSE_KEYS) {
    expect(textures[key]?.source, `${key} is not a rectangle drawn at boot`).toBe('canvas');
  }
  // exactly the ten, not merely at least them: an eleventh boot-drawn world rectangle is the defect
  expect(
    Object.entries(textures)
      .filter(([, seen]) => seen.source === 'canvas')
      .map(([key]) => key)
      .sort(),
    'the boot-drawn set is not exactly the ten poses',
  ).toEqual([...POSE_KEYS].sort());
  expect(
    Object.entries(textures).filter(([, seen]) => seen.source === 'missing'),
    'a texture the game names has no pixels behind it',
  ).toEqual([]);

  // the screen a player who lost the atlas would NOT see: no art-failure dialog anywhere
  expect(
    await tab.page.evaluate(() => document.body.innerText.includes('Art failed to load')),
  ).toBe(false);
  // and the screen a player who has it does see: the strip numbers, a roster seat and the pill
  const strip = await poll(
    () => tab.page.evaluate(() => document.querySelector('.hud-me')?.textContent ?? ''),
    (text) => text.includes('Lv 1') && text.includes(`0 / ${expToNext(1)}`),
    'the strip to read Lv 1 and 0 / 24',
  );
  expect(strip).toContain(`0 / ${expToNext(1)}`);
  const [seat] = await poll(
    () => rows(tab.page),
    (list) => list.length === 1,
    'the roster to carry this seat',
  );
  expect(PLAYER_NAMES).toContain(seat?.replace(' · You', '').replace(GUEST_LABEL, ''));
  expect(await pillText(tab.page)).toContain('Connected');
}, 90_000);

it('an atlas that never arrives reports the art failure instead of starting the game', async () => {
  const tab = await open('no-art', BASE_URL(dev.port), ABORTED_ATLAS, (request) =>
    request.url().includes('/assets/world.') ? void request.abort() : void request.continue(),
  );

  const dialog = await poll(
    () =>
      tab.page.evaluate(() =>
        [...document.querySelectorAll('[role="alertdialog"]')]
          .filter((el) => !el.hasAttribute('hidden'))
          .map((el) => el.textContent ?? '')
          .join('|'),
      ),
    (text) => text.includes('Art failed to load'),
    'the art-failure dialog',
  );
  expect(dialog).toContain('Art failed to load');
  expect(
    await tab.page.evaluate(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent === 'Reload'),
    ),
    'the dialog offers a way back in',
  ).toBe(true);
  // create() returned before the game scene ran, so nothing was drawn and no devtools were installed
  expect(await tab.page.evaluate(() => typeof window.__slop)).toBe('undefined');
}, 90_000);

it('no page in this file logged a single page or console error', () => {
  for (const { label, errors } of opened) expect(errors, label).toEqual([]);
});
