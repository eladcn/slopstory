import { describe, expect, it } from 'vitest';
import {
  CLIMB_SPEED,
  GRAVITY,
  MAIN_WORLD,
  PLAYER_H,
  PLAYER_W,
  RUN_SPEED,
  TICK_MS,
  playerAnim,
  sanitizeInput,
  stepPlayer,
} from '../src/index';
import type { MoveInput, PlayerSim } from '../src/index';

const dt = TICK_MS / 1000;
const GROUND_Y = 640 - PLAYER_H;
const NO_INPUT: MoveInput = { moveX: 0, jump: false, up: false, down: false, attack: false };
const JUMP: MoveInput = { moveX: 0, jump: true, up: false, down: false, attack: false };
const RUN_RIGHT: MoveInput = { moveX: 1, jump: false, up: false, down: false, attack: false };
const RUN_LEFT: MoveInput = { moveX: -1, jump: false, up: false, down: false, attack: false };
const UP: MoveInput = { moveX: 0, jump: false, up: true, down: false, attack: false };
const DOWN: MoveInput = { moveX: 0, jump: false, up: false, down: true, attack: false };
const DROP: MoveInput = { moveX: 0, jump: true, up: false, down: true, attack: false };
const LEDGE = MAIN_WORLD.platforms.find((pl) => pl.oneWay);
if (!LEDGE) throw new Error('MAIN_WORLD needs an elevated one-way platform to jump on');
const LEDGE_Y = LEDGE.y - PLAYER_H;
const LADDER = MAIN_WORLD.ladders[0];
if (!LADDER) throw new Error('MAIN_WORLD needs a ladder');
const DECK = MAIN_WORLD.platforms.find((pl) => pl.oneWay && pl.y === LADDER.y);
if (!DECK) throw new Error("the ladder's top y must be a one-way platform's top y");
const DECK_Y = DECK.y - PLAYER_H;
const LADDER_X = LADDER.x + LADDER.w / 2 - PLAYER_W / 2;

function sim(x: number = MAIN_WORLD.spawn.x, y: number = MAIN_WORLD.spawn.y): PlayerSim {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    onGround: true,
    facing: 1,
    prevJump: false,
    dropThroughLeftMs: 0,
    climbing: false,
    prevAttack: false,
    attackLeftMs: 0,
    attackCooldownLeftMs: 0,
    swingId: 0,
    hitThisSwing: new Set<string>(),
  };
}

/** Drive stepPlayer the way the server does: fixed dt, no wall clock. */
function simulate(p: PlayerSim, input: MoveInput, seconds: number): PlayerSim {
  for (let i = 0; i < Math.round((seconds * 1000) / TICK_MS); i++)
    stepPlayer(p, input, MAIN_WORLD, dt);
  return p;
}

