import { describe, expect, it } from 'vitest';
import {
  HURT_INVULN_MS,
  HP_BASE,
  MAIN_WORLD,
  MONSTER_KINDS,
  PLAYER_H,
  PLAYER_W,
  RESPAWN_MS,
  TICK_MS,
  TOUCH_DAMAGE,
  applyTouch,
  spawnMonster,
  type MonsterSim,
  type TouchPlayerSim,
} from '../src/index';

const mob = (): MonsterSim => spawnMonster('slime-0', MONSTER_KINDS.slime!, MAIN_WORLD);

/** A body standing at (x, y) with full HP, exactly as MapRoom builds one. */
function body(x: number, y: number): TouchPlayerSim {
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
    hp: HP_BASE,
    dead: false,
  };
}

/** A mob pinned beside the body so the boxes overlap, at any hp. */
function mobOverlapping(hp = MONSTER_KINDS.slime!.hp): MonsterSim {
  const m = mob();
  m.x = 100;
  m.y = 200;
  m.hp = hp;
  return m;
}

describe('applyTouch', () => {
  it('deals nothing while dead, whatever the clock says', () => {
    const p = body(100, 200);
    p.hp = 0;
    p.dead = true;
    p.lastHurtAt = 1234;
    p.deadAt = 1234;
    const m = mobOverlapping();
    applyTouch(p, m, 1234 + HURT_INVULN_MS * 10);
    expect(p.hp).toBe(0);
    expect(p.dead).toBe(true);
    expect(p.lastHurtAt).toBe(1234);
    expect(p.deadAt).toBe(1234);
  });

  it('deals nothing inside the invulnerability window and one hit once it passes', () => {
    const p = body(100, 200);
    const m = mobOverlapping();
    applyTouch(p, m, 1000);
    expect(p.hp).toBe(HP_BASE - TOUCH_DAMAGE);
    expect(p.lastHurtAt).toBe(1000);

    applyTouch(p, m, 1000 + HURT_INVULN_MS - 1);
    expect(p.hp).toBe(HP_BASE - TOUCH_DAMAGE); // still inside the window: no second hit

    applyTouch(p, m, 1000 + HURT_INVULN_MS);
    expect(p.hp).toBe(HP_BASE - 2 * TOUCH_DAMAGE); // the window is exclusive of its end
  });

  it('lands one hit per window — never one per tick', () => {
    const p = body(100, 200);
    const m = mobOverlapping();
    let hits = 0;
    let prev = p.hp;
    const STEPS = 100; // ≈3.3 simulated seconds on the room's real tick grid, as MapRoom drives it
    for (let i = 0; i <= STEPS; i++) {
      applyTouch(p, m, i * TICK_MS);
      if (p.hp < prev) {
        expect(prev - p.hp).toBe(TOUCH_DAMAGE); // discrete, never a continuous drain
        hits++;
        prev = p.hp;
      }
    }
    expect(hits).toBeLessThan(STEPS / 10); // hits per window, not 3000/TICK_MS of them per tick
    expect(hits).toBeGreaterThan(2);
  });

  it('clamps hp at exactly 0 and sets dead in the same call as the killing hit', () => {
    const p = body(100, 200);
    p.hp = TOUCH_DAMAGE; // one hit from death
    const m = mobOverlapping();
    applyTouch(p, m, 5000);
    expect(p.hp).toBe(0);
    expect(p.dead).toBe(true);
    expect(p.deadAt).toBe(5000);

    // an overkill-sized hit still cannot take hp below 0 on a fresh body
    const deep = body(100, 200);
    deep.hp = 1;
    applyTouch(deep, mobOverlapping(), 5000);
    expect(deep.hp).toBe(0);
    expect(deep.dead).toBe(true);
  });

  it('deals nothing without an overlap', () => {
    const p = body(100, 200);
    const m = mobOverlapping();
    m.x = 100 + PLAYER_W; // boxes touch at the edge but do not overlap
    applyTouch(p, m, 0);
    m.y = 200 + PLAYER_H;
    applyTouch(p, m, 0);
    expect(p.hp).toBe(HP_BASE);
    expect(p.dead).toBe(false);
  });

  it('deals nothing from a mob killed the same tick it touches, but a dying mob still hits', () => {
    const p = body(100, 200);
    const deadMob = mobOverlapping(0);
    applyTouch(p, deadMob, 0);
    expect(p.hp).toBe(HP_BASE);
    expect(p.dead).toBe(false);

    const onItsLastLegs = mobOverlapping(1);
    applyTouch(p, onItsLastLegs, 0); // same position, same clock, but this mob is still alive
    expect(p.hp).toBe(HP_BASE - TOUCH_DAMAGE);
  });

  it('keeps the three new constants a sane shape for the feel they own', () => {
    expect(HURT_INVULN_MS).toBeGreaterThanOrEqual(500); // a touch you cannot feel is a continuous drain
    expect(RESPAWN_MS).toBeGreaterThanOrEqual(1000); // long enough for the flat pose to read as death
    expect(TOUCH_DAMAGE).toBeGreaterThan(0);
    expect(HP_BASE % TOUCH_DAMAGE).toBe(0); // the wire's hp steps are always exactly one hit
    expect(HP_BASE / TOUCH_DAMAGE).toBeGreaterThanOrEqual(3); // a few touches before death, not one
  });
});
