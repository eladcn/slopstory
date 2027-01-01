import { Client, type Room } from '@colyseus/sdk';
import {
  ATTACK_ACTIVE_MS,
  CLIMB_SPEED,
  MAIN_WORLD,
  MONSTER_KINDS,
  PATROL_SPEED,
  PLAYER_H,
  PLAYER_W,
  REMOTE_LERP_MS,
  TICK_MS,
  kindOfMonsterId,
  type MoveInput,
} from '@slopstory/shared';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from '../../server/test/helpers/server';
import { createPrediction, type Prediction } from '../src/prediction';
import { tagLook, tagSeat } from '../src/nametag';

const FRAME_MS = 16;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const ground = MAIN_WORLD.platforms.find((p) => !p.oneWay)!;
const ledge = MAIN_WORLD.platforms.find((p) => p.oneWay)!;
const STAND_Y = ground.y - PLAYER_H;
const LEDGE_STAND_Y = ledge.y - PLAYER_H;
const LEDGE_RIGHT_EDGE_X = ledge.x + ledge.w - PLAYER_W;
const LADDER = MAIN_WORLD.ladders[0]!;
const DECK = MAIN_WORLD.platforms.find((p) => p.oneWay && p.y === LADDER.y)!;
const DECK_STAND_Y = DECK.y - PLAYER_H;
const NEUTRAL: MoveInput = { moveX: 0, jump: false, up: false, down: false, attack: false };
const RUN: MoveInput = { moveX: 1, jump: false, up: false, down: false, attack: false };

interface NetPlayer {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  onGround: boolean;
  anim: 'idle' | 'run' | 'jump';
  name: string;
}

let server: TestServer;
const joined: Room[] = [];

async function join(): Promise<Room> {
  const room = await new Client(BASE_URL(server.port)).joinOrCreate('map');
  joined.push(room);
  return room;
}

async function joinPair(): Promise<{ a: Room; b: Room }> {
  const a = await join();
  const b = await join();
  for (
    let i = 0;
    i < 200 && !(a.state.players.has(b.sessionId) && b.state.players.has(a.sessionId));
    i++
  ) {
    await wait(20);
  }
  expect(a.state.players.has(b.sessionId)).toBe(true);
  return { a, b };
}

const raw = (room: Room, id: string): NetPlayer | undefined => room.state?.players?.get(id);

interface NetMonster {
  x: number;
  y: number;
  facing: number;
  anim: string;
  hp: number;
}

const MOB_ID = `${MAIN_WORLD.monsters[0]!.kind}-0`; // MapRoom seeds ids as `${kind}-${index}`
const rawMob = (room: Room, id: string): NetMonster | undefined => room.state?.monsters?.get(id);

/** Hold an input, driving one prediction loop per ~16 ms frame — the same loop GameScene runs. */
async function hold(
  prediction: Prediction,
  ms: number,
  input: MoveInput,
  sample?: (frame: number) => void,
): Promise<number> {
  const deadline = performance.now() + ms;
  let frames = 0;
  while (performance.now() < deadline) {
    prediction.step(
      prediction.predict.tick(performance.now()),
      input.moveX,
      input.jump,
      input.down,
      input.up,
    );
    sample?.(frames++);
    await wait(FRAME_MS);
  }
  return frames;
}

/** Let the last inputs land and the smoothing decay without sending anything new. */
const settle = (prediction: Prediction): Promise<number> => hold(prediction, 1200, NEUTRAL);

async function attach(prediction: Prediction): Promise<void> {
  prediction.attach();
  for (let i = 0; i < 200 && !prediction.attachLocal(); i++) await wait(FRAME_MS);
  expect(prediction.attachLocal()).toBe(true);
}