describe('stepPlayer', () => {
  it('runs right at RUN_SPEED and faces right', () => {
    const p = simulate(sim(), RUN_RIGHT, 1);
    expect(p.x - MAIN_WORLD.spawn.x).toBeGreaterThan(RUN_SPEED * 0.9);
    expect(p.x - MAIN_WORLD.spawn.x).toBeLessThan(RUN_SPEED * 1.1);
    expect(p.facing).toBe(1);
  });

  it('runs left at RUN_SPEED and faces left', () => {
    const start = 1000;
    const p = simulate(sim(start), RUN_LEFT, 1);
    expect(start - p.x).toBeGreaterThan(RUN_SPEED * 0.9);
    expect(start - p.x).toBeLessThan(RUN_SPEED * 1.1);
    expect(p.facing).toBe(-1);
  });

  it('falls and lands exactly on the ground with vy 0', () => {
    const p = sim(500, GROUND_Y - 200);
    p.onGround = false;
    simulate(p, NO_INPUT, 2);
    expect(p.y).toBe(GROUND_Y);
    expect(p.vy).toBe(0);
    expect(p.onGround).toBe(true);
  });

  it('keeps y when standing still on the ground', () => {
    const p = sim();
    simulate(p, NO_INPUT, 2);
    expect(p.y).toBe(GROUND_Y);
    expect(p.onGround).toBe(true);
  });

  it('clamps at the right world edge and never beyond', () => {
    const p = sim();
    simulate(p, RUN_RIGHT, 60);
    expect(p.x).toBe(MAIN_WORLD.width - PLAYER_W);
  });

  it('clamps at the left world edge and never beyond', () => {
    const p = sim();
    simulate(p, RUN_LEFT, 60);
    expect(p.x).toBe(0);
  });

  it('jumps off the ground, rises, and lands back on the same spot', () => {
    const p = sim(500);
    let apex = p.y;
    stepPlayer(p, JUMP, MAIN_WORLD, dt);
    for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++) {
      simulate(p, NO_INPUT, dt);
      apex = Math.min(apex, p.y);
    }
    expect(GROUND_Y - apex).toBeGreaterThan(80); // apex well above the surface
    expect(p.y).toBe(GROUND_Y);
    expect(p.vy).toBe(0);
    expect(p.onGround).toBe(true);
    expect(p.x).toBe(500); // a straight jump never drifts sideways
  });

  it('rejects a second jump: held through the arc, mashed at the apex, still held on the ground', () => {
    const p = sim(500);
    let air = 0;
    let launches = 0;
    let rising = true;
    const tick = (i: number, heldKey: boolean) => {
      const jump = heldKey || i === 0 || rising || i % 2 === 0; // held on the rise, mashed every tick from the apex down
      const before = p.vy;
      stepPlayer(p, { moveX: 0, jump, up: false, down: false, attack: false }, MAIN_WORLD, dt);
      if (p.vy >= 0) rising = false;
      if (before >= 0 && p.vy < 0) launches++; // only a launch can turn vy negative again
      if (!p.onGround) air++;
    };
    for (let i = 0; i < Math.round(2 / dt) && !(air > 0 && p.onGround); i++) tick(i, false);
    expect(air).toBeGreaterThan(10);
    expect(air).toBeLessThan(35); // one arc of air time (~22 ticks), not two
    expect(p.y).toBe(GROUND_Y);
    for (let i = 0; i < Math.round(1 / dt); i++) tick(i, true); // the key is never released after landing
    expect(launches).toBe(1); // the launch on the very first tick, and nothing after it
    expect(p.onGround).toBe(true);
    expect(p.y).toBe(GROUND_Y);
    expect(p.vy).toBe(0);
  });

  it('lands on a surface when jumping off the platform edge running right', () => {
    const p = sim(LEDGE.x + LEDGE.w - PLAYER_W - 16, LEDGE_Y);
    let air = 0;
    for (let i = 0; i < Math.round(3 / dt); i++) {
      stepPlayer(
        p,
        { moveX: 1, jump: air === 0, up: false, down: false, attack: false },
        MAIN_WORLD,
        dt,
      );
      if (!p.onGround) air++;
      if (air > 0 && p.onGround) break;
    }
    expect(p.onGround).toBe(true);
    expect([LEDGE_Y, GROUND_Y]).toContain(p.y); // on a surface, never below or inside one
  });

  it('lands on a surface when jumping off the platform edge running left', () => {
    const p = sim(LEDGE.x + 16, LEDGE_Y);
    let air = 0;
    for (let i = 0; i < Math.round(3 / dt); i++) {
      stepPlayer(
        p,
        { moveX: -1, jump: air === 0, up: false, down: false, attack: false },
        MAIN_WORLD,
        dt,
      );
      if (!p.onGround) air++;
      if (air > 0 && p.onGround) break;
    }
    expect(p.onGround).toBe(true);
    expect([LEDGE_Y, GROUND_Y]).toContain(p.y);
  });

  it('falls to the ground when running off the platform edge without jumping', () => {
    const p = sim(LEDGE.x + LEDGE.w - PLAYER_W - 4, LEDGE_Y);
    let left = false;
    for (let i = 0; i < Math.round(3 / dt); i++) {
      stepPlayer(p, RUN_RIGHT, MAIN_WORLD, dt);
      if (!p.onGround) {
        left = true;
        expect(playerAnim(p)).toBe('jump'); // walking off an edge reads as airborne, not running
      }
      if (left && p.onGround) break;
    }
    expect(left).toBe(true);
    expect(p.y).toBe(GROUND_Y);
    expect(p.onGround).toBe(true);
    expect(p.vy).toBe(0);
  });

  it('passes through the platform from below instead of snapping up onto it', () => {
    const x = LEDGE.x + LEDGE.w / 2 - PLAYER_W / 2;
    const p = sim(x);
    simulate(p, NO_INPUT, 1);
    expect(p.y).toBe(GROUND_Y); // a slab whose top is above the feet is not a floor
    stepPlayer(p, JUMP, MAIN_WORLD, dt);
    for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++) simulate(p, NO_INPUT, dt);
    expect(p.onGround).toBe(true);
    expect(p.y).toBe(LEDGE_Y); // rose through the slab and landed on top of it
    expect(p.x).toBe(x);
  });

  it('lands back on the platform it left, jump after jump, without drifting or sinking', () => {
    const startX = LEDGE.x + LEDGE.w / 2 - PLAYER_W / 2;
    const p = sim(startX, LEDGE_Y);
    for (let jump = 0; jump < 4; jump++) {
      stepPlayer(p, JUMP, MAIN_WORLD, dt);
      expect(p.onGround).toBe(false);
      for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++) simulate(p, NO_INPUT, dt);
      expect(p.onGround).toBe(true);
      expect(p.y).toBe(LEDGE_Y);
      expect(p.x).toBe(startX);
    }
  });

  it('reads run on the platform, jump at the apex and idle once stood still on the ground', () => {
    const p = sim(LEDGE.x + LEDGE.w - PLAYER_W - 40, LEDGE_Y);
    simulate(p, RUN_RIGHT, 0.1);
    expect(p.onGround).toBe(true);
    expect(playerAnim(p)).toBe('run');

    stepPlayer(p, { moveX: 1, jump: true, up: false, down: false, attack: false }, MAIN_WORLD, dt);
    let apex = p.y;
    let apexAnim: string | undefined;
    for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++) {
      const rising = p.vy < 0;
      stepPlayer(p, RUN_RIGHT, MAIN_WORLD, dt);
      if (rising && p.vy >= 0 && apexAnim === undefined) apexAnim = playerAnim(p);
      apex = Math.min(apex, p.y);
    }
    expect(apexAnim).toBe('jump');
    expect(LEDGE_Y - apex).toBeGreaterThan(80);
    expect(p.y).toBe(GROUND_Y); // ran off the edge on the way down and landed on the ground

    simulate(p, NO_INPUT, 0.5);
    expect(p.onGround).toBe(true);
    expect(playerAnim(p)).toBe('idle');
  });

  it('drops through a one-way platform once on down+jump and lands on what is below', () => {
    const p = sim(LEDGE.x + LEDGE.w / 2 - PLAYER_W / 2, LEDGE_Y);
    stepPlayer(p, DROP, MAIN_WORLD, dt);
    expect(p.onGround).toBe(false);
    expect(p.dropThroughLeftMs).toBeGreaterThan(0);
    expect(p.y).toBeGreaterThan(LEDGE_Y + 1); // shoved below the slab top, gravity already pulling
    let bounced = false;
    for (let i = 0; i < Math.round(3 / dt) && !(p.onGround && p.vy === 0); i++) {
      stepPlayer(p, DROP, MAIN_WORLD, dt); // keys stay held: the edge must not re-fire
      if (p.y === LEDGE_Y) bounced = true;
    }
    expect(bounced).toBe(false); // no bounce back up onto the slab it left
    expect(p.onGround).toBe(true);
    expect(p.y).toBe(GROUND_Y); // landed on the ground below
    simulate(p, DROP, 0.5); // still held on solid ground: nothing re-fires
    expect(p.y).toBe(GROUND_Y);
    console.log(
      `[drop-through] fell from the ledge (top y=${LEDGE.y}) to the ground (surface y=640), ` +
        `one press, no bounce-back`,
    );
  });

  it('consumes the drop: every one-way needs a fresh down+jump, down alone never drops', () => {
    const p = sim(LEDGE.x + LEDGE.w / 2 - PLAYER_W / 2, LEDGE_Y);
    stepPlayer(p, DROP, MAIN_WORLD, dt);
    simulate(p, NO_INPUT, 2);
    expect(p.y).toBe(GROUND_Y);
    expect(p.dropThroughLeftMs).toBe(0); // the window is spent
    stepPlayer(p, JUMP, MAIN_WORLD, dt); // no down: the slab catches them again from above
    for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++) simulate(p, NO_INPUT, dt);
    expect(p.y).toBe(LEDGE_Y);
    simulate(p, DOWN, 1); // holding down without jump never opens the slab
    expect(p.y).toBe(LEDGE_Y);
    expect(p.dropThroughLeftMs).toBe(0);
    stepPlayer(p, DROP, MAIN_WORLD, dt); // a fresh press drops through this one too
    simulate(p, NO_INPUT, 2);
    expect(p.y).toBe(GROUND_Y);
  });

  it('one-way platforms block from above: falling onto the ledge lands on top of it', () => {
    const p = sim(LEDGE.x + LEDGE.w / 2 - PLAYER_W / 2, LEDGE_Y - 150);
    p.onGround = false;
    simulate(p, NO_INPUT, 2);
    expect(p.y).toBe(LEDGE_Y);
    expect(p.vy).toBe(0);
    expect(p.onGround).toBe(true);
  });

  it('grabs a ladder only with up: overlap, down, landing and running past never climb', () => {
    const p = sim(LADDER_X, GROUND_Y);
    simulate(p, DOWN, 1); // overlapping the ladder, down held: stands still, does not climb
    expect(p.climbing).toBe(false);
    expect(p.y).toBe(GROUND_Y);

    const q = sim(LADDER_X, GROUND_Y - 100); // lands on the ground inside the ladder's box
    q.onGround = false;
    simulate(q, NO_INPUT, 2);
    expect(q.y).toBe(GROUND_Y);
    expect(q.climbing).toBe(false); // landing never grabs

    const r = sim(LADDER_X + 400, GROUND_Y); // up pressed far from any ladder
    simulate(r, UP, 1);
    expect(r.climbing).toBe(false);
    expect(r.y).toBe(GROUND_Y);

    const run = sim(LADDER.x - 100, GROUND_Y); // run through the ladder's column
    simulate(run, RUN_RIGHT, 1);
    expect(run.climbing).toBe(false);
    expect(run.x).toBeGreaterThan(LADDER.x + LADDER.w); // never stopped by the ladder
  });

  it('climbs at a constant speed: equal dy every step', () => {
    const p = sim(LADDER_X, GROUND_Y);
    stepPlayer(p, UP, MAIN_WORLD, dt); // the grab itself
    expect(p.climbing).toBe(true);
    const ys = [p.y];
    for (let i = 0; i < 10; i++) {
      stepPlayer(p, UP, MAIN_WORLD, dt);
      ys.push(p.y);
    }
    const deltas = ys.slice(1).map((y, i) => ys[i]! - y); // +y is down, so climbing gives positive deltas
    expect(deltas).toHaveLength(10);
    for (const d of deltas) expect(d).toBeCloseTo(CLIMB_SPEED * dt, 10);
    expect(new Set(deltas.map((d) => d.toFixed(9))).size).toBe(1);
  });

  it('climbing to the ladder top exits standing on the platform it serves', () => {
    const p = sim(LADDER_X, GROUND_Y);
    let steps = 0;
    do {
      stepPlayer(p, UP, MAIN_WORLD, dt);
      steps++;
    } while (!p.onGround && steps < Math.round(30 / dt));
    expect(p.climbing).toBe(false);
    expect(p.onGround).toBe(true);
    expect(p.y).toBe(DECK_Y); // standing on the platform whose top is the ladder's top
    expect(p.x + PLAYER_W).toBeGreaterThan(DECK.x);
    expect(p.x).toBeLessThan(DECK.x + DECK.w);
    const duration = steps * dt;
    console.log(
      `[ladder] foot-to-deck climb measured ${duration.toFixed(2)} s for ${LADDER.h} px ` +
        `at CLIMB_SPEED=${CLIMB_SPEED} px/s`,
    );
    expect(duration).toBeLessThan(3);
  });

  it('releasing a climb with jump becomes a normal jump', () => {
    const p = sim(LADDER_X, GROUND_Y);
    simulate(p, UP, 0.3); // mid-climb
    expect(p.climbing).toBe(true);
    expect(p.onGround).toBe(false);
    const before = p.y;
    stepPlayer(p, { moveX: 0, jump: true, up: false, down: false, attack: false }, MAIN_WORLD, dt);
    expect(p.climbing).toBe(false);
    expect(p.vy).toBeLessThan(-500); // a launch at jump strength, not the climb speed
    let apex = p.y;
    for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++) {
      stepPlayer(p, NO_INPUT, MAIN_WORLD, dt);
      apex = Math.min(apex, p.y);
    }
    expect(before - apex).toBeGreaterThan(80); // the full ~103 px jump arc
    expect(p.onGround).toBe(true);
    expect(p.y).toBe(GROUND_Y); // fell back to the ground, deck top was out of the arc's reach
  });

  it('leaving the ladder mid-climb resumes gravity on the same step', () => {
    const p = sim(LADDER_X, GROUND_Y);
    simulate(p, UP, 0.4);
    expect(p.climbing).toBe(true);
    expect(p.vy).toBe(-CLIMB_SPEED);
    const yBefore = p.y;
    p.x = LADDER.x + LADDER.w + 1; // clear of the ladder's box, as if stepped off it
    stepPlayer(p, UP, MAIN_WORLD, dt);
    expect(p.climbing).toBe(false);
    expect(p.vy).toBeCloseTo(-CLIMB_SPEED + GRAVITY * dt, 10); // gravity acted on the exit step itself
    expect(p.y).toBeLessThan(yBefore); // the leftover climb velocity still carries up that step…
    simulate(p, NO_INPUT, 2);
    expect(p.y).toBe(GROUND_Y); // …and gravity pulls them all the way to the ground from there
  });

  it('falling past a ladder without up never grabs it; gravity keeps working', () => {
    const p = sim(LADDER_X, DECK_Y + 100); // airborne inside the ladder's column
    p.onGround = false;
    let grabbedWhileFalling = false;
    for (let i = 0; i < Math.round(3 / dt) && !(p.onGround && p.vy === 0); i++) {
      stepPlayer(p, NO_INPUT, MAIN_WORLD, dt);
      if (!p.onGround && p.climbing) grabbedWhileFalling = true;
    }
    expect(grabbedWhileFalling).toBe(false);
    expect(p.climbing).toBe(false);
    expect(p.y).toBe(GROUND_Y); // gravity carried them all the way down
  });

  it('walking off a ledge beside the ladder does not grab it', () => {
    const p = sim(DECK.x + 8, DECK_Y);
    let left = false;
    for (let i = 0; i < Math.round(3 / dt); i++) {
      stepPlayer(p, RUN_LEFT, MAIN_WORLD, dt);
      if (!p.onGround) left = true;
      if (left && p.onGround) break;
    }
    expect(left).toBe(true);
    expect(p.climbing).toBe(false);
    expect(p.y).toBe(GROUND_Y); // off the deck beside the ladder, straight to the ground
  });
});

