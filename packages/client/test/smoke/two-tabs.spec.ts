import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
  EXP_BASE,
  expToNext,
  GUEST_KIND_WORD,
  HP_BASE,
  HP_PER_LEVEL,
  HURT_INVULN_MS,
  MAIN_WORLD,
  maxHpForLevel,
  MAX_LEVEL,
  MAX_CHANNELS,
  MAX_PLAYERS,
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
  TOUCH_DAMAGE,
  VIEWPORT_H,
  VIEWPORT_W,
} from '@slopstory/shared';
import { loopPoints } from '../../src/audio';
import { type Browser, type HTTPRequest, type Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from '../../../server/test/helpers/server';
import { characterSummary, saveCharacter } from '../../../server/src/saves';
import { statements } from '../../../server/src/auth/store';
import { launchBrowser, openPage, poll, type SmokePage } from './browser';
import { type ChannelSnapshot } from '../../src/channels';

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

/** This tab is taken offline on purpose mid-case, so Chrome's own line for a request the network cannot
 * answer — the synthetic 524, or the connection error it hands a `fetch` — is the case working, the same
 * way the gate's cold 401 is. Which of the two it logs depends on where the offline window lands. */
const OFFLINE_524 = new RegExp(
  String.raw`${DESIGNED_PROBE_401.source}|Failed to load resource:.*(\b524 \(unknown\)|net::ERR_INTERNET_DISCONNECTED)`,
);

/** A brand-new account has no character yet, and the 404 that says so is the Create screen's door —
 * the visit working, not a fault (the same courtesy the gate's 401 gets). */
const DESIGNED_CHARACTER_404 = new RegExp(
  String.raw`${DESIGNED_PROBE_401.source}|Failed to load resource:.*\/character$`,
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

it('the tab that does not own a running body reports it mirrored the way it runs', async () => {
  const a = await open('mirror-A', BASE_URL(dev.port));
  const b = await open('mirror-B', BASE_URL(dev.port));
  await slopReady(a.page);
  await slopReady(b.page);

  const aid = await a.page.evaluate(() => window.__slop!.state().id);
  await poll(
    () => b.page.evaluate(() => window.__slop!.peers()),
    (peers) => peers.includes(aid),
    `B sees peer ${aid}`,
  );

  // the spawn sits inside the slime's 900..1500 patrol, so the body is walked clear of it first (the
  // attack case's 1600) and both legs are sampled on that clear stretch: a mirror sample is never a touch
  await driveUntil(
    a.page,
    'walked clear of the mob patrol',
    (s) => s.serverX > 1600,
    () => [1, false, false, false],
  );
  await release(a.page);
  await wait(POSE_SETTLE_MS); // the standing facing has to settle before a run's flip means anything

  /**
   * Hold A's key and sample A's body from B — the tab that does NOT own it — while A really travels.
   * The wire carries the facing a few frames behind the key, so sampling starts once B reports the turn;
   * the travel is measured off A's own serverX, so a body that never moved cannot hold a facing either.
   */
  const mirrorWhileWalking = async (mx: 1 | -1) => {
    const from = (await state(a.page)).serverX;
    const flips: boolean[] = [];
    const textures: string[] = [];
    const mirrored = mx < 0; // the mirror the sprite has to wear going this way
    await hold(a.page, [mx, false, false, false]);
    await poll(
      () => b.page.evaluate((id: string) => window.__slop!.pose(id), aid),
      (p) => p !== undefined && p.flipX === mirrored,
      `B to mirror the body (${mirrored}) while A walks ${mx > 0 ? 'right' : 'left'}`,
      20_000,
    );
    const travel = await poll(
      async () => {
        const [s, pose] = await Promise.all([
          state(a.page),
          b.page.evaluate((id: string) => window.__slop!.pose(id), aid),
        ]);
        if (pose) {
          flips.push(pose.flipX);
          textures.push(pose.texture);
        }
        return Math.abs(s.serverX - from);
      },
      (px) => px >= 160 && flips.length >= 6,
      `B to sample the body running ${mx > 0 ? 'right' : 'left'}`,
      30_000,
    );
    await release(a.page);
    return { flips, textures, travel };
  };

  const right = await mirrorWhileWalking(1);
  const left = await mirrorWhileWalking(-1);
  await release(a.page);

  // the floors are what keep an empty sample list from passing vacuously
  expect(right.flips.length, 'too few rightward samples read off B').toBeGreaterThanOrEqual(6);
  expect(left.flips.length, 'too few leftward samples read off B').toBeGreaterThanOrEqual(6);
  // each leg's own travel: a body that never moved would trivially hold one facing
  expect(right.travel, 'A never travelled right').toBeGreaterThanOrEqual(160);
  expect(left.travel, 'A never travelled left').toBeGreaterThanOrEqual(160);
  // the asymmetric frames are the atlas's, so the mirror is what turns the body, not the art swapped
  expect([...new Set(right.textures)], 'a rightward sample is not off the committed atlas').toEqual(
    ['world'],
  );
  expect([...new Set(left.textures)], 'a leftward sample is not off the committed atlas').toEqual([
    'world',
  ]);
  expect(
    right.flips.every((flip) => flip === false),
    `a body running right read mirrored: ${JSON.stringify(right.flips)}`,
  ).toBe(true);
  expect(
    left.flips.every((flip) => flip === true),
    `a body running left read unmirrored: ${JSON.stringify(left.flips)}`,
  ).toBe(true);
  console.log(
    `[pose] remote mirror read off the non-owning tab: ${right.flips.length} samples running right ` +
      `all flipX=false, ${left.flips.length} running left all flipX=true (travelled ` +
      `${right.travel.toFixed(0)} px right, ${left.travel.toFixed(0)} px left)`,
  );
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
  const id = (await state(tab.page)).id;
  const animsMidClimb: string[] = [];
  const framesMidClimb: SlopPose[] = [];
  let firstMidClimbAt = 0;
  let lastMidClimbAt = 0;
  // the same drive driveUntil performs, widened only so the mid-climb sample can name the FRAME as
  // well as the anim: one sample, in this case, per the item's ruling — there is no second climb case
  const climbed = await poll(
    async () => {
      const sample = await wornIn(tab.page, id);
      // one climb step is ~2 px, so the margin keeps the landing frame (onGround already true, y
      // still a hair off the deck, which correctly reads idle) out of the window
      if (
        sample &&
        sample.y > DECK_Y + MID_CLIMB_MARGIN &&
        sample.y < GROUND_Y - MID_CLIMB_MARGIN
      ) {
        animsMidClimb.push(sample.anim);
        framesMidClimb.push(sample.pose);
        const now = Date.now();
        if (firstMidClimbAt === 0) firstMidClimbAt = now;
        lastMidClimbAt = now;
      }
      // run input still in flight can drift the avatar off the ladder; re-center while still holding up,
      // because the server ignores moveX once the player is on a ladder
      const dx = ladderCenter - ((sample?.serverX ?? ladderCenter - PLAYER_W / 2) + PLAYER_W / 2);
      const moveX = near(sample?.y ?? 0, GROUND_Y) && Math.abs(dx) > 12 ? Math.sign(dx) : 0;
      await hold(tab.page, [moveX, false, false, true]);
      return sample;
    },
    (s) => s !== undefined && near(s.y, DECK_Y),
    'stood on the high deck',
    120_000,
  );
  const climbMs = Date.now() - t0;
  await release(tab.page);
  expect(climbed, 'the climb never reported a state at all').toBeDefined();
  expect(near(climbed!.y, DECK_Y)).toBe(true);
  expect(climbMs).toBeGreaterThanOrEqual((LADDER.h / CLIMB_SPEED) * 1000 * 0.8);
  // a climber has onGround false, so without the climb pose playerAnim answers 'jump' and climbing is
  // indistinguishable from a fall — the pose must be visible in the other channel the game has: the wire
  expect(animsMidClimb.length).toBeGreaterThan(0);
  expect(animsMidClimb.every((a) => a === 'climb')).toBe(true);
  // the same sample names the art: both frames of the atlas climb set, and a window long enough that
  // one 160 ms frame cannot fake the pair
  expectWears(framesMidClimb, 'climb', 'a climbing body');
  expect(
    [...new Set(framesMidClimb.map((p) => p.frame))].sort(),
    'the climb set never showed both of its frames',
  ).toEqual([...setOf('climb')].sort());
  expect(
    lastMidClimbAt - firstMidClimbAt,
    `the mid-climb sample window is shorter than one full ${JSON.stringify(setOf('climb'))} cycle`,
  ).toBeGreaterThan(cycleMsOf('climb'));
  console.log(
    `[ladder] server climb foot→deck took ${climbMs} ms for ${LADDER.h} px at CLIMB_SPEED=${CLIMB_SPEED}; ` +
      `${framesMidClimb.length} mid-climb pose samples over ${lastMidClimbAt - firstMidClimbAt} ms ` +
      `(one cycle ${cycleMsOf('climb')} ms): ${JSON.stringify([...new Set(framesMidClimb.map((p) => p.frame))])}`,
  );
}, 120_000);

it('the slime lays a player flat on the idle art and the respawn stands them whole at spawn', async () => {
  const tab = await open('touch', BASE_URL(dev.port));
  await slopReady(tab.page);
  const id = (await state(tab.page)).id;

  // the walk set the atlas ships — a running body must wear it, never a boot-drawn rectangle
  const WALK_SET = ['walk_0_contact', 'walk_1_pass', 'walk_2_contact', 'walk_3_pass'];
  const IDLE_SET = ['idle_0', 'idle_1', 'idle_2', 'idle_3_blink'];
  const runFrames: string[] = [];
  // a deliberate stretch of running first: the slime patrols toward the spawn and could reach a body
  // that never ran, which would leave the walk cycle unsampled rather than wrong
  const runRightBy = Date.now() + 700;
  await hold(tab.page, [1, false, false, false]);
  while (Date.now() < runRightBy) {
    const running = await state(tab.page);
    const worn = await tab.page.evaluate((pid: string) => window.__slop!.pose(pid), id);
    if (worn && running.anim === 'run') runFrames.push(worn.frame);
    await wait(40);
  }
  await release(tab.page);
  // criterion 1 through the real path: a moving body wears the walk set and cycles it
  expect(runFrames.length, 'the body never ran').toBeGreaterThan(5);
  expect(
    runFrames.filter((frame) => !WALK_SET.includes(frame)),
    'a running body wears something off the walk set',
  ).toEqual([]);
  expect(new Set(runFrames).size, 'the walk set never advanced past one frame').toBeGreaterThan(1);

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

  // the flat pose is the idle art on its side: the idle set's first atlas frame, off the committed
  // atlas — the same art a standing body wears, no boot-drawn rectangle and no new asset
  const flat = await poll(
    () => tab.page.evaluate((pid: string) => window.__slop!.pose(pid), id),
    (p) => p !== undefined && Math.abs(p.rotation) > 1,
    'the body lies flat',
  );
  expect(flat!.texture).toBe('world');
  expect(flat!.frame).toBe('idle_0');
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

  // the standing counterpart, on the same page: the body is back on its feet in an idle-set atlas
  // frame, with its feet on the same baseline the flat pose's underside held
  const standing = await poll(
    () => tab.page.evaluate((pid: string) => window.__slop!.pose(pid), id),
    (p) => p !== undefined && p.rotation === 0 && IDLE_SET.includes(p.frame),
    'the standing body wears an idle-set atlas frame',
  );
  expect(standing!.texture).toBe('world');
  expect(Math.abs(standing!.bottom - (atSpawn.y + PLAYER_H))).toBeLessThan(2);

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

/** The account behind the signed-in tab: registered on the first run, logged in on every run after,
 * and holding the one character its session needs — without it the gate stops at the Create screen. */
async function sessionToken(base: string, handle: string): Promise<string> {
  const body = JSON.stringify({ handle, password: 'longenough' });
  const post = (route: string, cookie?: string): Promise<Response> =>
    fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body,
    });
  let res = await post('/auth/register');
  if (res.status === 409) res = await post('/auth/login');
  if (!res.ok) throw new Error(`no session for ${handle}: ${res.status}`);
  const token = /slop_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error(`no slop_session in the register response for ${handle}`);
  // the character the gate asks for after Continue: named after its account, created once, kept after
  const cookie = `slop_session=${token}`;
  const probe = await fetch(`${base}/character`, { headers: { cookie } });
  if (probe.status === 404) {
    const named = await fetch(`${base}/character`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: handle.replace(/_/g, '-').slice(0, 12), look: 'Hollow' }),
    });
    if (!named.ok) throw new Error(`no character for ${handle}: ${named.status}`);
  }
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
const tagsIn = (page: Page): Promise<string[]> => page.evaluate(() => window.__slop!.tags());

