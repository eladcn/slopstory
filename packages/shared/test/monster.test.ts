import { describe, expect, it } from 'vitest';
import {
  MAIN_WORLD,
  MONSTER_KINDS,
  PATROL_SPEED,
  PLAYER_H,
  PLAYER_W,
  RUN_SPEED,
  TICK_MS,
  kindOfMonsterId,
  playerAnim,
  spawnMonster,
  stepMonster,
  stepPlayer,
} from '../src/index';
import type { MonsterSim, PlayerSim } from '../src/index';

const dt = TICK_MS / 1000;
const GROUND = MAIN_WORLD.platforms.find((p) => !p.oneWay)!;
const GROUND_Y = GROUND.y - PLAYER_H; // 592: the y every standing body comes to rest at
const SLAB = MAIN_WORLD.platforms.find((p) => p.oneWay)!;
const LADDER = MAIN_WORLD.ladders[0]!;
const KIND = MONSTER_KINDS.slime!;
const RUN_RIGHT = { moveX: 1, jump: false, up: false, down: false, attack: false } as const;

const mob = (id = 'slime-0'): MonsterSim => spawnMonster(id, KIND, MAIN_WORLD);

/** A bare player sim: no `speed` field at all, exactly as MapRoom builds one. */
function player(x: number): PlayerSim {
  return {
    x,
    y: GROUND_Y,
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

describe('patrol', () => {
  it('stays inside its patrol range and turns at both ends', () => {
    const m = mob();
    let flips = 0;
    let prevDir = m.dir;
    let minX = m.x;
    let maxX = m.x;
    let outside: number | undefined;
    for (let i = 0; i < 1000; i++) {
      stepMonster(m, MAIN_WORLD, dt);
      if (m.dir !== prevDir) {
        flips++;
        prevDir = m.dir;
      }
      minX = Math.min(minX, m.x);
      maxX = Math.max(maxX, m.x);
      if (m.x < m.patrolX0 || m.x > m.patrolX1) outside = m.x;
    }
    expect(outside, `the box left [${m.patrolX0}, ${m.patrolX1}]`).toBeUndefined();
    expect(flips).toBeGreaterThan(1); // it crossed the range and came back, more than once
    // the leading-edge convention: the turn is decided before the step, so the box's leading edge
    // stops at the bound and x tops out no further than one step's travel past (patrolX1 - PLAYER_W)
    expect(maxX).toBeLessThanOrEqual(m.patrolX1 - PLAYER_W + PATROL_SPEED * dt);
    expect(maxX).toBeGreaterThan(m.patrolX1 - PLAYER_W - 2 * PATROL_SPEED * dt);
    expect(minX).toBeGreaterThanOrEqual(m.patrolX0);
    expect(minX).toBeLessThan(m.patrolX0 + PATROL_SPEED * dt);
    console.log(
      `[patrol] 1000 steps at dt=${dt.toFixed(4)}: x crossed ${minX.toFixed(2)}..${maxX.toFixed(2)} ` +
        `of the authored ${KIND.patrol.x0}..${KIND.patrol.x1}, ${flips} dir flips, ` +
        `${(1000 * dt).toFixed(1)} s of patrol at ${PATROL_SPEED} px/s`,
    );
  });

  it('walks at PATROL_SPEED and reads as run', () => {
    const m = mob();
    const x0 = m.x;
    for (let i = 0; i < 10; i++) stepMonster(m, MAIN_WORLD, dt);
    expect(m.speed).toBe(PATROL_SPEED);
    expect(m.vx).toBe(PATROL_SPEED); // its own knob, not the player's RUN_SPEED
    expect(m.x - x0).toBeCloseTo(PATROL_SPEED * 10 * dt, 10);
    expect(playerAnim(m)).toBe('run');
  });

  it('runs off the slab it was stood on and comes to rest on the ground below', () => {
    // stood on the slab near its right edge, patrol bound past the edge so `dir` never flips:
    // the only thing that can stop the fall is the world's one collision model
    const m = mob();
    m.x = SLAB.x + SLAB.w - PLAYER_W - 32;
    m.y = SLAB.y - PLAYER_H;
    m.patrolX0 = SLAB.x;
    m.patrolX1 = SLAB.x + SLAB.w + 96;
    m.dir = 1;
    m.onGround = true;
    const slabStandY = SLAB.y - PLAYER_H;

    let steps = 0;
    let air = 0;
    let leftSlabX: number | undefined;
    let insideSlab = false;
    while (steps < Math.round(5 / dt) && !(air > 0 && m.onGround)) {
      stepMonster(m, MAIN_WORLD, dt);
      const feet = m.y + PLAYER_H;
      const overSlab = m.x + PLAYER_W > SLAB.x && m.x < SLAB.x + SLAB.w;
      if (overSlab && feet > SLAB.y && feet < SLAB.y + SLAB.h) insideSlab = true;
      if (!m.onGround) air++;
      if (leftSlabX === undefined && !m.onGround) leftSlabX = m.x;
      steps++;
    }

    expect(insideSlab, 'the box passed through the slab on the way down').toBe(false);
    expect(leftSlabX, 'it never walked off the slab').toBeDefined();
    expect(leftSlabX! + PLAYER_W).toBeGreaterThan(SLAB.x + SLAB.w); // off the edge, then it fell
    expect(m.onGround).toBe(true);
    expect(m.y).toBe(GROUND_Y); // the ground below, through stepPlayer's one landing rule
    expect(m.vy).toBe(0);
    console.log(
      `[patrol] fell off the slab (feet y=${SLAB.y}) to the ground (feet y=${GROUND.y}): ` +
        `${GROUND_Y - slabStandY} px in ${(steps * dt).toFixed(2)} s (${steps} steps)`,
    );
  });

  it('leaves a speedless player sim at exactly RUN_SPEED (no-drift guard)', () => {
    const p = player(500);
    expect('speed' in p).toBe(false);
    for (let i = 0; i < Math.round(1000 / TICK_MS); i++) {
      stepPlayer(p, RUN_RIGHT, MAIN_WORLD, dt);
      expect(p.vx).toBe(RUN_SPEED);
    }
    const moved = p.x - 500;
    expect(moved).toBeGreaterThan(RUN_SPEED * 0.9);
    expect(moved).toBeLessThan(RUN_SPEED * 1.1);
    console.log(
      `[patrol] no-drift guard: a PlayerSim with no speed moved ${moved.toFixed(3)} px in 1 s ` +
        `(RUN_SPEED=${RUN_SPEED}), vx exactly ${RUN_SPEED} every step`,
    );
  });

  it('the authored mob patrols the flat ground run beside spawn', () => {
    expect(KIND.patrol.x0).toBeGreaterThanOrEqual(0);
    expect(KIND.patrol.x1).toBeLessThanOrEqual(MAIN_WORLD.width - PLAYER_W);
    expect(KIND.patrol.x0).toBeLessThan(KIND.patrol.x1);
    expect(KIND.speed).toBe(PATROL_SPEED);
    expect(MAIN_WORLD.spawn.x).toBeGreaterThan(KIND.patrol.x0); // it patrols past spawn
    expect(MAIN_WORLD.spawn.x).toBeLessThan(KIND.patrol.x1);
    expect(KIND.patrol.x1).toBeLessThan(LADDER.x); // and never enters the ladder's column

    const m = mob();
    expect(m.y).toBe(GROUND_Y); // feet on the ground surface at the patrol's left bound
    expect(m.dir).toBe(1);
    expect(m.hp).toBe(KIND.hp);
    expect(m.kind).toBe('slime');
    expect(kindOfMonsterId('slime-0')).toBe('slime');
    for (let i = 0; i < Math.round(30 / dt); i++) {
      stepMonster(m, MAIN_WORLD, dt);
      expect(m.y).toBe(GROUND_Y); // the whole run is flat ground: never airborne, never on a slab
      expect(m.onGround).toBe(true);
    }
    // the patrol reaches under the slab, so the mob is walked under it rather than around it
    expect(SLAB.x).toBeGreaterThan(KIND.patrol.x0);
    expect(SLAB.x).toBeLessThan(KIND.patrol.x1);
    expect(SLAB.y).toBeLessThan(GROUND.y); // its top is above the mob's feet: walked under, never landed on
  });
});