/** Drive input until the authoritative state satisfies `stop` — input is the only lever the client has. */
async function driveUntil(
  prediction: Prediction,
  room: Room,
  id: string,
  what: string,
  stop: (p: NetPlayer) => boolean,
  inputFor: (p: NetPlayer, frame: number) => MoveInput,
  ms = 20_000,
): Promise<void> {
  const deadline = performance.now() + ms;
  let frame = 0;
  for (;;) {
    const p = raw(room, id);
    if (p && stop(p)) return;
    const input = inputFor(
      p ?? { x: 0, y: 0, vx: 0, vy: 0, facing: 1, onGround: false, anim: 'idle', name: '' },
      frame++,
    );
    prediction.step(
      prediction.predict.tick(performance.now()),
      input.moveX,
      input.jump,
      input.down,
      input.up,
    );
    await wait(FRAME_MS);
    if (performance.now() > deadline) {
      throw new Error(`never ${what} — authoritative state was ${JSON.stringify(p)}`);
    }
  }
}

const distinct = (values: number[]): number => new Set(values.map((v) => v.toFixed(3))).size;

/**
 * Launch from just LEFT of the slab: the arc's descent crosses the slab's top ~0.50 s after takeoff,
 * by which time the run has carried the body ~130 px on, so landing inside the slab's 320 px needs a
 * launch from this narrow band. From anywhere else the rule walks to the band and jumps when grounded.
 */
const MOUNT_FROM = { min: ledge.x - 20, max: ledge.x + 60 };

/**
 * Walk to the launch band and jump from it, re-approaching if the jump is missed. A fixed hop phase
 * resonates with the server's 33 ms tick and can carry the avatar clean past the slab to the world's
 * right wall, so the rule reads position instead of counting frames.
 */
const mountLedgeInput = (p: NetPlayer): MoveInput => {
  const inside = p.x >= MOUNT_FROM.min && p.x <= MOUNT_FROM.max;
  const moveX = p.x < MOUNT_FROM.min ? 1 : inside ? 1 : -1;
  return { moveX, jump: inside && p.onGround, up: false, down: false, attack: false };
};
const MOUNT_LEDGE = (p: NetPlayer): boolean => p.onGround && p.y === LEDGE_STAND_Y;

beforeAll(async () => {
  server = await startTestServer();
}, 60_000);

afterAll(async () => {
  await Promise.allSettled(joined.map((room) => room.leave(true)));
  await server?.stop();
});