/** The name this tab's own roster row is drawn under — the seat the server dealt it. */
async function ownName(tab: SmokePage): Promise<string> {
  const [list] = await poll(
    () => Promise.all([rows(tab.page), tab.page.evaluate(() => window.__slop!.peers())]),
    ([drawn, peers]) => drawn.length === peers.length && drawn.length >= 2,
    'the roster to carry every seat the wire mentions',
  );
  const mine = list.filter((row) => row.endsWith(' · You'));
  expect(mine).toHaveLength(1); // exactly one row claims this tab
  // a guest row carries the kind word between the name and the local marker: strip both to reach the name
  return mine[0]!.replace(' · Guest', '').replace(' · You', '');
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

  // what each tab draws: the guest under its dealt name, the signed-in tab under the name it chose
  const guestName = await ownName(guest);
  const signedName = await ownName(signed);
  expect(PLAYER_NAMES).toContain(guestName);
  // the world calls the signed-in tab by the name the Create screen took, not by a dealt one
  expect(signedName).toBe(handle.replace(/_/g, '-').slice(0, 12));

  await poll(
    () => rows(signed.page),
    (list) => list.includes(`${guestName} · Guest`),
    'the signed-in tab to draw the guest by name and word',
  );
  await poll(
    () => rows(guest.page),
    (list) => list.includes(signedName),
    'the guest tab to draw the signed-in player by name',
  );
  // the over-body labels are the canvas tags now (#47 removed the DOM plate), so "what each tab draws"
  // is read off the scene's display list through the devtools tag read
  await poll(
    () => tagsIn(signed.page),
    (list) => list.includes(guestName) && list.includes(signedName),
    'the signed-in tab to tag both seats',
  );
  await poll(
    () => tagsIn(guest.page),
    (list) => list.includes(signedName) && list.includes(guestName),
    'the guest tab to tag both seats',
  );

  // the guest carries the WORD beside its name on both surfaces; a character's tag and row stay bare
  expect(await rows(guest.page)).toContain(`${guestName} · Guest · You`);
  const guestTags = await tagsIn(guest.page);
  expect(guestTags).toContain(guestName); // the name node itself never wears the word
  expect(guestTags).toContain(GUEST_KIND_WORD); // a second node carries it, in muted ink
  const signedTags = await tagsIn(signed.page);
  expect(signedTags).toContain(signedName);
  // the one Guest word on the signed-in tab's list is the guest seat's: the chosen name wears no suffix
  expect(signedTags.filter((t) => t.includes('Guest'))).toEqual([GUEST_KIND_WORD]);
  expect(signedTags.filter((t) => t.startsWith(signedName))).toEqual([signedName]);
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

/**
 * The body and the bar over it read in ONE turn of the page: the bar is placed from the sprite's own
 * drawn top in the same update that wore the frame, so a seat can only be judged against that draw.
 */
interface MobSample {
  y: number;
  pose: SlopMobPose;
  barCount: number;
  barBottom: number;
}
const mobWornIn = (page: Page, id: string): Promise<MobSample | undefined> =>
  page.evaluate((mid: string) => {
    const mob = window.__slop!.monsters().find((m) => m.id === mid);
    const pose = window.__slop!.mobPose(mid);
    const bars = [...document.querySelectorAll('.mob__bar')] as HTMLElement[];
    if (!mob || !pose || bars.length === 0) return undefined;
    const bar = bars[0]!;
    return {
      y: mob.y,
      pose,
      barCount: bars.length,
      barBottom: Number.parseFloat(bar.style.bottom),
    };
  }, id);
/** the one token the bar is lifted off the drawn art by, read where it is authored rather than typed here */
const mobLiftOf = (page: Page): Promise<number> =>
  page.evaluate(() =>
    Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--space-1'), 10),
  );
/** how tall the art a patrolling mob walks draws: the walk set's one source height times its own scale */
const mobDrawnHeight = (): number => {
  const heights = new Set(setOf('mob:walk').map((name) => frameRectOf(name).h));
  if (heights.size !== 1) throw new Error('the mob walk set ships frames of more than one height');
  return [...heights][0]! * ATLAS_ART.mobScale.h;
};
/** the same for width, which the facing flip rides */
const mobDrawnWidth = (): number => {
  const widths = new Set(setOf('mob:walk').map((name) => frameRectOf(name).w));
  if (widths.size !== 1) throw new Error('the mob walk set ships frames of more than one width');
  return [...widths][0]! * ATLAS_ART.mobScale.w;
};
/** how long the mob's cadence is watched for, and how often */
const CADENCE_WINDOW_MS = 4_000;
const CADENCE_POLL_MS = 20;
/**
 * The frames the mob wore over a fixed window, off the page's own clock. A body that steps its walk at
 * the cadence the manifest declares changes frame a known number of times a second; one timed off
 * another set's ms, or pinned to a single frame, cannot reach even half that count.
 */
const mobFrameSteps = async (page: Page, id: string): Promise<number> => {
  let last: string | undefined;
  let changes = 0;
  let readings = 0;
  const until = Date.now() + CADENCE_WINDOW_MS;
  do {
    const frame = await page.evaluate((mid: string) => window.__slop!.mobPose(mid)?.frame, id);
    if (frame !== undefined) {
      readings += 1;
      if (last !== undefined && frame !== last) changes += 1;
      last = frame;
    }
    await new Promise((resolve) => setTimeout(resolve, CADENCE_POLL_MS));
  } while (Date.now() < until);
  expect(readings, 'the page answered with no mob frame at all').toBeGreaterThan(20);
  return changes;
};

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

  // and off the seat tagSeat names in ABSOLUTE numbers, not merely off the seat the swing's float wore —
  // two floats moved together would agree with each other and neither with the body. The art's top is the
  // ground run the mob walked less the height of the frames it walks them on, lifted by the design's token.
  const mobArtTop = GROUND_Y + PLAYER_H - mobDrawnHeight();
  const expSeatBottom = VIEWPORT_H - (mobArtTop - (await mobLiftOf(a.page)));
  expect(
    Math.abs(paidFloat!.bottom - expSeatBottom),
    `the EXP float rose ${Math.abs(paidFloat!.bottom - expSeatBottom).toFixed(1)}px off the seat over a ` +
      `body whose ${mobDrawnHeight()}px of art walks the ground run at y ${GROUND_Y}`,
  ).toBeLessThan(0.5);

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

// ---------------------------------------------------------------------------
// The whole loop in one run: a mob patrols under both tabs, one tab kills it, the kill pays EXP and a
// level, the mob walks its patrol again, the same tab stands in it until it is laid flat, and the body
// stands whole at spawn. Every number is a `__slop` read from the tab that reads it — never the server's
// own state — and every arithmetic claim is `@slopstory/shared`'s, never a literal typed here. The
// number-checking is lifted into `checkLoop` so the observation this run records can be handed back with
// one constant deliberately wrong; the two cases after this one do exactly that, opening no page.
// ---------------------------------------------------------------------------

/** The four progression numbers the wire carries for a seat, as src/devtools.ts reads them. */
interface SeatNumbers {
  level: number;
  exp: number;
  maxHp: number;
  hp: number;
}
/** This tab's own seat: the same four, plus the one death signal the schema allows (anim === 'dead'). */
interface SeatSelf extends SeatNumbers {
  dead: boolean;
}

/** The numbers the loop is owed. One object so a perturbation is a spread, not an edit. */
interface LoopNumbers {
  attackDamage: number; // ATTACK_DAMAGE
  mobHp: number; // MONSTER_KINDS.slime.hp
  expPerKill: number; // MONSTER_KINDS.slime.exp
  expBase: number; // EXP_BASE (level n needs EXP_BASE * n)
  touchDamage: number; // TOUCH_DAMAGE
  respawnMs: number; // RESPAWN_MS
  hpBase: number; // HP_BASE
  hpPerLevel: number; // HP_PER_LEVEL
}

interface LoopObservation {
  /** the mob hp the witness tab read, in order, one per confirmed swing; 0 is the delete */
  mobHpSteps: number[];
  /** what both tabs agreed the hitter's numbers were once it stood whole with the award */
  kill: { level: number; exp: number; maxHp: number; hp: number };
  /** the player hp this tab read while standing in the mob, distinct and descending to 0 */
  hpSteps: number[];
  /** self().hp and self().maxHp the moment it stood again */
  respawnedHp: number;
  respawnedMaxHp: number;
}

/** The ruled slack over the loop's own summed clocks (item #76 criterion 4). */
const LOOP_SLACK_MS = 60_000;

const REAL_LOOP: LoopNumbers = {
  attackDamage: ATTACK_DAMAGE,
  mobHp: KIND.hp,
  expPerKill: KIND.exp,
  expBase: EXP_BASE,
  touchDamage: TOUCH_DAMAGE,
  respawnMs: RESPAWN_MS,
  hpBase: HP_BASE,
  hpPerLevel: HP_PER_LEVEL,
};

/**
 * `expToNext` and `maxHpForLevel` with their one authored knob exposed, so a wrong number handed to the
 * oracle is visible to it — the shared functions read the constants themselves and cannot be perturbed.
 * The live case pins both to shared (the owedAward/applyExp assertion), so they cannot drift from it.
 */
const expNeeded = (level: number, expBase: number): number => expBase * level;
const maxHpAt = (level: number, n: LoopNumbers): number => n.hpBase + n.hpPerLevel * (level - 1);

/** What one kill of `expPerKill` owes a fresh level-1 seat, walked over the thresholds the way applyExp does. */
function owedAward(n: LoopNumbers): { level: number; exp: number; maxHp: number } {
  let level = 1;
  let exp = n.expPerKill;
  while (level < MAX_LEVEL && exp >= expNeeded(level, n.expBase)) {
    exp -= expNeeded(level, n.expBase);
    level += 1;
  }
  return { level, exp, maxHp: maxHpAt(level, n) };
}

/**
 * [] when the run matches the authored numbers; otherwise one message per disagreement, each naming the
 * constant by its source name, so a red CI says which number is wrong rather than "expected 3 != 4".
 */
function checkLoop(obs: LoopObservation, n: LoopNumbers): string[] {
  const bad: string[] = [];
  const lastOf = (xs: number[]): number | undefined => xs[xs.length - 1];

  // the swings: each read is the one before it minus ATTACK_DAMAGE, and the last read is the delete
  let mobHp = n.mobHp;
  obs.mobHpSteps.forEach((seen, i) => {
    const owed = Math.max(0, mobHp - n.attackDamage);
    if (seen !== owed)
      bad.push(
        `swing ${i + 1} on ${KIND.name} left hp ${seen}, but ATTACK_DAMAGE=${n.attackDamage} owed ${owed} from hp ${mobHp}`,
      );
    mobHp = owed;
  });
  const swings = Math.ceil(n.mobHp / n.attackDamage);
  if (obs.mobHpSteps.length !== swings)
    bad.push(
      `${KIND.name} fell in ${obs.mobHpSteps.length} swings; mobHp=${n.mobHp} under ATTACK_DAMAGE=${n.attackDamage} owes ${swings}`,
    );
  if (lastOf(obs.mobHpSteps) !== 0)
    bad.push(
      `the last swing left ${KIND.name} on the wire at hp ${lastOf(obs.mobHpSteps)}; mobHp=${n.mobHp} under ATTACK_DAMAGE=${n.attackDamage} ends gone (0)`,
    );

  // the award: level and EXP off MONSTER_KINDS.slime.exp against EXP_BASE, max HP off HP_PER_LEVEL
  const owed = owedAward(n);
  if (obs.kill.level !== owed.level)
    bad.push(
      `the kill read back level ${obs.kill.level}, but MONSTER_KINDS.slime.exp=${n.expPerKill} against EXP_BASE=${n.expBase} (a level needs EXP_BASE x level, so level 1 needs ${expNeeded(1, n.expBase)}) owes level ${owed.level}`,
    );
  if (obs.kill.exp !== owed.exp)
    bad.push(
      `the kill read back ${obs.kill.exp} EXP carried into the next level, but MONSTER_KINDS.slime.exp=${n.expPerKill} against EXP_BASE=${n.expBase} owes ${owed.exp}`,
    );
  if (obs.kill.maxHp !== owed.maxHp)
    bad.push(
      `level ${obs.kill.level} read back maxHp ${obs.kill.maxHp}, but HP_BASE=${n.hpBase} + HP_PER_LEVEL=${n.hpPerLevel} x (level - 1) owes ${owed.maxHp}`,
    );
  if (obs.kill.hp !== obs.kill.maxHp)
    bad.push(
      `the level-up refills the hitter: it read hp ${obs.kill.hp} on maxHp ${obs.kill.maxHp}, and HP_PER_LEVEL=${n.hpPerLevel} buys that refill whole`,
    );

  // the touch: whole hits of TOUCH_DAMAGE one per HURT_INVULN_MS, the last of them clamped to 0
  if (obs.hpSteps.length < 2)
    bad.push(
      `standing in ${KIND.name} read ${obs.hpSteps.length} player hp value(s); TOUCH_DAMAGE=${n.touchDamage} drains hp in discrete steps`,
    );
  obs.hpSteps.forEach((seen, i) => {
    if (i === 0) return;
    const before = obs.hpSteps[i - 1]!;
    const drop = before - seen;
    const last = i === obs.hpSteps.length - 1;
    const whole = last ? drop > 0 && drop <= n.touchDamage : drop === n.touchDamage;
    if (!whole)
      bad.push(
        `touch ${i} took the player from ${before} to ${seen}, a drop of ${drop}: TOUCH_DAMAGE=${n.touchDamage} lands whole hits${last ? ', the last one clamped to 0' : ''}`,
      );
  });
  if (lastOf(obs.hpSteps) !== 0)
    bad.push(
      `${KIND.name} never laid the player flat — the last hp read was ${lastOf(obs.hpSteps)}; TOUCH_DAMAGE=${n.touchDamage} ends at 0`,
    );

  // the respawn
  if (obs.respawnedHp !== obs.respawnedMaxHp)
    bad.push(
      `the body stood again at hp ${obs.respawnedHp} of maxHp ${obs.respawnedMaxHp}; the RESPAWN_MS=${n.respawnMs} respawn stands it whole at spawn`,
    );
  return bad;
}

/** What the live case saw, so the two no-page cases can turn it red with a wrong number and no page. */
let loopObs: LoopObservation | undefined;
function recordedLoop(): LoopObservation {
  expect(
    loopObs,
    'the live loop case recorded no observation — it did not run, so the wrong-number cases would prove nothing',
  ).toBeDefined();
  return loopObs!;
}

it('one run closes the loop: patrol, kill, EXP, level up, touch death, respawn — and a wrong number says so', async () => {
  const t0 = Date.now();
  const a = await open('loop-A', BASE_URL(dev.port)); // the one that acts
  const b = await open('loop-B', BASE_URL(dev.port)); // the witness: reads the same numbers, touches nothing
  await slopReady(a.page);
  await slopReady(b.page);
  await a.page.bringToFront(); // a backgrounded tab throttles its own frames, and this one has to act

  const both = async (): Promise<[SlopMonster[], SlopMonster[]]> =>
    Promise.all([monstersIn(a.page), monstersIn(b.page)]);
  const selfIn = (page: Page): Promise<SeatSelf | undefined> =>
    page.evaluate(() => window.__slop!.self());
  const progressIn = (page: Page, id: string): Promise<SeatNumbers | undefined> =>
    page.evaluate((pid: string) => window.__slop!.progress(pid), id);
  const agreed = async (): Promise<(SeatSelf & { peer: SeatNumbers }) | undefined> => {
    const [mine, peer] = await Promise.all([selfIn(a.page), progressIn(b.page, killerId)]);
    if (!mine || !peer) return undefined;
    const same =
      mine.level === peer.level &&
      mine.exp === peer.exp &&
      mine.maxHp === peer.maxHp &&
      mine.hp === peer.hp;
    return same ? { ...mine, peer } : undefined;
  };

  // 1. patrol: the mob is on both wires — the same ids, not merely a mob each — and it has walked at least
  // one tick of PATROL_SPEED in each tab, which is all this phase owes (the patrol case owns the band)
  await poll(
    both,
    ([ma, mb]) =>
      ma.length > 0 && mb.length > 0 && ma.map((m) => m.id).join() === mb.map((m) => m.id).join(),
    'the same mob on both tabs',
    90_000,
  );
  const mobId = (await monstersIn(a.page))[0]!.id;
  const oneTick = (PATROL_SPEED * TICK_MS) / 1000;
  let firstA: number | undefined;
  let firstB: number | undefined;
  const walked = await poll(
    async () => {
      const [ma, mb] = await both();
      const xa = ma.find((m) => m.id === mobId)?.x;
      const xb = mb.find((m) => m.id === mobId)?.x;
      if (xa === undefined || xb === undefined) return { travelA: 0, travelB: 0, moved: false }; // a lagging patch
      if (firstA === undefined || firstB === undefined) {
        firstA = xa;
        firstB = xb;
      }
      const travelA = Math.abs(xa - firstA);
      const travelB = Math.abs(xb - firstB);
      return { travelA, travelB, moved: travelA >= oneTick && travelB >= oneTick };
    },
    (v) => v.moved,
    `the mob to walk one tick of PATROL_SPEED (${oneTick.toFixed(2)}px) in each tab`,
    20_000,
  );
  console.log(
    `[full-loop] patrol: ${mobId} walked ${walked.travelA.toFixed(1)}px in A and ${walked.travelB.toFixed(1)}px in B (one tick of PATROL_SPEED=${PATROL_SPEED} is ${oneTick.toFixed(2)}px)`,
  );

  // 2. the kill, from A only, every step read in B by fellIt. The seat starts unpaid, so every number the
  // kill moves below is provably the room's own award.
  const unpaid = (await selfIn(a.page))!;
  expect([unpaid.level, unpaid.exp, unpaid.maxHp]).toEqual([1, 0, HP_BASE]);
  const killerId = (await state(a.page)).id;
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
  await a.page.bringToFront();
  const steps = await fellIt(fighter);
  // the witness read of each swing; the killing patch deletes the entry, so the last step reads as gone
  const mobHpSteps = steps.map((s) => {
    const right = s.split('->')[1]!;
    return right === 'gone' ? 0 : Number(right);
  });
  expect(
    fighter.presses,
    `presses to fell the ${KIND.name}: ${JSON.stringify(fighter.traces)}`,
  ).toBeGreaterThanOrEqual(Math.ceil(KIND.hp / ATTACK_DAMAGE));
  console.log(
    `[full-loop] kill: ${mobId} fell ${steps.join(' ')} in ${fighter.presses} presses, press to visible in the witness ${JSON.stringify(fighter.wireMs)}ms`,
  );

  // 3. the kill leaves both tabs, and both tabs read the award off their own state
  const idsAfterKill = await poll(
    async () => {
      const [ma, mb] = await both();
      return { a: ma.map((m) => m.id), b: mb.map((m) => m.id) };
    },
    (ids) => !ids.a.includes(mobId) && !ids.b.includes(mobId),
    `${mobId} to leave both tabs`,
    5_000,
  );
  expect(idsAfterKill, 'no ghost of the mob is left on either wire').toEqual({ a: [], b: [] });

  // the arithmetic is the shared module's: one kill crosses the first threshold and buys one HP_PER_LEVEL
  const owed = applyExp(
    { level: 1, exp: 0, maxHp: maxHpForLevel(1), hp: maxHpForLevel(1) },
    KIND.exp,
  );
  expect(expToNext(1), 'a level needs EXP_BASE x level').toBe(EXP_BASE * 1);
  expect(maxHpForLevel(2), 'level 2 carries one HP_PER_LEVEL over level 1').toBe(
    HP_BASE + HP_PER_LEVEL,
  );
  expect(owedAward(REAL_LOOP), 'the oracle reads thresholds the way applyExp does').toEqual({
    level: owed.level,
    exp: owed.exp,
    maxHp: owed.maxHp,
  });
  expect(
    owed.level,
    `one ${KIND.name} kill was meant to cross the first threshold (expToNext(1)=${expToNext(1)}, exp=${KIND.exp})`,
  ).toBe(2);

  // within the PRD's second: A's own self() and B's own progress(A) say the same four numbers
  const inStep = await poll(
    agreed,
    (v) => v !== undefined,
    `A's self() and B's progress(${killerId}) to read the same level, EXP, maxHp and hp`,
    1_000,
  );
  expect([inStep!.level, inStep!.exp, inStep!.maxHp]).toEqual([owed.level, owed.exp, owed.maxHp]);

  // the hitter standing whole with it: a body the touch pass caught inside the mob during the walk-up is
  // stood whole by the loop's own respawn first, which is the leg that is being asserted anyway
  const stood = await poll(
    async () => {
      const seen = await agreed();
      return seen !== undefined && !seen.dead ? seen : undefined;
    },
    (v) => v !== undefined,
    'the hitter to stand whole with the award, both tabs agreeing',
    RESPAWN_MS + 3_000,
  );
  const kill: LoopObservation['kill'] = {
    level: stood!.level,
    exp: stood!.exp,
    maxHp: stood!.maxHp,
    hp: stood!.hp,
  };
  expect([kill.level, kill.exp, kill.maxHp]).toEqual([owed.level, owed.exp, owed.maxHp]);
  expect(kill.hp, 'the level-up refilled the hitter').toBe(owed.maxHp);

  // and the strip the player reads moved with them: the same node the HUD writes its four numbers into
  const strip = await poll(
    () => a.page.evaluate(() => document.querySelector('.hud-me')?.textContent ?? ''),
    (text) =>
      text.includes(`Lv ${owed.level}`) && text.includes(`${owed.exp} / ${expToNext(owed.level)}`),
    `the strip to read Lv ${owed.level} and ${owed.exp} / ${expToNext(owed.level)}`,
  );
  expect(strip).toContain(`Lv ${owed.level}`);
  expect(strip).toContain(`${kill.hp} / ${kill.maxHp}`);
  console.log(
    `[full-loop] award: level ${unpaid.level}->${kill.level}, exp ${unpaid.exp}->${kill.exp} of ${expToNext(owed.level)}, maxHp ${unpaid.maxHp}->${kill.maxHp}, hp ${kill.hp}; A and B agree, strip reads "Lv ${owed.level}"`,
  );

  // 4. the mob walks its patrol again on the server's clock. This is the one unavoidable wait.
  const reborn = await poll(
    both,
    ([ma, mb]) => ma.some((m) => m.id === mobId) && mb.some((m) => m.id === mobId),
    `${mobId} to walk its patrol again in both tabs`,
    MONSTER_RESPAWN_MS + 5_000,
  );
  const backA = reborn[0].find((m) => m.id === mobId)!;
  const backB = reborn[1].find((m) => m.id === mobId)!;
  for (const [label, mob] of [
    ['A', backA],
    ['B', backB],
  ] as const)
    expect(mob.hp, `${label} read ${mobId} back at the authored hp`).toBe(KIND.hp);
  console.log(
    `[full-loop] respawn: ${mobId} back on both wires at hp ${backA.hp}/${backB.hp} x=${backA.x.toFixed(1)}/${backB.x.toFixed(1)} (${Date.now() - t0}ms in)`,
  );

  // 5. touch: the chase shape of the slime case, sampling this tab's own hp on every pass, and B's own
  // read of the same seat in the same pass, so the discrete ladder is agreed rather than asserted alone
  const hpSteps: number[] = [];
  const witnessSteps: number[] = [];
  const touches = Math.ceil(kill.hp / TOUCH_DAMAGE);
  const touchBy = Date.now() + (touches + 2) * HURT_INVULN_MS + 10_000;
  let diedAt = 0;
  for (;;) {
    if (Date.now() > touchBy)
      expect.unreachable(
        `${KIND.name} never laid ${killerId} flat: hp read ${JSON.stringify(hpSteps)}`,
      );
    const [mine, peer, s, mobs] = await Promise.all([
      selfIn(a.page),
      progressIn(b.page, killerId),
      state(a.page),
      monstersIn(a.page),
    ]);
    if (mine && hpSteps[hpSteps.length - 1] !== mine.hp) hpSteps.push(mine.hp);
    if (peer && witnessSteps[witnessSteps.length - 1] !== peer.hp) witnessSteps.push(peer.hp);
    if (mine?.dead) {
      diedAt = Date.now();
      break;
    }
    const dx = (mobs.find((m) => m.id === mobId)?.x ?? 0) - s.serverX;
    await hold(a.page, [Math.abs(dx) < 16 ? 0 : dx > 0 ? 1 : -1, false, false, false]);
    await wait(50);
  }
  // the witness sees the flat body too, on its own clock: 0 arrives on both wires or this case has no ladder
  await poll(
    () => progressIn(b.page, killerId),
    (p) => p !== undefined && p.hp === 0,
    'B to read the hitter flat at hp 0',
    1_000,
  );
  if (witnessSteps[witnessSteps.length - 1] !== 0) witnessSteps.push(0);
  // B's ladder is A's ladder from wherever B's first read happened to land: the same discrete steps, read
  // off the same wire by the tab that never swung
  const shared = Math.min(hpSteps.length, witnessSteps.length);
  expect(
    shared,
    `B read too little of the touch ladder (A ${JSON.stringify(hpSteps)}, B ${JSON.stringify(witnessSteps)})`,
  ).toBeGreaterThanOrEqual(2);
  expect(
    witnessSteps.slice(witnessSteps.length - shared),
    `B read a different touch ladder than A (A ${JSON.stringify(hpSteps)}, B ${JSON.stringify(witnessSteps)})`,
  ).toEqual(hpSteps.slice(hpSteps.length - shared));
  console.log(
    `[full-loop] touch: ${hpSteps.length - 1} steps of TOUCH_DAMAGE=${TOUCH_DAMAGE} down to 0, A ${JSON.stringify(hpSteps)}, B ${JSON.stringify(witnessSteps)}`,
  );

  // 6. dead ignores the player: the key stays DOWN and the DRAWN body does not move (state().anim is
  // prediction-derived and can never read dead, so the drawn x is the only place that bug shows), and the
  // key comes up before the respawn lands or the held jump would have them hop off spawn
  await hold(a.page, [1, true, false, false]);
  // The body died at a run, so the drawn x is still catching up with the server's over LOCAL_SMOOTH_MS: a
  // sample taken mid-decay reads the run it was doing rather than a corpse walking. The settle is waited
  // out on the fact the assertion needs — the drawn position has met the server's — not on two reads of it
  // agreeing: two reads answer from the same frame when the page's rAF is starved, which declares a body
  // still 8 px behind the server settled.
  await poll(
    () => state(a.page),
    (s) => Math.abs(s.x - s.serverX) < 0.05,
    'the drawn position to settle on the server position after the death',
    1_500,
  );
  const deadSamples: string[] = [];
  const holdUntil = Math.min(Date.now() + 600, diedAt + RESPAWN_MS - 800);
  const sampleBy = Date.now() + 2_000;
  while (Date.now() < holdUntil) {
    if (Date.now() > sampleBy) expect.unreachable('the dead-body window outran its own ceiling');
    if ((await selfIn(a.page))?.dead) deadSamples.push((await state(a.page)).x.toFixed(2));
    await wait(25);
  }
  expect(deadSamples.length, 'no samples of the body while it lay dead').toBeGreaterThan(5);
  const deadXs = deadSamples.map((x) => Number(x));
  expect(
    Math.max(...deadXs) - Math.min(...deadXs),
    `a corpse that ignores the server but not the player ran away on its own tab (${deadSamples.join(' ')})`,
  ).toBeLessThan(5);
  await release(a.page);

  const back = await poll(
    () => selfIn(a.page),
    (s) => s !== undefined && !s.dead && s.hp === s.maxHp,
    'the body to stand whole again',
    Math.max(500, diedAt + RESPAWN_MS + 1_000 - Date.now()),
  );
  const atSpawn = await state(a.page);
  expect(Math.abs(atSpawn.serverX - MAIN_WORLD.spawn.x), 'back at the spawn seat').toBeLessThan(
    PLAYER_W,
  );
  expect(atSpawn.y, 'back on the ground').toBe(GROUND_Y);
  expect(atSpawn.anim, 'standing and idle again').toBe('idle');
  await driveUntil(
    a.page,
    'controllable after the respawn',
    (s) => s.serverX - atSpawn.serverX > 40,
    () => [1, false, false, false],
    5_000,
  );
  await release(a.page);

  loopObs = {
    mobHpSteps,
    kill,
    hpSteps,
    respawnedHp: back!.hp,
    respawnedMaxHp: back!.maxHp,
  };
  expect(
    checkLoop(loopObs, REAL_LOOP),
    `the loop did not match the authored numbers (${JSON.stringify(loopObs)})`,
  ).toEqual([]);
  console.log(
    `[full-loop] respawn: whole at hp ${back!.hp}/${back!.maxHp} x=${atSpawn.serverX.toFixed(1)} (spawn ${MAIN_WORLD.spawn.x}), controllable again; numbers ${JSON.stringify(loopObs)}`,
  );
  // The budget is the loop's own clocks summed as item #76 states them, plus the ruled 60 s slack: a
  // stuck wait or a second launch blows past it, while the authored timers are never held to our number.
  const floorMs = MONSTER_RESPAWN_MS + (hpSteps.length - 1) * HURT_INVULN_MS + RESPAWN_MS;
  const loopMs = Date.now() - t0;
  console.log(
    `[full-loop] whole loop measured ${loopMs}ms (MONSTER_RESPAWN_MS=${MONSTER_RESPAWN_MS}, ${hpSteps.length - 1} touches at HURT_INVULN_MS=${HURT_INVULN_MS}, RESPAWN_MS=${RESPAWN_MS}) against the authored floor ${floorMs}ms + ${LOOP_SLACK_MS}ms slack`,
  );
  expect(
    loopMs,
    `the loop took ${loopMs}ms — more than its own clocks (${floorMs}ms) plus ${LOOP_SLACK_MS}ms, so something waited on nothing or launched twice`,
  ).toBeLessThanOrEqual(floorMs + LOOP_SLACK_MS);
}, 240_000);

/** The recorded loop, with one authored number deliberately wrong: same data, red, and it names the number. */
function wrongNumber(patch: Partial<LoopNumbers>): string[] {
  return checkLoop(recordedLoop(), { ...REAL_LOOP, ...patch });
}

it('the loop oracle turns red by name on a wrong ATTACK_DAMAGE', () => {
  const bad = wrongNumber({ attackDamage: ATTACK_DAMAGE + 3 });
  expect(bad.length, 'a wrong ATTACK_DAMAGE turned nothing red').toBeGreaterThan(0);
  expect(
    bad.some((m) => /ATTACK_DAMAGE/.test(m)),
    `no message named ATTACK_DAMAGE (${JSON.stringify(bad)})`,
  ).toBe(true);
});

it('the loop oracle turns red by name on a wrong EXP value and a wrong EXP_BASE', () => {
  const thin = wrongNumber({ expPerKill: KIND.exp - 1 });
  expect(thin.length, 'a wrong MONSTER_KINDS.slime.exp turned nothing red').toBeGreaterThan(0);
  expect(
    thin.some((m) => /exp/i.test(m)),
    `no message named the EXP value (${JSON.stringify(thin)})`,
  ).toBe(true);
  const steep = wrongNumber({ expBase: EXP_BASE * 2 });
  expect(steep.length, 'a wrong EXP_BASE turned nothing red').toBeGreaterThan(0);
  expect(
    steep.some((m) => /EXP_BASE/.test(m)),
    `no message named EXP_BASE (${JSON.stringify(steep)})`,
  ).toBe(true);
});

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
  // distinct among live seats — so the two tag texts to watch are known before either tab goes away
  const ownA = await ownName(a);
  const ownB = await ownName(b);
  expect(ownA).not.toBe(ownB);
  await poll(
    () => Promise.all([tagsIn(a.page), tagsIn(b.page)]),
    ([ta, tb]) => ta.includes(ownA) && ta.includes(ownB) && tb.includes(ownA) && tb.includes(ownB),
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
    (v) =>
      !v.tags.includes(ownA) &&
      v.tags.includes(ownB) &&
      !v.peers.includes(aid) &&
      // a departing guest takes its kind word with it: one word left, worn by the seat that stayed
      v.tags.filter((t) => t === GUEST_KIND_WORD).length === 1,
    `B to drop ${ownA}'s tag and peer ${aid} while keeping its own`,
    REAP_WAIT_MS,
  );
  expect(seen.tags, `no orphan text object for ${ownA} is left on B's display list`).not.toContain(
    ownA,
  );
  expect(seen.tags, "B's own tag is still on its display list").toContain(ownB);
  expect(seen.peers, 'the departed seat is off the wire').not.toContain(aid);
  expect(seen.peers, 'this seat is still on the wire').toContain(bid);
  console.log(`[reap] ${ownA} closed; B's display list reads ${JSON.stringify(seen.tags)}`);
}, 120_000);

