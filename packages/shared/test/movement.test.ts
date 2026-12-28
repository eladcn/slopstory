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