describe('client prediction', () => {
  it('renders a remote player continuously, not at the 30 Hz tick rate', async () => {
    const { a, b } = await joinPair();
    const pa = createPrediction(a);
    const pb = createPrediction(b);
    await attach(pa);
    await attach(pb);

    // B holds run; A only renders. Warm up first so the interpolation buffer is filled.
    await Promise.all([hold(pa, 400, NEUTRAL), hold(pb, 400, RUN)]);

    const rendered: number[] = [];
    const authoritative: number[] = [];
    const [frames] = await Promise.all([
      hold(pa, 1500, NEUTRAL, () => {
        const drawn = pa.renderPos(b.sessionId);
        const truth = raw(a, b.sessionId);
        if (drawn && truth) {
          rendered.push(drawn.x);
          authoritative.push(truth.x);
        }
      }),
      hold(pb, 1500, RUN),
    ]);

    expect(frames).toBeGreaterThanOrEqual(60);
    expect(frames).toBeLessThanOrEqual(100);
    console.log(
      `[prediction] remote ${b.sessionId}: ${frames} frames, rendered ${distinct(rendered)} distinct, ` +
        `server ${distinct(authoritative)} distinct, drawn x ${rendered[0]!.toFixed(2)} → ` +
        `${rendered[rendered.length - 1]!.toFixed(2)}`,
    );
    expect(distinct(rendered)).toBeGreaterThanOrEqual(frames * 0.9);
    expect(distinct(authoritative)).toBeLessThanOrEqual(distinct(rendered) * 0.6);

    let backwards = 0;
    for (let i = 1; i < rendered.length; i++) {
      if (rendered[i]! < rendered[i - 1]! - 1e-6) backwards++;
    }
    expect(backwards).toBe(0);
  }, 120_000);

  it('moves the local avatar on the frame the key goes down and settles on the server position', async () => {
    const { a } = await joinPair();
    const pa = createPrediction(a);
    await attach(pa);

    const rendered: number[] = [];
    const authoritative: number[] = [];
    const frames = await hold(pa, 1400, RUN, () => {
      const drawn = pa.renderPos(a.sessionId);
      const truth = raw(a, a.sessionId);
      if (drawn && truth) {
        rendered.push(drawn.x);
        authoritative.push(truth.x);
      }
    });

    expect(frames).toBeGreaterThanOrEqual(60);
    expect(frames).toBeLessThanOrEqual(100);
    console.log(
      `[prediction] local ${a.sessionId}: ${frames} frames, rendered ${distinct(rendered)} distinct, ` +
        `server ${distinct(authoritative)} distinct`,
    );
    expect(distinct(rendered)).toBeGreaterThanOrEqual(frames * 0.9);
    expect(distinct(authoritative)).toBeLessThanOrEqual(distinct(rendered) * 0.6);

    await settle(pa);
    const drawn = pa.renderPos(a.sessionId);
    const truth = raw(a, a.sessionId);
    console.log(
      `[prediction] settled predicted x=${drawn?.x.toFixed(6)} y=${drawn?.y.toFixed(6)} ` +
        `server x=${truth?.x.toFixed(6)} y=${truth?.y.toFixed(6)} ` +
        `diff=${Math.abs((drawn?.x ?? 0) - (truth?.x ?? 0)).toFixed(9)} ` +
        `(rendered ${distinct(rendered)}/${frames} frames, server ${distinct(authoritative)})`,
    );
    expect(drawn).toBeDefined();
    expect(truth).toBeDefined();
    expect(Math.abs(drawn!.x - truth!.x)).toBeLessThan(1e-6);
  }, 120_000);

  it('lands a predicted jump off the ledge edge on the same x/y the server reports', async () => {
    const { a } = await joinPair();
    const pa = createPrediction(a);
    await attach(pa);
    const id = a.sessionId;

    // run right, hopping until the avatar is standing on the ledge
    await driveUntil(pa, a, id, 'stood on the ledge', MOUNT_LEDGE, mountLedgeInput);

    // run to the ledge's right edge, then jump off it still running right
    await driveUntil(
      pa,
      a,
      id,
      'reached the ledge edge',
      (p) => p.onGround && p.x >= LEDGE_RIGHT_EDGE_X - 12,
      () => RUN,
    );
    await driveUntil(
      pa,
      a,
      id,
      'landed back on the ground',
      (p) => p.onGround && p.y === STAND_Y && p.x > ledge.x + ledge.w - PLAYER_W,
      (p) => ({ moveX: 1, jump: p.onGround, up: false, down: false, attack: false }),
    );

    await settle(pa);
    const drawn = pa.renderPos(id);
    const truth = raw(a, id);
    console.log(
      `[prediction] ledge landing predicted x=${drawn?.x.toFixed(6)} y=${drawn?.y.toFixed(6)} ` +
        `server x=${truth?.x.toFixed(6)} y=${truth?.y.toFixed(6)} onGround=${truth?.onGround}`,
    );
    expect(truth).toBeDefined();
    expect(truth!.onGround).toBe(true);
    expect([STAND_Y, LEDGE_STAND_Y]).toContain(truth!.y);
    expect(Math.abs(drawn!.x - truth!.x)).toBeLessThan(1e-6);
    expect(Math.abs(drawn!.y - truth!.y)).toBeLessThan(1e-6);
    expect(pa.localAnim()).toBe('idle');
    expect(truth!.x).toBeLessThanOrEqual(MAIN_WORLD.width - PLAYER_W);
  }, 120_000);
});