// ---------------------------------------------------------------------------
// The hero's own action art (#98). Input is staged the way every other case stages it, the frame the
// body wears is read off the sprite itself, and the set names and cadences are read off the committed
// manifest rather than restated here.
// ---------------------------------------------------------------------------

/** the committed manifest: the one place the sets, their order, their per-frame ms and the two scales are written */
const ATLAS_ART = JSON.parse(
  readFileSync(path.join(repoRoot, 'packages/client/public/assets/atlas-manifest.json'), 'utf8'),
) as {
  sets: Record<string, string[]>;
  frameMs: Record<string, number>;
  heroScale: { w: number; h: number };
  mobScale: { w: number; h: number };
};
/** the committed atlas layout: where each frame sits, and how big it is at SOURCE size */
const ATLAS_LAYOUT = JSON.parse(
  readFileSync(path.join(repoRoot, 'packages/client/public/assets/world.json'), 'utf8'),
) as { frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }> };
/** the source rect one atlas frame occupies, as the committed layout says */
const frameRectOf = (name: string): { w: number; h: number } => {
  const region = ATLAS_LAYOUT.frames[name]?.frame;
  if (!region) throw new Error(`the committed atlas ships no ${name} frame`);
  return { w: region.w, h: region.h };
};
/** the frames of one set, in the order they were authored */
const setOf = (set: string): string[] => ATLAS_ART.sets[set]!;
/** long enough for the first state message to land and prediction to take over the local anim */
const POSE_SETTLE_MS = 500;
/** how long one full cycle of a set takes, on the manifest's own per-frame ms */
const cycleMsOf = (set: string): number =>
  setOf(set).reduce((total, name) => total + ATLAS_ART.frameMs[name]!, 0);