describe('reachability — data-driven over every one-way platform in MAIN_WORLD', () => {
  const JUMPABLE_GAP = 100; // measured apex ~103 px: tops higher than this are not jumpable

  for (const pl of MAIN_WORLD.platforms.filter((p) => p.oneWay)) {
    const standX = pl.x + pl.w / 2 - PLAYER_W / 2;
    it(`the one-way platform at x=${pl.x}, y=${pl.y} can be reached onto its top`, () => {
      const surfaces = MAIN_WORLD.platforms.filter(
        (s) =>
          s.y > pl.y &&
          s.y - pl.y <= JUMPABLE_GAP &&
          s.x <= standX &&
          s.x + s.w >= standX + PLAYER_W,
      );
      for (const s of surfaces) {
        const p = sim(standX, s.y - PLAYER_H);
        stepPlayer(p, JUMP, MAIN_WORLD, dt);
        for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++)
          stepPlayer(p, NO_INPUT, MAIN_WORLD, dt);
        if (p.onGround && p.y === pl.y - PLAYER_H) {
          console.log(
            `[reachability] x=${pl.x} y=${pl.y}: jump from the surface at y=${s.y} lands on top`,
          );
          return;
        }
      }
      // not jumpable from any surface below: a ladder must deliver the player to this top
      const ladder = MAIN_WORLD.ladders.find(
        (l) =>
          l.y === pl.y &&
          l.x < pl.x + pl.w &&
          l.x + l.w > pl.x &&
          MAIN_WORLD.platforms.some(
            (s) => s.y === l.y + l.h && s.x <= l.x && s.x + s.w >= l.x + l.w,
          ),
      );
      expect(ladder, `no jumpable surface and no ladder onto x=${pl.x}, y=${pl.y}`).toBeDefined();
      const j = sim(standX, GROUND_Y); // the ground jump genuinely cannot reach it
      stepPlayer(j, JUMP, MAIN_WORLD, dt);
      for (let i = 0; i < Math.round(3 / dt) && !j.onGround; i++)
        stepPlayer(j, NO_INPUT, MAIN_WORLD, dt);
      expect(j.y, `a ground jump must not reach x=${pl.x}, y=${pl.y}`).toBe(GROUND_Y);
      const p = sim(ladder!.x + ladder!.w / 2 - PLAYER_W / 2, ladder!.y + ladder!.h - PLAYER_H);
      let steps = 0;
      do {
        stepPlayer(p, UP, MAIN_WORLD, dt);
        steps++;
      } while (!p.onGround && steps < Math.round(30 / dt));
      expect(p.onGround).toBe(true);
      expect(p.y).toBe(pl.y - PLAYER_H);
      console.log(
        `[reachability] x=${pl.x} y=${pl.y}: not jumpable from the ground; the ladder climb ` +
          `(y=${ladder!.y + ladder!.h} → ${pl.y}) lands on top in ${(steps * dt).toFixed(2)} s`,
      );
    });
  }
});