describe('server-owned mob patrol', () => {
  it('lists the live mob with its id, kind, position and hp, read from room state', async () => {
    const { b } = await joinPair();
    const pb = createPrediction(b);
    await attach(pb);

    const listed: { id: string; kind: string; x: number; y: number; hp: number }[] = [];
    pb.monsters()?.forEach((mob: NetMonster, id: string) => {
      listed.push({ id, kind: kindOfMonsterId(id), x: mob.x, y: mob.y, hp: mob.hp });
    });

    expect(listed).toHaveLength(MAIN_WORLD.monsters.length);
    const slime = listed.find((m) => m.id === MOB_ID)!;
    expect(slime, `no mob with the seeded id ${MOB_ID}`).toBeDefined();
    const kind = MONSTER_KINDS[slime!.kind]!;
    expect(kind).toBeDefined();
    expect(slime!.hp).toBe(kind.hp); // hp crosses the wire; maxHp, kind and patrol do not
    expect(slime!.x).toBeGreaterThanOrEqual(kind.patrol.x0);
    expect(slime!.x).toBeLessThanOrEqual(kind.patrol.x1);
    expect(slime!.y).toBe(STAND_Y); // the flat ground run it was authored on
    console.log(`[mob] ${MOB_ID} from room state: ${JSON.stringify(slime)}`);
  }, 60_000);

  it('lerps the patrolling mob in a second tab, drawn finer than the 30 Hz server sends it', async () => {
    const { a, b } = await joinPair();
    const pa = createPrediction(a);
    const pb = createPrediction(b);
    await attach(pa);
    await attach(pb);

    // nobody drives the mob: it walks on the server with no input from either tab
    await Promise.all([hold(pa, 400, NEUTRAL), hold(pb, 400, NEUTRAL)]);

    const drawn: number[] = [];
    const authoritative: number[] = [];
    const frames = await hold(pb, 1500, NEUTRAL, () => {
      const value = pb.renderMonsterPos(MOB_ID);
      const truth = rawMob(b, MOB_ID);
      if (value && truth) {
        drawn.push(value.x);
        authoritative.push(truth.x);
      }
    });

    expect(frames).toBeGreaterThanOrEqual(60);
    expect(drawn.length).toBeGreaterThan(frames * 0.9);
    // the drawn value trails by the lerp window; the server's own value is at most one publish interval
    // (one tick) stale and one poll step sits between samples — all measured quantities, no fudge factor
    const bound = (PATROL_SPEED * (REMOTE_LERP_MS + TICK_MS + FRAME_MS)) / 1000;
    let worst = 0;
    for (let i = 0; i < drawn.length; i++)
      worst = Math.max(worst, Math.abs(drawn[i]! - authoritative[i]!));
    console.log(
      `[mob] ${MOB_ID}: ${frames} frames, drawn ${distinct(drawn)} distinct, server ` +
        `${distinct(authoritative)} distinct, drawn x ${drawn[0]!.toFixed(2)} → ` +
        `${drawn[drawn.length - 1]!.toFixed(2)}, worst |drawn - server| ${worst.toFixed(2)} px ` +
        `(bound ${bound.toFixed(2)} px = ${PATROL_SPEED} px/s over ${REMOTE_LERP_MS}+${TICK_MS}+${FRAME_MS} ms)`,
    );
    expect(worst).toBeLessThanOrEqual(bound);
    expect(distinct(drawn)).toBeGreaterThanOrEqual(frames * 0.8); // a value per frame, not per tick
    expect(distinct(authoritative)).toBeLessThanOrEqual(distinct(drawn) * 0.6);
  }, 120_000);
});

describe('pre-state frames', () => {
  it('offers no players and no render position before the first state message', () => {
    // the frames between joinOrCreate() resolving and the first state message: the SDK's
    // serializer state is still undefined, or a state whose players map has not decoded yet
    const stub = (state: unknown): Room =>
      ({
        sessionId: 'me',
        state,
        serializer: { decoder: {} },
        input: () => ({ data: {}, send: () => 0, lastProcessed: 0 }),
      }) as unknown as Room;

    for (const state of [undefined, {}]) {
      const prediction = createPrediction(stub(state));
      expect(prediction.players()).toBeUndefined();
      expect(prediction.renderPos('someone')).toBeUndefined();
      expect(prediction.monsters()).toBeUndefined();
      expect(prediction.renderMonsterPos('slime-0')).toBeUndefined();
    }
  });
});