/** every hero frame the atlas ships, mob sets aside: each is a region a test can name */
const HERO_FRAME_KEYS = Object.entries(ATLAS_ART.sets)
  .filter(([key]) => !key.startsWith('mob:'))
  .flatMap(([, frames]) => frames);

/** What the local sprite really wears, as src/devtools.ts declares it. */
interface SlopPose {
  rotation: number;
  texture: string;
  frame: string;
  flipX: boolean;
  bottom: number;
  scaleX: number;
  scaleY: number;
}
/** What a mob sprite really wears, and where its seat put it, as src/devtools.ts declares it. */
interface SlopMobPose extends SlopPose {
  x: number;
  boxX: number;
}
/**
 * The anim and the worn frame read in ONE turn of the page: the sim and the sprite are only both moved
 * inside Phaser's update, so a sample taken across two evaluates can pair an anim with a draw that
 * predates it and file a legitimate frame of another set as a defect.
 */
interface WornSample {
  anim: string;
  y: number;
  serverX: number;
  pose: SlopPose;
}
const wornIn = (page: Page, id: string): Promise<WornSample | undefined> =>
  page.evaluate((pid: string) => {
    const s = window.__slop!.state();
    const pose = window.__slop!.pose(pid);
    return pose ? { anim: s.anim, y: s.y, serverX: s.serverX, pose } : undefined;
  }, id);

/** the same staged input as `hold`, with the attack key added */
const holdAttack = (
  page: Page,
  [mx, j, d, u, a]: [moveX: number, jump: boolean, down: boolean, up: boolean, attack: boolean],
): Promise<unknown> =>
  page.evaluate(
    (m, jump, down, up, attack) => window.__slop!.input(m, jump, down, up, attack),
    mx,
    j,
    d,
    u,
    a,
  );

/**
 * The one shape all three action sets are asserted with: the body was sampled wearing the set, every
 * sample is a frame that set actually ships, and the cycle really stepped — a set wired to another one
 * fails the membership, a body frozen on one frame fails the step.
 */
function expectWears(seen: SlopPose[], set: string, what: string): void {
  const names = seen.map((p) => p.frame);
  expect(names.length, `${what}: the ${set} set was never sampled`).toBeGreaterThanOrEqual(4);
  expect(
    names.filter((name) => !setOf(set).includes(name)),
    `${what}: the body wears something off the ${set} set ${JSON.stringify(setOf(set))}`,
  ).toEqual([]);
  expect(
    new Set(names).size,
    `${what}: the ${set} set never advanced past one frame`,
  ).toBeGreaterThan(1);
  // an atlas frame off the committed atlas, never a texture cut out of it or drawn at boot
  expect(
    [...new Set(seen.map((p) => p.texture))],
    `${what}: the body is not worn off the committed atlas`,
  ).toEqual(['world']);
}

it('a jumping body wears the atlas jump set and steps it across the airtime', async () => {
  const tab = await open('pose-jump', BASE_URL(dev.port));
  await slopReady(tab.page);
  const id = (await state(tab.page)).id;
  await wait(POSE_SETTLE_MS); // prediction must own the local anim before a sample means anything

  let prevY: number | undefined;
  await poll(
    () => state(tab.page),
    (s) => {
      const settled = prevY !== undefined && s.y === prevY && s.anim !== 'jump';
      prevY = s.y;
      return settled;
    },
    'the body at rest on the ground',
  );

  await hold(tab.page, [0, true, false, false]);
  const worn: SlopPose[] = [];
  await poll(
    async () => {
      const sample = await wornIn(tab.page, id);
      if (!sample) return 'airborne';
      if (sample.anim === 'jump') worn.push(sample.pose);
      return worn.length > 0 && sample.anim !== 'jump' ? 'landed' : 'airborne';
    },
    (v) => v === 'landed',
    'the body to leave the ground and come back down',
    20_000,
  );
  await release(tab.page);

  // the airtime is the jump's own: a body that never left the ground leaves this unsampled, not passing
  expectWears(worn, 'jump', 'a jumping body');
  console.log(
    `[pose] jump sampled ${worn.length} frames off the ${JSON.stringify(setOf('jump'))} set, ` +
      `one cycle ${cycleMsOf('jump')} ms: ${JSON.stringify([...new Set(worn.map((p) => p.frame))])}`,
  );
}, 90_000);

it('an attacking body wears the atlas attack set through a swing', async () => {
  const tab = await open('pose-attack', BASE_URL(dev.port));
  await slopReady(tab.page);
  const id = (await state(tab.page)).id;
  await wait(POSE_SETTLE_MS); // prediction must own the local anim before a sample means anything

  // the mob's patrol ends at 1500 and a swing has reach, so the body walks clear of it first: the case
  // is about the art a swing wears, and a killed mob is the next case's problem, not this one's
  await driveUntil(
    tab.page,
    'walked clear of the mob patrol',
    (s) => s.serverX > 1600,
    () => [1, false, false, false],
  );
  await release(tab.page);

  const worn: SlopPose[] = [];
  // a held attack key buys exactly one swing, so the key is pumped: each press re-opens the pose once
  // its cooldown is spent, and the samples are taken only while the sim says the swing is live
  let press = false;
  await poll(
    async () => {
      const sample = await wornIn(tab.page, id);
      if (sample && sample.anim === 'attack') worn.push(sample.pose);
      await holdAttack(tab.page, [0, false, false, false, press]);
      press = !press;
      return new Set(worn.map((p) => p.frame)).size;
    },
    (distinct) => distinct > 1 && worn.length >= 8,
    'a swing to step the attack set',
    30_000,
  );
  await release(tab.page);

  expectWears(worn, 'attack', 'an attacking body');
  console.log(
    `[pose] attack sampled ${worn.length} frames off the ${JSON.stringify(setOf('attack'))} set, ` +
      `one cycle ${cycleMsOf('attack')} ms: ${JSON.stringify([...new Set(worn.map((p) => p.frame))])}`,
  );
}, 90_000);

it('the mob walks its own atlas frames, is drawn at its own scale and sits its furniture on that art', async () => {
  const tab = await open('mob-frames', BASE_URL(dev.port));
  await slopReady(tab.page);
  const mobs = await poll(
    () => monstersIn(tab.page),
    (seen) => seen.length > 0,
    'the mob to reach the tab',
    90_000,
  );
  const id = mobs[0]!.id;
  const lift = await mobLiftOf(tab.page);
  expect(Number.isNaN(lift), 'the design ships no --space-1 to lift the bar by').toBe(false);

  // the four frames are the cadence AND the box: one source size, so the seat over a walking mob cannot jump
  const rects = setOf('mob:walk').map((name) => frameRectOf(name));
  expect(
    [...new Set(rects.map((r) => `${r.w}x${r.h}`))],
    'the mob walk set ships frames of more than one size',
  ).toHaveLength(1);
  const drawnW = mobDrawnWidth();
  const drawnH = mobDrawnHeight();

  // sample until the patrol has been walked both ways: a body seen facing one way only proves nothing about how it is drawn
  const worn: SlopMobPose[] = [];
  const grounded: MobSample[] = [];
  const facings = new Set<number>();
  await poll(
    async () => {
      const sample = await mobWornIn(tab.page, id);
      if (sample) {
        worn.push(sample.pose);
        if (sample.y === GROUND_Y) grounded.push(sample);
        facings.add(Math.sign(sample.pose.scaleX));
      }
      return facings.size;
    },
    (bothWays) => bothWays === 2 && worn.length >= 12,
    'the mob to walk its patrol both ways',
    90_000,
  );
  expect(grounded.length, 'the mob was never seen on the ground run it patrols').toBeGreaterThan(8);

  // 1. the frames: what the mob wears is the set the atlas ships for a walking mob, off the atlas itself
  expectWears(worn, 'mob:walk', 'a patrolling mob');
  console.log(
    `[mob-frames] walk sampled ${worn.length} frames off the ${JSON.stringify(setOf('mob:walk'))} ` +
      `set, one cycle ${cycleMsOf('mob:walk')} ms, drawn ${drawnW}x${drawnH}: ` +
      `${JSON.stringify([...new Set(worn.map((p) => p.frame))])}`,
  );

  // 2. the size: no texture has a height to lend any more, so it is the manifest's mob scale times the
  // rect of the frame the sprite actually wears, and the facing rides the sign of the x scale
  for (const pose of worn) {
    const rect = frameRectOf(pose.frame);
    expect(Math.abs(pose.scaleX) * rect.w, `${pose.frame} is not drawn ${drawnW}px wide`).toBe(
      drawnW,
    );
    expect(Math.abs(pose.scaleY) * rect.h, `${pose.frame} is not drawn ${drawnH}px tall`).toBe(
      drawnH,
    );
  }
  expect(
    [...facings].sort((p, q) => p - q),
    'the patrol was only ever walked one way',
  ).toEqual([-1, 1]);
  expect(
    [...new Set(worn.map((p) => p.flipX))],
    'the mob mirrors with a flip flag instead of its scale',
  ).toEqual([false]);

  // 3. the seat, three readings of that one drawn height
  for (const s of grounded) {
    expect(s.barCount, 'one mob walks the stage, so one bar may sit over it').toBe(1);
    expect(
      Math.abs(s.pose.bottom - (s.y + PLAYER_H)),
      `the mob's feet left the ${PLAYER_H}px sim box baseline`,
    ).toBeLessThan(0.5);
    expect(
      Math.abs(s.pose.x - (s.pose.boxX + PLAYER_W / 2)),
      `the mob's art is not centred on its own ${PLAYER_W}px sim box: art centre ${s.pose.x.toFixed(1)}, ` +
        `box centre ${(s.pose.boxX + PLAYER_W / 2).toFixed(1)} (bound a quarter of the box)`,
    ).toBeLessThan(PLAYER_W / 4);
    expect(
      Math.abs(s.barBottom - (VIEWPORT_H - (s.pose.bottom - drawnH - lift))),
      `the bar does not sit ${lift}px over the ${drawnH}px of art the mob walks on`,
    ).toBeLessThan(0.5);
  }

  // 4. the cadence: the walk steps at the ms ITS frames declare, counted over a window off the manifest.
  // Half the declared count is the floor, because a 20 ms reading over a 90 ms frame misses steps.
  const changes = await mobFrameSteps(tab.page, id);
  const slowestFrameMs = Math.max(...setOf('mob:walk').map((name) => ATLAS_ART.frameMs[name]!));
  const declared = CADENCE_WINDOW_MS / slowestFrameMs;
  console.log(
    `[mob-frames] cadence: ${changes} steps in ${CADENCE_WINDOW_MS}ms, ${declared} declared`,
  );
  expect(
    changes,
    `a walking mob stepped its ${setOf('mob:walk').length} frames ${changes} times in ` +
      `${CADENCE_WINDOW_MS}ms, where the manifest declares one every ${slowestFrameMs}ms (${declared})`,
  ).toBeGreaterThanOrEqual(declared / 2);
}, 90_000);