describe('playerAnim', () => {
  it('reports idle, run and jump', () => {
    expect(playerAnim(sim())).toBe('idle');
    expect(playerAnim({ ...sim(), vx: RUN_SPEED })).toBe('run');
    expect(playerAnim({ ...sim(), onGround: false })).toBe('jump');
  });

  it('reads climb through the climb: grab, sustained mid-climb, and idle at the deck exit', () => {
    const p = sim(LADDER_X, GROUND_Y);
    stepPlayer(p, UP, MAIN_WORLD, dt); // the grab step
    expect(p.climbing).toBe(true);
    expect(playerAnim(p)).toBe('climb');
    for (let i = 0; i < 8; i++) {
      stepPlayer(p, UP, MAIN_WORLD, dt);
      expect(p.climbing).toBe(true); // airborne the whole time…
      expect(p.onGround).toBe(false); // …so only the climbing check can keep this off 'jump'
      expect(playerAnim(p)).toBe('climb');
    }
    let steps = 0;
    while (!p.onGround && steps < Math.round(30 / dt)) {
      stepPlayer(p, UP, MAIN_WORLD, dt);
      steps++;
    }
    expect(p.y).toBe(DECK_Y); // stood on the deck: back to idle
    expect(playerAnim(p)).toBe('idle');
  });

  it('reads jump when a climb is released with jump', () => {
    const p = sim(LADDER_X, GROUND_Y);
    simulate(p, UP, 0.3); // mid-climb
    expect(playerAnim(p)).toBe('climb');
    stepPlayer(p, { moveX: 0, jump: true, up: false, down: false, attack: false }, MAIN_WORLD, dt);
    expect(p.climbing).toBe(false);
    expect(p.onGround).toBe(false);
    expect(playerAnim(p)).toBe('jump');
  });
});

describe('sanitizeInput', () => {
  it('rejects garbage', () => {
    expect(sanitizeInput(null)).toEqual({
      moveX: 0,
      jump: false,
      up: false,
      down: false,
      attack: false,
    });
    expect(sanitizeInput('x')).toEqual({
      moveX: 0,
      jump: false,
      up: false,
      down: false,
      attack: false,
    });
    expect(sanitizeInput({ moveX: 99, jump: 'yes' })).toEqual({
      moveX: 1,
      jump: true,
      up: false,
      down: false,
      attack: false,
    });
    expect(sanitizeInput({ moveX: Number.NaN, jump: 0 })).toEqual({
      moveX: 0,
      jump: false,
      up: false,
      down: false,
      attack: false,
    });
    expect(sanitizeInput({ moveX: 0, jump: false, up: 1, down: 'x' })).toEqual({
      moveX: 0,
      jump: false,
      up: true,
      down: true,
      attack: false,
    });
  });
});