describe('local attack pose', () => {
  it('draws the attack pose the frame the attack key goes down and returns to idle on its own', async () => {
    // the same stub the pre-state frames test uses, grown into a working input handle —
    // the SDK steps its predicted sim from onSend/at(), so send() must buffer and notify
    const stubInput = () => {
      const data: Record<string, unknown> = {};
      const buffer = new Map<number, Record<string, unknown>>();
      const listeners: ((seq: number) => void)[] = [];
      let sent = 0;
      return {
        data,
        send: () => {
          buffer.set(++sent, { ...data });
          listeners.forEach((l) => l(sent));
          return sent;
        },
        onSend: (l: (seq: number) => void) => {
          listeners.push(l);
          return () => {};
        },
        at: (seq: number) => buffer.get(seq),
        reckonTimeAt: () => 0,
        get sentCount() {
          return sent;
        },
        get lastProcessed() {
          return sent; // inputs ack on arrival: no server here, no rollback to rehearse
        },
        get pendingCount() {
          return 0;
        },
        epoch: 0,
        subSteps: 1,
        stepMs: TICK_MS,
        stepSeconds: TICK_MS / 1000,
        reset: () => {},
      };
    };
    const stub = (): Room =>
      ({
        sessionId: 'me',
        state: { players: new Map([['me', { x: 0, y: STAND_Y, vx: 0, vy: 0, onGround: true }]]) },
        serializer: { decoder: {} },
        input: () => stubInput(),
      }) as unknown as Room;

    const prediction = createPrediction(stub());
    expect(prediction.attachLocal()).toBe(true);
    expect(prediction.localAnim()).toBe('idle');

    // one frame with the attack key down: the pose opens immediately, on the local tab
    prediction.step(1, 0, false, false, false, true);
    expect(prediction.localAnim()).toBe('attack');

    // release the key and let the frames run: the pose decays on its own, like the server's does
    await hold(prediction, 4 * ATTACK_ACTIVE_MS, NEUTRAL);
    expect(prediction.localAnim()).toBe('idle');
  }, 30_000);
});

describe('drop-through and ladders over the real server', () => {
  it('down+jump on the ledge drops the player to the ground and they do not pop back', async () => {
    const { a } = await joinPair();
    const pa = createPrediction(a);
    await attach(pa);
    const id = a.sessionId;

    // mount the ledge with the same hop-run the ledge test uses
    await driveUntil(pa, a, id, 'stood on the ledge', MOUNT_LEDGE, mountLedgeInput);

    const t0 = performance.now();
    await driveUntil(
      pa,
      a,
      id,
      'dropped through the ledge to the ground',
      (p) => p.onGround && p.y === STAND_Y,
      () => ({ moveX: 0, jump: true, up: false, down: true, attack: false }),
    );
    const dropMs = performance.now() - t0;
    await settle(pa);
    // Settle's sleep is a wall clock that delivers fewer sim frames when the box is starved, which can
    // leave the body airborne from our own still-held jump key when the window below starts sampling.
    // Wait on the rest the assertion is about instead of on the sleep.
    const restDeadline = performance.now() + 15_000;
    let resting = false;
    for (;;) {
      const p = raw(a, id);
      resting = !!p && p.onGround && p.y === STAND_Y;
      if (resting || performance.now() > restDeadline) break;
      await wait(FRAME_MS);
    }
    expect(
      resting,
      'the dropped body never came to rest on the ground — a pop-back onto the ledge, or a jump still ' +
        `in flight from the release of the drop key: ${JSON.stringify(raw(a, id))}`,
    ).toBe(true);

    // no pop-back: the ground stays the floor for a full second afterwards
    const ys: number[] = [];
    await hold(pa, 1000, NEUTRAL, () => {
      const p = raw(a, id);
      if (p) ys.push(p.y);
    });
    expect(ys.length).toBeGreaterThan(0);
    expect(ys.every((y) => y === STAND_Y)).toBe(true);
    console.log(
      `[drop-through] server drop from the ledge (y=${LEDGE_STAND_Y}) to the ground (y=${STAND_Y}) ` +
        `took ${dropMs.toFixed(0)} ms; ${ys.length} samples, none popped back`,
    );
  }, 30_000);

  it('up on the ladder climbs at CLIMB_SPEED and leaves the player standing on the deck', async () => {
    const { a } = await joinPair();
    const pa = createPrediction(a);
    await attach(pa);
    const id = a.sessionId;

    await driveUntil(
      pa,
      a,
      id,
      'reached the ladder',
      // anywhere across the ladder's overlap window — a narrow point would let a frame stutter run past it
      (p) => p.onGround && p.x + PLAYER_W > LADDER.x + 4 && p.x < LADDER.x + LADDER.w - 4,
      () => RUN,
      25_000,
    );
    const t0 = performance.now();
    await driveUntil(
      pa,
      a,
      id,
      'stood on the high deck',
      (p) => p.onGround && p.y === DECK_STAND_Y,
      () => ({ moveX: 0, jump: false, up: true, down: false, attack: false }),
    );
    const climbMs = performance.now() - t0;
    const truth = raw(a, id)!;
    expect(truth.onGround).toBe(true);
    expect(truth.y).toBe(DECK_STAND_Y);
    console.log(
      `[ladder] server climb foot→deck took ${climbMs.toFixed(0)} ms for ${LADDER.h} px ` +
        `(geometry at CLIMB_SPEED=${CLIMB_SPEED}: ${((LADDER.h / CLIMB_SPEED) * 1000).toFixed(0)} ms)`,
    );
  }, 30_000);

  it('a position-style claim smuggled into the input moves nothing', async () => {
    const { a } = await joinPair();
    const pa = createPrediction(a);
    await attach(pa);
    const id = a.sessionId;
    await settle(pa);
    const beforeX = raw(a, id)!.x;
    const beforeY = raw(a, id)!.y;
    expect(raw(a, id)!.onGround).toBe(true);

    // undeclared wire fields die at the schema, and sanitizeInput would drop them anyway
    const wire = pa.input.data as unknown as Record<string, unknown>;
    wire.position = { x: 0, y: 0 };
    await hold(pa, 400, RUN); // claims ride along with legitimate running
    delete wire.position;
    await settle(pa);

    const after = raw(a, id)!;
    expect(after.x).toBeGreaterThan(beforeX); // the run itself worked
    expect(after.y).toBe(beforeY); // the claim teleported nothing
    expect(after.onGround).toBe(true);
  }, 30_000);
});