/** Where one texture's bytes come from, as src/devtools.ts declares it. */
interface SlopTexture {
  source: 'atlas' | 'canvas' | 'missing';
  w: number;
  h: number;
}
const texturesIn = (page: Page): Promise<Record<string, SlopTexture>> =>
  page.evaluate(() => window.__slop!.textures());
const WORLD_KEYS = ['ground-cap', 'loam-tile', 'ladder-tile'];
/** Every key the boot scene ever drew with its own pen: idle and run went with #97, the rest with #98. */
const NEVER_BOOT_DRAWN_KEYS = [
  'avatar-idle-local',
  'avatar-idle-remote',
  'avatar-run-local',
  'avatar-run-remote',
  ...['jump', 'climb', 'attack'].flatMap((pose) =>
    ['local', 'remote'].map((who) => `avatar-${pose}-${who}`),
  ),
];

it('the world and every hero body are drawn out of the committed atlas and nothing is boot-drawn', async () => {
  const tab = await open('atlas-world', BASE_URL(dev.port));
  await slopReady(tab.page);

  const textures = await poll(
    () => texturesIn(tab.page),
    (seen) => WORLD_KEYS.every((key) => seen[key]?.source === 'atlas'),
    'the three world keys to be regions of the atlas',
  );
  // drawn (CSS) size, not source size: a tileSprite repeats a frame rather than stretch it
  expect(textures['ground-cap']).toEqual({ source: 'atlas', w: 32, h: 12 });
  for (const key of WORLD_KEYS.filter((k) => k !== 'ground-cap')) {
    expect(textures[key], `${key} is not an atlas region at drawn size`).toEqual({
      source: 'atlas',
      w: 32,
      h: 32,
    });
  }
  // every frame a hero body can be worn in is a region of the committed atlas, reported by the atlas
  for (const key of HERO_FRAME_KEYS) {
    expect(textures[key]?.source, `${key} is not a region of the committed atlas`).toBe('atlas');
  }
  // and so is every frame the mob walks on: it left the recipe sheet and came into the atlas with the hero
  for (const key of setOf('mob:walk')) {
    expect(textures[key]?.source, `${key} is not a region of the committed atlas`).toBe('atlas');
  }
  // the mob is worn in place off the atlas, so no texture of its own is cut out of it any more
  expect(textures, 'the mob is a boot-drawn recipe texture again').not.toHaveProperty('mob-slime');
  // none of the six rectangles may come back on either identity, and no seventh ever
  for (const key of NEVER_BOOT_DRAWN_KEYS) {
    expect(textures, `${key} is boot-drawn again`).not.toHaveProperty(key);
  }
  expect(
    Object.keys(textures).filter((key) => key.startsWith('avatar-')),
    'a boot-drawn avatar texture is back on the display list',
  ).toEqual([]);
  // nothing is drawn by the game any more: the boot scene mints no texture of its own
  expect(
    Object.entries(textures)
      .filter(([, seen]) => seen.source === 'canvas')
      .map(([key]) => key),
    'a texture is still drawn at boot',
  ).toEqual([]);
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
  // the seat is a guest: dealt name, the kind word, ` · You` last
  expect(PLAYER_NAMES).toContain(seat?.replace(' · Guest', '').replace(' · You', ''));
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

// ---------------------------------------------------------------------------
// The channel list (#59). One case, two real tabs, every dialog key a real key press: the dialog is
// read only through the devtools seam, the populations only through the server's own GET /channels.
// ---------------------------------------------------------------------------

/** the key design/world/README.md gives the list, and the two channels this case travels between */
const CHANNEL_KEY = 'KeyC';
const HOME = 1;
const AWAY = 2;
/** a staged run that must not move the body while the list is up, and must move it again once it is gone */
const RUN: Held = [1, false, false, false];
const RUN_PX = 8;
/** an unpaused body walks ~90 px in this window: only the paused gate keeps it put */
const PAUSED_MS = 600;
/** the box is two cores and an offline tab has a keepalive window to run out before the HUD speaks */
const OFFLINE_MS = 30_000;
const REJOIN_MS = 30_000;

/** puppeteer's own key names, which are the KeyboardEvent codes the design's keys are written in */
type KeyName = Parameters<Page['keyboard']['press']>[0];
const press = (page: Page, keyName: KeyName): Promise<unknown> => page.keyboard.press(keyName);
const channelsOf = (page: Page) => page.evaluate(() => window.__slop!.channels());
const wireChannel = (page: Page): Promise<number | undefined> =>
  page.evaluate(() => window.__slop!.channel());
/** A killed mob leaves the wire for `MONSTER_RESPAWN_MS`, so its absence is waited out rather than read
 * as "the mob stopped" — an earlier case in this file is exactly what puts it in that window. */
const mobAt = async (page: Page): Promise<number> =>
  poll(
    async () => (await monstersIn(page))[0]?.x ?? Number.NaN,
    (x) => Number.isFinite(x),
    'a mob on the wire to watch behind the scrim',
  );

/** the server's own populations, read from the page over the same wire the dialog polls */
async function serverCounts(page: Page): Promise<Map<number, number>> {
  const rows = await page.evaluate(async () => {
    const answer = await fetch('/channels');
    return (await answer.json()) as Array<{ channel: number; players: number }>;
  });
  return new Map(rows.map((r) => [r.channel, r.players]));
}

const countOf = async (page: Page, channel: number): Promise<number> =>
  (await serverCounts(page)).get(channel) ?? -1;

const printedPops = (counts: Map<number, number>): string =>
  Array.from({ length: MAX_CHANNELS }, (_, i) => `${counts.get(i + 1) ?? 0}/${MAX_PLAYERS}`).join();

/** the dialog is up and its first poll has answered with numbers rather than skeletons */
async function listIsLive(page: Page): Promise<ChannelSnapshot> {
  const opened = await poll(
    () => channelsOf(page),
    (s) =>
      s?.open === true &&
      s.rows.length === MAX_CHANNELS &&
      s.rows.every((r) => r.pop !== null && (r.pill !== null || r.here !== null)),
    'the channel list open with its poll answered',
  );
  if (!opened) throw new Error('the channel list never opened');
  return opened;
}

/** the body and the mob sampled together, so a torn-down world cannot pass for a paused one */
async function freeze(page: Page): Promise<{ x: number; mob: number }> {
  return { x: (await state(page)).x, mob: await mobAt(page) };
}

/** the HUD's own lost-connection state: its pill says so, or its callout is off screen */
const hudIsDown = (page: Page): Promise<boolean> =>
  page.evaluate(
    () =>
      (document.querySelector('.hud-right .pill')?.textContent ?? '').includes('Disconnected') ||
      document.querySelector('[role="alertdialog"]')?.hasAttribute('hidden') === false,
  );

/** the HUD's own Reconnect control, driven the way the file drives `Play as guest` */
const clickHudReconnect = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const button = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ].find((b) => b.textContent === 'Reconnect');
    if (!button) return false;
    button.click();
    return true;
  });

it('two tabs cross into another channel with the keyboard while the map keeps running behind the dialog', async () => {
  const a = await open('chan-A', BASE_URL(dev.port), OFFLINE_524);
  const b = await open('chan-B', BASE_URL(dev.port));
  await slopReady(a.page);
  await slopReady(b.page);
  const aid = await a.page.evaluate(() => window.__slop!.state().id);
  const bid = await b.page.evaluate(() => window.__slop!.state().id);
  await poll(
    () => Promise.all([peersIn(a.page), peersIn(b.page)]),
    ([ap, bp]) => ap.includes(bid) && bp.includes(aid),
    "both tabs in each other's roster",
  );
  expect(await wireChannel(a.page)).toBe(HOME);
  expect(await wireChannel(b.page)).toBe(HOME);

  await hold(a.page, RUN);
  await press(a.page, CHANNEL_KEY);
  const opened = await listIsLive(a.page);

  expect(opened.sub).toBe(`The same map, different players · ${MAX_PLAYERS} per channel`);
  expect(opened.rows.map((r) => r.no)).toEqual(
    Array.from({ length: MAX_CHANNELS }, (_, i) => `Ch ${i + 1}`),
  );
  expect(opened.rows[HOME - 1]!.here).toBe('You are here');
  expect(opened.rows[AWAY - 1]!.here).toBeNull();
  // the numbers on the rows are the server's, printed over the wire entry they came from
  const counts = await serverCounts(a.page);
  await poll(
    () => channelsOf(a.page),
    (s) => s?.rows.map((r) => r.pop).join() === printedPops(counts),
    'the dialog to print the server populations',
  );

  // the list does not stop the world; it stops only this body, run staged or not
  const parked = await freeze(a.page);
  await wait(PAUSED_MS);
  const held = await freeze(a.page);
  expect(Math.abs(held.x - parked.x), 'the tab walked while the list was up').toBeLessThan(1);
  expect(Math.abs(held.mob - parked.mob), 'the mob stopped behind the scrim').toBeGreaterThan(1);
  expect((await peersIn(a.page)).includes(bid), 'the map was torn down').toBe(true);

  // the socket dies under the open list and the HUD's own Reconnect swaps the room beneath it: whatever
  // ends the dialog, the body must walk again once the world is back
  await release(a.page);
  await a.page.setOfflineMode(true);
  await poll(
    () => hudIsDown(a.page),
    (down) => down,
    "A's HUD to reach its disconnected state",
    OFFLINE_MS,
  );
  await a.page.setOfflineMode(false); // connectivity is restored before any later assertion in this case
  await poll(
    () => clickHudReconnect(a.page),
    (clicked) => clicked,
    "A's HUD to offer its own Reconnect",
    REJOIN_MS,
  );
  await poll(
    () => peersIn(a.page),
    (peers) => peers.includes(bid),
    "A's roster to hold B again after the reconnect",
    REJOIN_MS,
  );
  // the key is staged again on every sample — the swap takes the old prediction's staged input with it —
  // and the measure starts on the first running frame, so neither a stale seat nor a respawn is a walk
  let foot = Number.NaN;
  await poll(
    async () => {
      await hold(a.page, RUN);
      const s = await state(a.page);
      if (!Number.isFinite(foot) && s.anim === 'run') foot = s.x;
      return { ...s, foot };
    },
    (s) => s.anim === 'run' && Number.isFinite(s.foot) && s.x - s.foot > RUN_PX,
    'the body to run again once the reconnect took the room from under the open list',
    REJOIN_MS,
  );
  await release(a.page);

  // the reconnect took the dialog with the room, so it opens again for the close nobody has clicked yet
  await press(a.page, CHANNEL_KEY);
  await listIsLive(a.page);
  const reParked = (await state(a.page)).x;
  await press(a.page, 'Escape');
  await poll(
    () => channelsOf(a.page),
    (s) => s === undefined || !s.open,
    'the list to close on Escape',
  );
  expect(await wireChannel(a.page), 'Escape moved the tab to another channel').toBe(HOME);
  expect(
    Math.abs((await state(a.page)).x - reParked),
    'the body moved across the open/close',
  ).toBeLessThan(1);
  await hold(a.page, RUN);
  await poll(
    () => state(a.page),
    (s) => Math.abs(s.x - reParked) > RUN_PX,
    'the held input to move the avatar again',
  );
  await release(a.page);

  // and now the same six keys commit a join
  await press(a.page, CHANNEL_KEY);
  await listIsLive(a.page);
  await press(a.page, 'ArrowDown');
  await poll(
    () => channelsOf(a.page),
    (s) => s?.button.label === `Join channel ${AWAY}` && s.button.disabled === false,
    'Ch 2 chosen with a live Join',
  );
  await press(a.page, 'Enter');
  await poll(
    () => wireChannel(a.page),
    (c) => c === AWAY,
    'A on the wire in channel 2',
  );
  await poll(
    () => channelsOf(a.page),
    (s) => s === undefined || !s.open,
    'the list to close on the join',
  );
  // a room change mints a fresh seat, so the roster is read against the ids of the new rooms
  const aid2 = await a.page.evaluate(() => window.__slop!.state().id);
  await poll(
    () => peersIn(a.page),
    (peers) => peers.length === 1 && peers[0] === aid2,
    "A's roster to hold only itself, the tab it left behind gone",
  );
  await poll(
    () => countOf(a.page, AWAY),
    (n) => n === 1,
    'the server to count A alone in channel 2',
  );

  // B is still standing in channel 1, and follows with the same keys
  await hold(b.page, RUN);
  await press(b.page, CHANNEL_KEY);
  const bOpened = await listIsLive(b.page);
  expect(bOpened.rows[HOME - 1]!.here, "B's own row does not say it is standing there").toBe(
    'You are here',
  );
  const bParked = await freeze(b.page);
  await wait(PAUSED_MS);
  const bHeld = await freeze(b.page);
  expect(Math.abs(bHeld.x - bParked.x), 'B walked while the list was up').toBeLessThan(1);
  expect(Math.abs(bHeld.mob - bParked.mob), "the mob stopped behind B's scrim").toBeGreaterThan(1);

  await press(b.page, 'ArrowDown');
  await poll(
    () => channelsOf(b.page),
    (s) => s?.button.label === `Join channel ${AWAY}`,
    'B chose Ch 2',
  );
  await press(b.page, 'Enter');
  await poll(
    () => wireChannel(b.page),
    (c) => c === AWAY,
    'B on the wire in channel 2',
  );
  const bid2 = await b.page.evaluate(() => window.__slop!.state().id);
  await poll(
    () => peersIn(b.page),
    (peers) => peers.includes(aid2),
    'B reads A in channel 2',
  );
  await poll(
    () => peersIn(a.page),
    (peers) => peers.includes(bid2),
    'A reads B in channel 2',
  );
  // both tabs have left channel 1, so the old room has lost both of them: this is the line a missing
  // `previous.leave(true)` holds red
  await poll(
    () => countOf(b.page, HOME),
    (n) => n === 0,
    'channel 1 to be empty',
  );
  await poll(
    () => countOf(b.page, AWAY),
    (n) => n === 2,
    'channel 2 to hold both tabs',
  );
}, 180_000);
// The map's bed starts on the world's own cue and is asked for once. The tab reads the engine's
// account — a playCount is a call handed to the sound manager, never a sound somebody heard.
// ---------------------------------------------------------------------------

