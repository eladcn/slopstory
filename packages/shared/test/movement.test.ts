import { describe, expect, it } from 'vitest';
import {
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
const NO_INPUT: MoveInput = { moveX: 0, jump: false };
const JUMP: MoveInput = { moveX: 0, jump: true };
const LEDGE = MAIN_WORLD.platforms.find((pl) => pl.oneWay);
if (!LEDGE) throw new Error('MAIN_WORLD needs an elevated one-way platform to jump on');
const LEDGE_Y = LEDGE.y - PLAYER_H;

function sim(x: number = MAIN_WORLD.spawn.x, y: number = MAIN_WORLD.spawn.y): PlayerSim {
  return { x, y, vx: 0, vy: 0, onGround: true, facing: 1, prevJump: false };
}

/** Drive stepPlayer the way the server does: fixed dt, no wall clock. */
function simulate(p: PlayerSim, input: MoveInput, seconds: number): PlayerSim {
  for (let i = 0; i < Math.round((seconds * 1000) / TICK_MS); i++)
    stepPlayer(p, input, MAIN_WORLD, dt);
  return p;
}

describe('stepPlayer', () => {
  it('runs right at RUN_SPEED and faces right', () => {
    const p = simulate(sim(), { moveX: 1, jump: false }, 1);
    expect(p.x - MAIN_WORLD.spawn.x).toBeGreaterThan(RUN_SPEED * 0.9);
    expect(p.x - MAIN_WORLD.spawn.x).toBeLessThan(RUN_SPEED * 1.1);
    expect(p.facing).toBe(1);
  });

  it('runs left at RUN_SPEED and faces left', () => {
    const start = 1000;
    const p = simulate(sim(start), { moveX: -1, jump: false }, 1);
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
    simulate(p, { moveX: 1, jump: false }, 60);
    expect(p.x).toBe(MAIN_WORLD.width - PLAYER_W);
  });

  it('clamps at the left world edge and never beyond', () => {
    const p = sim();
    simulate(p, { moveX: -1, jump: false }, 60);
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
      stepPlayer(p, { moveX: 0, jump }, MAIN_WORLD, dt);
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
      stepPlayer(p, { moveX: 1, jump: air === 0 }, MAIN_WORLD, dt);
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
      stepPlayer(p, { moveX: -1, jump: air === 0 }, MAIN_WORLD, dt);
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
      stepPlayer(p, { moveX: 1, jump: false }, MAIN_WORLD, dt);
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
    simulate(p, { moveX: 1, jump: false }, 0.1);
    expect(p.onGround).toBe(true);
    expect(playerAnim(p)).toBe('run');

    stepPlayer(p, { moveX: 1, jump: true }, MAIN_WORLD, dt);
    let apex = p.y;
    let apexAnim: string | undefined;
    for (let i = 0; i < Math.round(3 / dt) && !p.onGround; i++) {
      const rising = p.vy < 0;
      stepPlayer(p, { moveX: 1, jump: false }, MAIN_WORLD, dt);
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
});

describe('playerAnim', () => {
  it('reports idle, run and jump', () => {
    expect(playerAnim(sim())).toBe('idle');
    expect(playerAnim({ ...sim(), vx: RUN_SPEED })).toBe('run');
    expect(playerAnim({ ...sim(), onGround: false })).toBe('jump');
  });
});

describe('sanitizeInput', () => {
  it('rejects garbage', () => {
    expect(sanitizeInput(null)).toEqual({ moveX: 0, jump: false });
    expect(sanitizeInput('x')).toEqual({ moveX: 0, jump: false });
    expect(sanitizeInput({ moveX: 99, jump: 'yes' })).toEqual({ moveX: 1, jump: true });
    expect(sanitizeInput({ moveX: Number.NaN, jump: 0 })).toEqual({ moveX: 0, jump: false });
  });
});