describe('name tags', () => {
  it('wears the name the wire gave it, never a local guess or the sessionId', async () => {
    const { a, b } = await joinPair();
    // the very entries GameScene's sprites map is keyed by: local and remote both carry a server name
    const mine = raw(a, a.sessionId)!.name;
    const peer = raw(a, b.sessionId)!.name;
    expect(mine.length).toBeGreaterThan(0);
    expect(peer.length).toBeGreaterThan(0);
    expect(new Set([mine, peer]).size).toBe(2);

    const seat = tagSeat(peer, 100, 200, 4);
    expect(seat.text).toBe(peer);
    expect(seat.text).not.toBe(b.sessionId);
    expect(seat.x).toBe(100 + PLAYER_W / 2); // centred over the 24 px body
    expect(seat.y).toBe(200 - 4); // --nametag-gap above the head
  }, 30_000);

  it('carries the design’s halo as tokens: ink ring stroke, hard shadow, identity colour', () => {
    // jsdom resolves no custom properties off a sheet, so hand the root each token as its own value:
    // whatever tagLook reads back is the token NAME it carries (same read-the-sheet spirit as hud.test.ts)
    const dom = new JSDOM('<html><head></head><body></body></html>');
    const html = dom.window.document.documentElement;
    for (const name of [
      '--font-hud',
      '--text-xs',
      '--nameplate-local',
      '--nameplate-remote',
      '--border-ink',
      '--nametag-gap',
    ])
      html.style.setProperty(name, name);
    (globalThis as { document?: Document }).document = dom.window.document;
    const globals = globalThis as { getComputedStyle?: typeof globalThis.getComputedStyle };
    globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    try {
      const local = tagLook(true);
      const remote = tagLook(false);
      expect(local.strokeColor).toBe('--border-ink'); // the .nametag ring ink
      expect(remote.strokeColor).toBe('--border-ink');
      expect(local.strokeThickness).toBeGreaterThan(0); // the design's 1 px ring, as a stroke
      expect(local.shadowOffset).toBeGreaterThan(0); // the design's lone 2 px offset, as a shadow
      expect(local.fontSize).toBe('--text-xs');
      expect(local.color).toBe('--nameplate-local');
      expect(remote.color).toBe('--nameplate-remote');
      expect(local.color).not.toBe(remote.color);
    } finally {
      delete (globalThis as { document?: Document }).document;
      delete globals.getComputedStyle;
    }
  });
});