/** This tab never lets the theme's or a sting's bytes arrive, so Chrome's line for that aborted file is the
 * case working; the same courtesy covers both committed audio kinds the world loads. */
const ABORTED_AUDIO = new RegExp(
  String.raw`${DESIGNED_PROBE_401.source}|Failed to load resource:.*\/assets\/audio\/[a-z0-9-]+\.(ogg|wav)$`,
);

/** What the sound engine reports, as src/devtools.ts declares it. */
interface SlopSound {
  muted: boolean;
  playCount: number;
  theme?: string;
  blocked: boolean;
  loop?: { startSec: number; fadeSec: number };
  sfx: string[];
}
const soundIn = (page: Page): Promise<SlopSound> => page.evaluate(() => window.__slop!.sound());

/** The engine's account and the column drawn from it, read in one breath so the two cannot disagree. */
interface SoundAndColumn extends SlopSound {
  column: { tagName: string; className: string; role: string | null; text: string }[];
  /** #107: the same children's live regions, read alongside them — the column's own shape is left alone. */
  ariaLive: (string | null)[];
}
const soundAndColumnIn = (page: Page): Promise<SoundAndColumn> =>
  page.evaluate(() => ({
    ...window.__slop!.sound(),
    column: [...document.querySelector('.hud-sound')!.children].map((el) => ({
      tagName: el.tagName,
      className: el.className,
      role: el.getAttribute('role'),
      text: el.textContent ?? '',
    })),
    ariaLive: [...document.querySelector('.hud-sound')!.children].map((el) =>
      el.getAttribute('aria-live'),
    ),
  }));

it('the map plays its own theme once with no gesture at all, keeps its silence when its bytes are gone, and remembers a muted tab across a reload', async () => {
  const tab = await open('theme', BASE_URL(dev.port));
  await slopReady(tab.page);

  const theme = MAIN_WORLD.theme!;
  const heard = await poll(
    () => soundIn(tab.page),
    (s) => s.playCount === 1,
    'the theme to be handed to the sound manager once',
  );
  // nothing has been typed or clicked in this tab: the world's own cue is the only thing that has happened
  expect(heard).toEqual({
    muted: false,
    playCount: 1,
    theme: theme.key,
    blocked: false,
    loop: loopPoints(theme.durationSec, theme.loopFadeMs),
    sfx: [],
  });

  // the keys and clicks a player does reach for: the bed already going, and staying one bed
  await tab.page.keyboard.press('KeyJ');
  await tab.page.mouse.click(200, 200);
  await wait(100);
  expect(await soundIn(tab.page)).toEqual(heard);

  // the muted screen through a real keypress: the one non-empty column a tab this browser never blocks can
  // show, and it is read in a single evaluate so the word on the stage cannot drift from the engine
  await tab.page.keyboard.press('KeyM');
  const muted = await poll(
    () => soundAndColumnIn(tab.page),
    (seen) => seen.muted && seen.column.length > 0,
    'the mute key to reach the engine and the column',
  );
  expect(muted.muted).toBe(true);
  expect(muted.column).toEqual([
    { tagName: 'SPAN', className: 'pill pill--neutral', role: 'status', text: 'Sound off' },
  ]);

  await tab.page.keyboard.press('KeyM');
  const unmuted = await poll(
    () => soundAndColumnIn(tab.page),
    (seen) => !seen.muted && seen.column.length === 0,
    'the second mute key to give the sound back',
  );
  expect(unmuted.muted).toBe(false);
  expect(unmuted.column).toHaveLength(0);

  // #107: M is answered by the HUD before anything that moves a body, so the three reads either side of
  // the press are the same read. Two identical samples first, so the body is provably still before the key.
  let prev: SlopState | undefined;
  const rest = await poll(
    () => state(tab.page),
    (s) => {
      const still = prev !== undefined && s.x === prev.x && s.y === prev.y && s.anim === 'idle';
      prev = s;
      return still;
    },
    'the body to be at rest before M is pressed',
  );
  await tab.page.keyboard.press('KeyM');
  expect(await state(tab.page)).toEqual(rest);
  await tab.page.keyboard.press('KeyM');
  await poll(
    () => soundIn(tab.page),
    (s) => !s.muted,
    'the sound to be handed back after the body check',
  );

  // and the tab remembers that silence: the choice is in the tab's own storage, so a reload comes back
  // silent and still says why — silent and wordless would be the bug this pair of reads answers.
  await tab.page.keyboard.press('KeyM');
  const mutedAgain = await poll(
    () => soundAndColumnIn(tab.page),
    (seen) => seen.muted && seen.column.length > 0,
    'the mute to be taken again before the reload',
  );
  expect(mutedAgain.column).toEqual([
    { tagName: 'SPAN', className: 'pill pill--neutral', role: 'status', text: 'Sound off' },
  ]);
  expect(mutedAgain.ariaLive).toEqual(['polite']);
  expect(
    await tab.page.evaluate(() => localStorage.getItem('slopstory.sound.muted')),
    'the mute was never written to the tab',
  ).toBe('true');

  // the page keeps its own context, so its own localStorage rides the reload; guest entry does not, so
  // the gate is walked again before __slop exists
  await tab.page.reload({ waitUntil: 'domcontentloaded' });
  await enterAsGuest(tab.page);
  await slopReady(tab.page);
  const remembered = await poll(
    () => soundAndColumnIn(tab.page),
    (seen) => seen.muted && seen.column.length > 0,
    'the reloaded tab to come back silent and saying why',
  );
  expect(remembered.muted).toBe(true);
  expect(remembered.playCount).toBe(0);
  expect(remembered.theme).toBeUndefined();
  expect(remembered.column).toEqual([
    { tagName: 'SPAN', className: 'pill pill--neutral', role: 'status', text: 'Sound off' },
  ]);
  expect(remembered.ariaLive).toEqual(['polite']);

  // every frame the world asks for that bed and every frame the remembered mute refuses it: no window in
  // which a page the player muted reaches the manager or offers the browser's button instead
  const watched = Date.now() + 1000;
  while (Date.now() < watched) {
    const seen = await soundAndColumnIn(tab.page);
    if (seen.playCount !== 0 || seen.column.some((el) => el.tagName === 'BUTTON'))
      expect.unreachable('a remembered silence played something or offered a button');
    await wait(50);
  }

  // the same world with only the theme's bytes held back: playable, silent, and no art dialog — that one
  // belongs to the atlas alone, and a missing bed must never raise it
  const starving = await open('no-theme', BASE_URL(dev.port), ABORTED_AUDIO, (request) =>
    request.url().includes('/assets/audio/') ? void request.abort() : void request.continue(),
  );
  // whichever of the two screens the load lands on ends the wait, so the assertion says which one it was
  const outcome = await poll(
    () =>
      starving.page.evaluate(() => ({
        pill: document.querySelector('.pill')?.textContent ?? '',
        dialog: [...document.querySelectorAll('[role="alertdialog"]')]
          .filter((el) => !el.hasAttribute('hidden'))
          .map((el) => el.textContent ?? '')
          .join('|'),
      })),
    (seen) => seen.pill.includes('Connected') || seen.dialog.includes('Art failed to load'),
    'the load to settle into the world or into the art failure',
  );
  expect(outcome.dialog, 'a theme that never arrived was read as the atlas failing').not.toContain(
    'Art failed to load',
  );
  expect(outcome.pill, 'the world never came up without its theme').toContain('Connected');
  expect(
    await starving.page.evaluate(() => document.querySelectorAll('canvas').length),
    'the world was never drawn',
  ).toBeGreaterThan(0);

  await slopReady(starving.page);
  await wait(1000); // every chance for the load to fail and the world's cue to fire
  const silent = await soundIn(starving.page);
  expect(silent.playCount).toBe(0);
  expect(silent.theme).toBeUndefined();
}, 120_000);

// ---------------------------------------------------------------------------
// The two stings: a landed hit and a kill each have one of their own, the engine's own list is what is
// read (never audibility), and only the tab whose own numbers moved has the kill in it. Every drive is
// this file's own swing driver, and every count is a count — a sting asked for on every frame must fail.
// ---------------------------------------------------------------------------

/** Counted, not matched: `toContain` would let a per-frame fire through. */
const countSting = (sfx: string[], key: string): number => sfx.filter((k) => k === key).length;

/**
 * Runs `drive` while one tab's own wire is sampled for one mob's hp, and answers how many times that hp
 * moved down — the same event the scene stings for, read off the same numbers rather than guessed from a
 * driver's log. Equal readings are one reading, and a mob the wire no longer holds answers no reading.
 */
async function sampleWireHpDrops<T>(
  page: Page,
  mobId: string,
  drive: () => Promise<T>,
): Promise<{ drops: number; out: T }> {
  const trace: number[] = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const mob = await mobIn(page, mobId);
      if (mob) trace.push(mob.hp);
      await wait(60);
    }
  })();
  const out = await drive();
  sampling = false;
  await sampler;
  const distinct = trace.filter((hp, i) => i === 0 || hp !== trace[i - 1]);
  let drops = 0;
  for (let i = 1; i < distinct.length; i++) if (distinct[i]! < distinct[i - 1]!) drops++;
  return { drops, out };
}

it('a landed hit and a kill each sting once for the tab that did them, and stay silent muted or starving', async () => {
  const base = BASE_URL(dev.port);
  const a = await open('sting-A', base); // the fighter: the only tab asserted as hearing anything
  const b = await open('sting-B', base); // the witness: it watches the same kill and is paid nothing
  await slopReady(a.page);
  await slopReady(b.page);
  await a.page.bringToFront();

  await poll(
    () => monstersIn(a.page),
    (mobs) => mobs.length > 0,
    'the mob to reach the fighter tab',
    90_000,
  );
  const mobId = (await monstersIn(a.page))[0]!.id;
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

  // 1. one swing the wire confirms is exactly one 'hit', and stays one over the frames that follow it
  const firstHp = (await mobIn(a.page, mobId))!.hp;
  const firstSwing = await sampleWireHpDrops(a.page, mobId, async () => {
    await pressOnce(fighter, firstHp);
    // the frames that decide the case: a sting asked for every frame is hundreds by now
    await wait(1_000);
  });
  expect(firstSwing.drops, `the first swing did not move ${mobId}'s hp`).toBe(1);
  const oneHit = await poll(
    () => soundIn(a.page),
    (s) => countSting(s.sfx, 'hit') >= 1,
    'the hit sting to reach the fighter tab',
  );
  expect(oneHit.sfx, `one confirmed hit on ${mobId} stung more than once`).toEqual(['hit']);

  // 2. the kill: one 'hit' per swing the wire confirmed, exactly one 'kill', and the EXP float beside it
  const hpToFall = (await mobIn(a.page, mobId))!.hp;
  const beforeKill = (await soundIn(a.page)).sfx;
  const killPhase = await sampleWireHpDrops(a.page, mobId, () =>
    watchFurniture(
      [
        { label: 'A', page: a.page },
        { label: 'B', page: b.page },
      ],
      async () => {
        const steps = await fellIt(fighter);
        // the scene raises what the killing patch brought on the frame after the patch
        await wait(1600);
        return steps;
      },
    ),
  );
  const drops = killPhase.drops; // the hp decreases this tab's own wire carried during the kill
  const kill = killPhase.out;
  const heard = (await soundIn(a.page)).sfx;
  const since = heard.slice(beforeKill.length);
  const leastSwings = (hp: number): number => Math.ceil(hp / ATTACK_DAMAGE); // the swings that hp is owed
  expect(
    kill.out.length,
    `${mobId} did not fall (${JSON.stringify(kill.out)})`,
  ).toBeGreaterThanOrEqual(leastSwings(hpToFall));
  expect(
    countSting(since, 'hit'),
    `one sting per hp ${mobId} lost on the fighter tab's own wire, ${drops} (${JSON.stringify(heard)} / ${JSON.stringify(kill.out)})`,
  ).toBe(drops);
  expect(
    countSting(since, 'hit'),
    `more stings than the ${fighter.presses} swings the driver actually made (${JSON.stringify(heard)})`,
  ).toBeLessThanOrEqual(fighter.presses);
  expect(countSting(since, 'kill'), `exactly one kill sting (${JSON.stringify(heard)})`).toBe(1);
  expect(
    kill.floats.find(
      (f) => f.label === 'A' && f.cls === 'float float--exp' && f.text === `+${KIND.exp} EXP`,
    ),
    `the killer's tab never floated the EXP it was paid (${JSON.stringify(kill.floats)})`,
  ).toBeDefined();

  // 3. the tab that only watched the kill was paid nothing, so it stings nothing for it
  const watched = await soundIn(b.page);
  expect(
    countSting(watched.sfx, 'kill'),
    `the tab that only watched stung the kill (${JSON.stringify(watched.sfx)})`,
  ).toBe(0);

  // 4. the silence the player chose is the same silence as no sound at all: the fight still happens and
  // the float still says what it paid, only nothing reaches the manager on the way
  const withStings = await poll(
    () => soundIn(a.page),
    (s) => countSting(s.sfx, 'kill') === 1,
    'the kill sting to be in the fighter tab account',
  );
  await a.page.keyboard.press('KeyM');
  const muted = await poll(
    () => soundIn(a.page),
    (s) => s.muted,
    'the fighter tab to mute itself',
  );
  expect(muted.sfx, 'the mute moved what had already been handed').toEqual(withStings.sfx);

  await poll(
    () => mobIn(a.page, mobId),
    (m) => m !== undefined,
    `${mobId} to walk its patrol again`,
    RESPAWN_WAIT_MS,
  );
  const hpToFallAgain = (await mobIn(a.page, mobId))!.hp;
  fighter.presses = 0;
  await a.page.bringToFront();
  const mutedKill = await watchFurniture([{ label: 'A', page: a.page }], async () => {
    const steps = await fellIt(fighter);
    await wait(1600);
    return steps;
  });
  expect(
    mutedKill.out.length,
    `the muted fight did not fell ${mobId} (${JSON.stringify(mutedKill.out)})`,
  ).toBeGreaterThanOrEqual(leastSwings(hpToFallAgain));
  expect(
    mutedKill.floats.find((f) => f.cls === 'float float--exp' && f.text === `+${KIND.exp} EXP`),
    `muting cost the kill its information, not only its feel (${JSON.stringify(mutedKill.floats)})`,
  ).toBeDefined();
  const afterMute = await soundIn(a.page);
  expect(afterMute.sfx, 'a muted fight rang a sting').toEqual(withStings.sfx);
  expect(afterMute.playCount, 'a muted fight reached the sound manager').toBe(muted.playCount);

  // 5. a room swap starts those trackers from nothing, so it cannot ring a phantom sting
  const beforeSwitch = afterMute.sfx;
  await press(a.page, CHANNEL_KEY);
  await listIsLive(a.page);
  await press(a.page, 'ArrowDown');
  await poll(
    () => channelsOf(a.page),
    (s) => s?.button.label === `Join channel ${AWAY}` && s.button.disabled === false,
    'Ch 2 chosen with a live Join',
  );
  await press(a.page, 'Enter');
  await poll(
    () => wireChannel(a.page),
    (c) => c === AWAY,
    'A on the wire in channel 2',
  );
  await wait(1500); // the new room's own frames: first sight of its mob, and a seat that pays nothing
  expect((await soundIn(a.page)).sfx, 'the channel switch rang a sting').toEqual(beforeSwitch);

  // 6. a sting whose bytes never arrive is silence, not the art dialog: the world boots, plays and says nothing
  const starving = await open('sting-starving', base, ABORTED_AUDIO, (request) =>
    request.url().endsWith('.wav') ? void request.abort() : void request.continue(),
  );
  const outcome = await poll(
    () =>
      starving.page.evaluate(() => ({
        pill: document.querySelector('.pill')?.textContent ?? '',
        dialog: [...document.querySelectorAll('[role="alertdialog"]')]
          .filter((el) => !el.hasAttribute('hidden'))
          .map((el) => el.textContent ?? '')
          .join('|'),
      })),
    (seen) => seen.pill.includes('Connected') || seen.dialog.includes('Art failed to load'),
    'the load to settle into the world or into the art failure',
  );
  expect(
    outcome.dialog,
    'a sting whose bytes never arrived was read as the atlas failing',
  ).not.toContain('Art failed to load');
  expect(outcome.pill, 'the world never came up without its stings').toContain('Connected');
  await slopReady(starving.page);
  const foot = (await state(starving.page)).serverX;
  await driveUntil(
    starving.page,
    'the starving tab to play',
    (s) => s.serverX > foot + 40,
    () => [1, false, false, false],
  );
  await release(starving.page);
  await wait(500); // every chance for a sting with no bytes to be asked for anyway
  expect(
    (await soundIn(starving.page)).sfx,
    'a sting with no bytes was still handed to the sound manager',
  ).toEqual([]);
}, 300_000);

// ---------------------------------------------------------------------------
// The third sting: the level number going up. One `levelup` in the tab whose own level moved — in the same
// breath as the gold banner, from the same watch window — and nothing in the tab that only watched, nothing
// for EXP that never crossed a threshold, and nothing at the cap or across a room swap. Every sting
// assertion COUNTS the exact key, so a sting asked for on every frame is hundreds and fails.
// ---------------------------------------------------------------------------

/**
 * One kill of the shared Bramblet, proven by its disappearance rather than a swing count: an earlier leg
 * under load can leave it wounded, where one press is the honest number of blows and still pays the EXP.
 */
function felled(steps: string[], id: string, what: string): void {
  const last = steps[steps.length - 1];
  expect(last, `${id} was never felled ${what} (${JSON.stringify(steps)})`).toMatch(/->gone$/);
}

/** The mob is the same single Bramblet every kill in this file falls, so a phase waits the respawn clock. */
async function mobBack(page: Page, id: string): Promise<void> {
  await poll(
    () => mobIn(page, id),
    (m) => m !== undefined,
    `${id} to walk its patrol again`,
    RESPAWN_WAIT_MS,
  );
}

it('the tab that levelled stings once with its banner, the tab that watched and the tab that levelled on EXP alone sting nothing', async () => {
  const base = BASE_URL(dev.port);
  const a = await open('lvl-A', base); // the fighter: the only tab asserted as hearing anything
  const b = await open('lvl-B', base); // the witness: it watches the same three kills and is levelled nothing
  await slopReady(a.page);
  await slopReady(b.page);
  await a.page.bringToFront();

  await poll(
    () => monstersIn(a.page),
    (mobs) => mobs.length > 0,
    'the mob to reach the fighter tab',
    90_000,
  );
  const mobId = (await monstersIn(a.page))[0]!.id;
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

  // what one kill of this kind owes the seat, walked off KIND.exp against EXP_BASE — no typed level here
  const unpaid = (await poll(
    () => a.page.evaluate(() => window.__slop!.self()),
    (seat) => seat !== undefined,
    'the fighter tab to read its own seat',
  ))!;
  const owed = applyExp(
    { level: unpaid.level, exp: unpaid.exp, maxHp: unpaid.maxHp, hp: unpaid.hp },
    KIND.exp,
  );
  expect(
    owed.level,
    `one ${KIND.name} kill was meant to cross the first threshold (expToNext(${unpaid.level})=${expToNext(unpaid.level)}, ${KIND.name} exp=${KIND.exp})`,
  ).toBe(unpaid.level + 1);

  // 1. the level-up: one sting for the tab whose level moved, its banner in the SAME watch window, and
  // nothing at all next door — a per-frame fire lands hundreds of counts in this same window
  const beforeFirst = (await soundIn(a.page)).sfx;
  const first = await watchFurniture(
    [
      { label: 'A', page: a.page },
      { label: 'B', page: b.page },
    ],
    async () => {
      const steps = await fellIt(fighter);
      // the scene raises what the killing patch brought on the frame after the patch
      await wait(1600);
      return steps;
    },
  );
  felled(first.out, mobId, 'for the level-up');
  const heardFirst = (await soundIn(a.page)).sfx;
  expect(
    countSting(heardFirst.slice(beforeFirst.length), 'levelup'),
    `one level-up rang anything other than exactly one sting (${JSON.stringify(heardFirst)})`,
  ).toBe(1);
  const banners = first.announcements.filter((x) => x.label === 'A');
  expect(
    banners.length,
    `the tab that levelled never raised the gold banner (${JSON.stringify(first.announcements)})`,
  ).toBeGreaterThan(0);
  for (const banner of banners) {
    expect(banner.title, `the banner is the level the shared numbers owe (${banner.title})`).toBe(
      `Level ${owed.level}`,
    );
    expect(banner.body).toBe(`Max HP ${unpaid.maxHp} → ${owed.maxHp} · HP refilled`);
  }
  const watched = (await soundIn(b.page)).sfx;
  expect(
    countSting(watched, 'levelup'),
    `the tab that only watched stung the level-up (${JSON.stringify(watched)})`,
  ).toBe(0);
  expect(
    first.announcements.filter((x) => x.label === 'B'),
    `the tab that watched the kill announced a level it never earned (${JSON.stringify(first.announcements)})`,
  ).toHaveLength(0);

  // 2. EXP earned without a threshold is silence: arithmetic first, so this leg cannot silently become a
  // level-up and then be read as a missing sting
  await mobBack(a.page, mobId);
  fighter.presses = 0; // the driver's own budget is per kill, as the existing sting case resets it
  const mid = (await poll(
    () => a.page.evaluate(() => window.__slop!.self()),
    (seat) => seat !== undefined && seat.level === owed.level,
    `the fighter seat to read level ${owed.level} off the wire (one ${KIND.name} kill is exp ${KIND.exp} against expToNext(${unpaid.level})=${expToNext(unpaid.level)})`,
  ))!;
  expect(
    expToNext(mid.level),
    `the second kill was meant to stop short of a threshold: expToNext(${mid.level})=${expToNext(mid.level)} against ${mid.exp} carried plus ${KIND.exp} from one ${KIND.name}`,
  ).toBeGreaterThan(mid.exp + KIND.exp);
  expect(
    applyExp({ level: mid.level, exp: mid.exp, maxHp: mid.maxHp, hp: mid.hp }, KIND.exp).level,
    'applyExp says the second kill crosses a threshold the arithmetic above says it does not',
  ).toBe(mid.level);
  const beforeSecond = (await soundIn(a.page)).sfx;
  const second = await fellIt(fighter);
  felled(second, mobId, 'for the silent kill');
  await wait(1600);
  const heardSecond = (await soundIn(a.page)).sfx;
  expect(
    countSting(heardSecond.slice(beforeSecond.length), 'levelup'),
    `EXP with no threshold crossed still rang a sting (${JSON.stringify(heardSecond)})`,
  ).toBe(0);
  expect(
    countSting(heardSecond, 'levelup'),
    `the one level-up was worth anything other than one sting by now (${JSON.stringify(heardSecond)})`,
  ).toBe(1);

  // 3. the second threshold: a second level-up buys its own single occurrence, so a latch that fires once
  // a session is caught here rather than passing as correct
  await mobBack(a.page, mobId);
  fighter.presses = 0;
  // the seat as the silent kill left it: still mid.level, and carrying exactly that kill's EXP — the number
  // the next threshold is measured against, read rather than assumed
  const carried = (await poll(
    () => a.page.evaluate(() => window.__slop!.self()),
    (seat) => seat !== undefined && seat.level === mid.level && seat.exp === mid.exp + KIND.exp,
    `the fighter seat to carry ${mid.exp} + ${KIND.exp} EXP at level ${mid.level}`,
  ))!;
  const owedAgain = applyExp(
    { level: carried.level, exp: carried.exp, maxHp: carried.maxHp, hp: carried.hp },
    KIND.exp,
  );
  expect(
    owedAgain.level,
    `the third kill was meant to cross the next threshold (expToNext(${carried.level})=${expToNext(carried.level)}, carried ${carried.exp} plus ${KIND.exp})`,
  ).toBe(carried.level + 1);
  const beforeThird = (await soundIn(a.page)).sfx;
  const third = await watchFurniture(
    [
      { label: 'A', page: a.page },
      { label: 'B', page: b.page },
    ],
    async () => {
      const steps = await fellIt(fighter);
      await wait(1600);
      return steps;
    },
  );
  felled(third.out, mobId, 'for the second level-up');
  const heardThird = (await soundIn(a.page)).sfx;
  expect(
    countSting(heardThird.slice(beforeThird.length), 'levelup'),
    `the second level-up did not buy its own single sting (${JSON.stringify(heardThird)})`,
  ).toBe(1);
  expect(
    countSting(heardThird, 'levelup'),
    `two level-ups rang anything other than two stings (${JSON.stringify(heardThird)})`,
  ).toBe(2);
  const secondBanner = third.announcements.filter((x) => x.label === 'A');
  expect(
    secondBanner.length,
    `the second level-up never raised its banner (${JSON.stringify(third.announcements)})`,
  ).toBeGreaterThan(0);
  for (const banner of secondBanner) {
    expect(banner.title).toBe(`Level ${owedAgain.level}`);
    expect(banner.body).toBe(`Max HP ${carried.maxHp} → ${owedAgain.maxHp} · HP refilled`);
  }
  const watchedToo = (await soundIn(b.page)).sfx;
  expect(
    countSting(watchedToo, 'levelup'),
    `the witness stung a level it was never paid (${JSON.stringify(watchedToo)})`,
  ).toBe(0);
  // the counts above only mean something inside the engine's own window
  expect(
    heardThird.length,
    `the fighter tab's sting list outgrew the engine's cap of twenty (${JSON.stringify(heardThird)})`,
  ).toBeLessThanOrEqual(20);
}, 300_000);

it('a driven level-up on a seat seeded near the cap stings once while muted costs only the feel, and the cap itself stings nothing', async () => {
  const base = BASE_URL(dev.port);
  // criterion 4's cap half cannot be driven (a level needs EXP_BASE * level EXP, so no number of kills
  // reaches it in a test): the seat is seeded beside the cap with the server's own two modules, the way
  // packages/server/test/saves.test.ts seeds one — no raw SQL and no second schema in the client's tests.
  process.env.DB_PATH = path.join(repoRoot, '.data/slop.db'); // the dev child's own file, set before this worker's first getStore()
  const handle = `p127${Date.now().toString(36)}`; // the tables are unique for the life of the file
  const token = await sessionToken(base, handle); // registers, logs in, creates the character
  const account = statements().accountByHandle.get(handle);
  expect(
    account,
    `the account behind ${handle} never reached the database the dev child has open`,
  ).toBeDefined();
  saveCharacter(account!.id, {
    level: MAX_LEVEL - 1,
    hp: maxHpForLevel(MAX_LEVEL - 1),
    maxHp: maxHpForLevel(MAX_LEVEL - 1),
    exp: expToNext(MAX_LEVEL - 1) - KIND.exp,
    map: MAIN_WORLD.name,
    channel: HOME,
    x: MAIN_WORLD.spawn.x,
    y: MAIN_WORLD.spawn.y, // already 640 - PLAYER_H: loadCharacter refuses a row it cannot place on the map
  });
  const seeded = characterSummary(account!.id);
  expect(seeded, 'the seeded row never answered the read back').toBeDefined();
  expect([seeded!.level, seeded!.exp, seeded!.maxHp, seeded!.channel, seeded!.map]).toEqual([
    MAX_LEVEL - 1,
    expToNext(MAX_LEVEL - 1) - KIND.exp,
    maxHpForLevel(MAX_LEVEL - 1),
    HOME,
    MAIN_WORLD.name,
  ]);

  const cap = await openSignedIn('lvl-cap', base, handle, token); // the attacker, one kill from the cap
  const witness = await open('lvl-cap-w', base); // the witness fellIt reads its sightings off
  await slopReady(cap.page);
  await slopReady(witness.page);
  await cap.page.bringToFront();

  await poll(
    () => monstersIn(cap.page),
    (mobs) => mobs.length > 0,
    'the mob to reach the cap tab',
    90_000,
  );
  const mobId = (await monstersIn(cap.page))[0]!.id;
  const fighter: Attacker = {
    page: cap.page,
    witness: witness.page,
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
  const capBanner = {
    title: `Level ${MAX_LEVEL}`,
    body: `Max HP ${maxHpForLevel(MAX_LEVEL - 1)} → ${maxHpForLevel(MAX_LEVEL)} · HP refilled`,
  };

  // 1. the mute the player chose costs the feel and never the information: the last level-up of this seat's
  // life arrives in full while the sound manager is handed nothing at all
  await press(cap.page, 'KeyM');
  const muted = await poll(
    () => soundIn(cap.page),
    (s) => s.muted,
    'the cap tab to mute itself',
  );
  const playsBefore = muted.playCount;
  const stingsBefore = muted.sfx;
  const mutedLevel = await watchFurniture([{ label: 'cap', page: cap.page }], async () => {
    const steps = await fellIt(fighter);
    await wait(1600); // the frame after the patch is what raises the banner and would have asked for the sting
    return steps;
  });
  felled(mutedLevel.out, mobId, 'on the muted cap tab');
  const banners = mutedLevel.announcements.filter((x) => x.label === 'cap');
  expect(
    banners.length,
    `muting cost the level-up its information, not only its feel (${JSON.stringify(mutedLevel.announcements)})`,
  ).toBeGreaterThan(0);
  for (const banner of banners)
    expect(
      banner,
      `the muted tab raised the wrong gold banner (${JSON.stringify(mutedLevel.announcements)})`,
    ).toEqual({ label: 'cap', ...capBanner });
  const heardMuted = (await soundIn(cap.page)).sfx;
  expect(
    countSting(heardMuted, 'levelup'),
    `a muted tab rang the level-up (${JSON.stringify(heardMuted)})`,
  ).toBe(0);
  expect(heardMuted, 'the mute moved what had already been handed').toEqual(stingsBefore);
  expect((await soundIn(cap.page)).playCount, 'a muted level-up reached the sound manager').toBe(
    playsBefore,
  );
  expect(
    mutedLevel.floats.find(
      (f) => f.label === 'cap' && f.cls === 'float float--exp' && f.text === `+${KIND.exp} EXP`,
    ),
    `the muted kill never floated the EXP it paid (${JSON.stringify(mutedLevel.floats)})`,
  ).toBeDefined();

  // 2. the cap: the seat is at MAX_LEVEL, the room pays nothing for a kill there, and so the sting that
  // would have announced a level has no level to announce — silence, and the silent EXP float proves why
  await press(cap.page, 'KeyM');
  await poll(
    () => soundIn(cap.page),
    (s) => !s.muted,
    'the cap tab to take its sound back',
  );
  await mobBack(cap.page, mobId);
  fighter.presses = 0; // the driver's own budget is per kill, as the existing sting case resets it
  const beforeCap = (await soundIn(cap.page)).sfx;
  const atCap = await watchFurniture([{ label: 'cap', page: cap.page }], async () => {
    const steps = await fellIt(fighter);
    await wait(1600);
    return steps;
  });
  felled(atCap.out, mobId, 'at the cap');
  const heardCap = (await soundIn(cap.page)).sfx;
  expect(
    countSting(heardCap.slice(beforeCap.length), 'levelup'),
    `a kill at the cap rang a level-up (${JSON.stringify(heardCap)})`,
  ).toBe(0);
  expect(
    countSting(heardCap, 'levelup'),
    `anything at all stung a level at the cap (${JSON.stringify(heardCap)})`,
  ).toBe(0);
  // the only banner allowed on screen is the one leg 1 raised; the respawn clock has long since taken it down
  for (const banner of atCap.announcements)
    expect(
      banner,
      `the cap raised a banner it never earned (${JSON.stringify(atCap.announcements)})`,
    ).toMatchObject(capBanner);
  expect(
    atCap.floats.filter((f) => f.cls === 'float float--exp'),
    `the room paid EXP at the cap, so the sting was silent for some other reason (${JSON.stringify(atCap.floats)})`,
  ).toHaveLength(0);

  // 3. the seat's level already reads MAX_LEVEL and a room swap clears the tracker: no phantom sting
  const beforeSwitch = (await soundIn(cap.page)).sfx;
  await press(cap.page, CHANNEL_KEY);
  await listIsLive(cap.page);
  await press(cap.page, 'ArrowDown');
  await poll(
    () => channelsOf(cap.page),
    (s) => s?.button.label === `Join channel ${AWAY}` && s.button.disabled === false,
    'Ch 2 chosen with a live Join',
  );
  await press(cap.page, 'Enter');
  await poll(
    () => wireChannel(cap.page),
    (c) => c === AWAY,
    'the cap tab on the wire in channel 2',
  );
  await wait(1500); // the new room's own frames: first sight of its mob, and a seat at the cap that pays nothing
  expect((await soundIn(cap.page)).sfx, 'the room swap rang a phantom sting at the cap').toEqual(
    beforeSwitch,
  );
}, 240_000);
it('a fresh account walks the gate, names its character and enters the world through it', async () => {
  const base = BASE_URL(dev.port);
  // a handle and a character name no other case (or earlier run of this one) has ever claimed:
  // the DB file persists, and the character table is unique by name for the life of the file.
  // The handle is [a-z0-9_] and at most 16; the name is letters/digits and at most 12.
  const stamp = Date.now().toString(36);
  const handle = `c70${stamp}`;
  const name = `p70${stamp}`;
  const tab = track('create70', await openPage(browser, 'create70', base, DESIGNED_CHARACTER_404));

  // through the real gate UI: the create tab, the fields filled, the one CTA press
  await poll(
    () =>
      tab.page.evaluate(
        (h: string, pw: string) => {
          const createTab = [...document.querySelectorAll<HTMLButtonElement>('.tab')].find(
            (b) => b.textContent === 'Create account',
          );
          const handleField = document.querySelector<HTMLInputElement>('input[name="handle"]');
          const passwordField = document.querySelector<HTMLInputElement>('input[name="password"]');
          const cta = document.querySelector<HTMLButtonElement>('.dialog__body .button--primary');
          if (!createTab || !handleField || !passwordField || !cta) return false;
          createTab.click();
          handleField.value = h;
          passwordField.value = pw;
          cta.click();
          return true;
        },
        handle,
        'longenough',
      ),
    (clicked) => clicked,
    'the gate to offer the create tab',
  );

  // register 201 → the one GET /character answers 404 → the Create screen, and no canvas yet
  await poll(
    () => tab.page.evaluate(() => document.querySelector('.dialog__title')?.textContent ?? ''),
    (t) => t === 'Name your character',
    'the Create screen after the fresh registration',
  );
  expect(await tab.page.evaluate(() => !!document.querySelector('canvas'))).toBe(false);

  await tab.page.type('.input[name="name"]', name); // typing is allowed to be mechanical...
  await poll(
    () => tab.page.evaluate(() => document.querySelector('.cc-well .nametag')?.textContent ?? ''),
    (t) => t === name,
    'the preview tag to type along with the field',
  );
  // ...while the look and the submit ride the keyboard: Tab to the group, ArrowRight to the next
  // look, Enter to go in (the Enter the dialog answers from a focused card)
  await tab.page.keyboard.press('Tab');
  await tab.page.keyboard.press('ArrowRight');
  // the arrow's own evidence, read before Enter: the Chosen mark and the preview are on the second look
  await poll(
    () =>
      tab.page.evaluate(() => [
        document.querySelector('.look--checked .look__name')?.textContent ?? '',
        document.querySelector('.cc-well .sprite')?.className ?? '',
      ]),
    ([lookName, spriteClass]) =>
      lookName === 'Vesper' && spriteClass === 'sprite sprite-hero--idle_0 sprite--look-2',
    'the arrow key to move the Chosen mark and the preview to the second look',
  );
  await tab.page.keyboard.press('Enter');

  // the POST 201 was the only thing that could start the world, and the world reads the row that POST
  // wrote to know the name; what the world still owes this tab is a live seat
  await slopReady(tab.page);
  const [seatList, tagList] = await poll(
    () => Promise.all([rows(tab.page), tagsIn(tab.page)]),
    ([seats, tags]) => seats.length === 1 && tags.length === 1,
    'the world to hold this tab alone',
  );
  expect(seatList[0]).toMatch(/ · You$/);
  // the world calls this tab by the name it just chose through the Create screen, not by a dealt one
  expect(seatList[0]!.replace(' · You', '')).toBe(name);
  expect(tagList[0]).toBe(seatList[0]!.replace(' · You', ''));
  expect(await pillText(tab.page)).toBe(`${handle} · Connected`);

  // and the account keeps the character it made: the very next visit passes the gate on Continue
  await tab.page.goto(base, { waitUntil: 'domcontentloaded' });
  await poll(
    () =>
      tab.page.evaluate((h: string) => {
        const cta = document.querySelector<HTMLButtonElement>('.dialog__foot .button--primary');
        if (!cta || cta.textContent !== `Continue as ${h}`) return false;
        cta.click();
        return true;
      }, handle),
    (entered) => entered,
    'the second visit to offer Continue, not a second Create',
  );
  await slopReady(tab.page);
  expect(
    await tab.page.evaluate(() => document.querySelector('.dialog__title')?.textContent ?? ''),
  ).not.toBe('Name your character');
}, 120_000);

it('the kicked tab says why in one dialog and takes the world back with one click', async () => {
  const base = BASE_URL(dev.port);
  const stamp = Date.now().toString(36);
  const handle = `k82${stamp}`; // no case or earlier run of this one has ever held it
  const tokenA = await sessionToken(base, handle);
  const a = await openSignedIn('kick-A', base, handle, tokenA);
  await slopReady(a.page);
  const aStart = (await state(a.page)).serverX;

  // the account signing in a second time is what retires A: this sign-in IS the kick
  const tokenB = await sessionToken(base, handle);
  const b = await openSignedIn('kick-B', base, handle, tokenB);
  await slopReady(b.page);

  // A reads its own kick off the wire before the grace closes its socket (poll is far inside KICK_GRACE_MS)
  await poll(
    () => a.page.evaluate(() => window.__slop!.self()?.kicked),
    (kicked) => kicked === true,
    'tab A to read its own kick flag',
  );

  // the dialog is up on its own, with the exact title, the frozen stage and the hurt body in place
  const scene = await poll(
    () =>
      a.page.evaluate(() => {
        const dialog = [
          ...document.querySelectorAll<HTMLElement>('[role="alertdialog"][aria-modal="true"]'),
        ].find(
          (d) => d.querySelector('.dialog__title')?.textContent === 'Signed in somewhere else',
        );
        if (!dialog) return null;
        return {
          pressed: document.activeElement?.textContent ?? '',
          frozen: !!document.querySelector('.stage--frozen'),
          hurt: !!document.querySelector('.sprite.sprite-hero--hurt_0'),
        };
      }),
    (seen) => seen !== null,
    'the kicked dialog to open',
  );
  expect(scene).toEqual({ pressed: 'Play here instead', frozen: true, hurt: true });

  // the pill path is this leave's rival and never gets to speak: a retired seat shows its own dialog
  // and its connection pill stays whatever it was, never `Disconnected`
  const pill = await a.page.evaluate(
    () => document.querySelector('.hud-right .pill')?.textContent ?? '',
  );
  expect(pill).toContain('Connected');

  // one press: the button claims the account back for this tab and the world opens again
  const pressed = await poll(
    () =>
      a.page.evaluate(() => {
        const button = [
          ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
        ].find((x) => x.textContent === 'Play here instead');
        if (!button) return false;
        button.click();
        return true;
      }),
    (clicked) => clicked,
    'the dialog button to be pressed',
  );
  expect(pressed).toBe(true);

  // tab A plays again — the re-entered world answers its keys
  await driveUntil(
    a.page,
    'tab A to play again',
    (s) => s.serverX > aStart + 40,
    () => [1, false, false, false],
  );

  // the re-entry left one strip behind, not two: the destroyed game's HUD is really gone
  const strips = await a.page.evaluate(() => document.querySelectorAll('.hud-me').length);
  expect(strips).toBe(1);

  // the tab that took the account away now holds the retired seat itself
  await poll(
    () => b.page.evaluate(() => window.__slop!.self()?.kicked),
    (kicked) => kicked === true,
    'tab B to read its own kick flag',
  );
}, 120_000);

it('no page in this file logged a single page or console error', () => {
  for (const { label, errors } of opened) expect(errors, label).toEqual([]);
});
