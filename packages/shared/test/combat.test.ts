import {
  ATTACK_ACTIVE_MS,
  ATTACK_COOLDOWN_MS,
  ATTACK_DAMAGE,
  ATTACK_REACH,
  HURT_INVULN_MS,
  HP_BASE,
  MAIN_WORLD,
  MONSTER_KINDS,
  MONSTER_RESPAWN_MS,
  PATROL_SPEED,
  PLAYER_H,
  PLAYER_W,
  RESPAWN_MS,
  TICK_MS,
  TOUCH_DAMAGE,
  applyDamage,
  applyTouch,
  attackHitbox,
  bodyRect,
  overlaps,
  playerAnim,
  resolveHits,
  respawnMonster,
  spawnMonster,
  startSwing,
  stepMonster,
  stepPlayer,
  type MonsterSim,
  type Hit,
  type PlayerSim,
  type TouchPlayerSim,
} from '../src/index';
import { describe, expect, it } from 'vitest';

const dt = TICK_MS / 1000;
const TICKS_ACTIVE = Math.ceil(ATTACK_ACTIVE_MS / TICK_MS);
const TICKS_SWING = Math.ceil((ATTACK_ACTIVE_MS + ATTACK_COOLDOWN_MS) / TICK_MS);
const GROUND = MAIN_WORLD.platforms.find((p) => !p.oneWay)!;
const GROUND_Y = GROUND.y - PLAYER_H; // the y every standing body comes to rest at
const KIND = MONSTER_KINDS.slime!;
const NO_INPUT = { moveX: 0, jump: false, up: false, down: false, attack: false } as const;

function player(x: number, facing: 1 | -1 = 1): PlayerSim {
  return {
    x,
    y: GROUND_Y,
    vx: 0,
    vy: 0,
    onGround: true,
    facing,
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

/** A mob parked where it is put: the hit tests never step it, so it cannot patrol out of the box. */
function mob(x: number, hp = KIND.hp): MonsterSim {
  const m = spawnMonster('slime-0', KIND, MAIN_WORLD);
  m.x = x;
  m.hp = hp;
  return m;
}

/** The per-client combat rule, in the order `MapRoom.tick` runs it. */
function swing(p: PlayerSim, monsters: MonsterSim[], attack: boolean): void {
  startSwing(p, attack);
  stepPlayer(p, { ...NO_INPUT, attack }, MAIN_WORLD, dt);
  resolveHits(p, monsters);
}

function hold(p: PlayerSim, monsters: MonsterSim[], attack: boolean, ticks: number): void {
  for (let i = 0; i < ticks; i++) swing(p, monsters, attack);
}

/** One press: the key down for a tick, then up past the swing and its cooldown. */
function press(p: PlayerSim, monsters: MonsterSim[]): void {
  swing(p, monsters, true);
  hold(p, monsters, false, TICKS_SWING + 1);
}

describe('attackHitbox and overlaps', () => {
  it('hangs ATTACK_REACH x PLAYER_H off the facing edge and nothing behind it', () => {
    const p = player(500);
    expect(attackHitbox(p)).toEqual({
      x: 500 + PLAYER_W,
      y: GROUND_Y,
      w: ATTACK_REACH,
      h: PLAYER_H,
    });

    const left = player(500, -1);
    expect(attackHitbox(left)).toEqual({
      x: 500 - ATTACK_REACH,
      y: GROUND_Y,
      w: ATTACK_REACH,
      h: PLAYER_H,
    });

    // the box a swing can never reach: the body's own back
    expect(overlaps(attackHitbox(p), bodyRect({ x: 500 - ATTACK_REACH, y: GROUND_Y }))).toBe(false);
    expect(overlaps(attackHitbox(left), bodyRect({ x: 500 + PLAYER_W, y: GROUND_Y }))).toBe(false);
  });

  it('counts a shared edge as no overlap, on both axes', () => {
    const box = { x: 0, y: 0, w: 10, h: 10 };
    expect(overlaps(box, { x: 10, y: 0, w: 10, h: 10 })).toBe(false);
    expect(overlaps(box, { x: 9, y: 0, w: 10, h: 10 })).toBe(true);
    expect(overlaps(box, { x: 0, y: 10, w: 10, h: 10 })).toBe(false);
    expect(overlaps(box, { x: 0, y: 9, w: 10, h: 10 })).toBe(true);
    expect(overlaps(box, bodyRect({ x: -PLAYER_W, y: 0 }))).toBe(false); // touching on the far edge too
    expect(overlaps(box, bodyRect({ x: -PLAYER_W + 1, y: 0 }))).toBe(true);
  });

  it('hits a mob one pixel inside reach and misses one pixel beyond it', () => {
    const inside = mob(500 + PLAYER_W + ATTACK_REACH - 1);
    swing(player(500), [inside], true);
    expect(inside.hp).toBe(KIND.hp - ATTACK_DAMAGE);

    const beyond = mob(500 + PLAYER_W + ATTACK_REACH);
    swing(player(500), [beyond], true);
    expect(beyond.hp).toBe(KIND.hp);
  });

  it('hits nothing behind the player, in either facing', () => {
    const behind = mob(500 - PLAYER_W);
    swing(player(500), [behind], true);
    expect(behind.hp).toBe(KIND.hp);

    const inFront = mob(500 + PLAYER_W + 6);
    swing(player(500, -1), [inFront], true);
    expect(inFront.hp).toBe(KIND.hp);
  });

  it('hits nothing already dead', () => {
    const dead = mob(500 + PLAYER_W + 4);
    applyDamage(dead, KIND.hp);
    expect(dead.dead).toBe(true);

    swing(player(500), [dead], true);
    expect(dead.hp).toBe(0);
    expect(dead.respawnLeftMs).toBe(MONSTER_RESPAWN_MS);
  });
});

describe('a swing', () => {
  it('takes exactly ATTACK_DAMAGE off a mob in front of the player', () => {
    const p = player(500);
    const m = mob(500 + PLAYER_W + 8);
    swing(p, [m], true);
    expect(m.hp).toBe(KIND.hp - ATTACK_DAMAGE);
    expect((p.attackLeftMs ?? 0) > 0).toBe(true); // the window is still open the tick after the press
    expect(playerAnim(p)).toBe('attack');
  });

  it('reads as a swing in the air too, not as a jump', () => {
    const p = player(500);
    p.onGround = false; // an airborne body: the pose rule is swing first, then climb, then the fall
    swing(p, [], true);
    expect(playerAnim(p)).toBe('attack');
  });

  it('removes one hit per press, however many presses', () => {
    const p = player(500);
    const m = mob(500 + PLAYER_W + 8, KIND.hp * 4);
    for (const presses of [1, 2, 3]) {
      const before = m.hp;
      press(p, [m]);
      expect(m.hp).toBeLessThan(before); // each press is felt, not merely accounted for
      expect(m.hp).toBe(before - ATTACK_DAMAGE);
      expect(p.swingId).toBe(presses); // a press is a swing, whatever the key does afterwards
    }
    expect(m.hp).toBe(KIND.hp * 4 - ATTACK_DAMAGE * 3);
  });

  it('drains nothing while the key is held, then another hit on a fresh press', () => {
    const p = player(500);
    const m = mob(500 + PLAYER_W + 8, KIND.hp * 4);

    hold(p, [m], true, TICKS_SWING + 5); // held through the whole active window and its cooldown
    expect(m.hp).toBe(KIND.hp * 4 - ATTACK_DAMAGE); // one hit, not one per tick
    expect(p.swingId).toBe(1);

    hold(p, [m], false, 2); // released
    swing(p, [m], true); // pressed again
    expect(m.hp).toBe(KIND.hp * 4 - ATTACK_DAMAGE * 2);
    expect(p.swingId).toBe(2);
  });

  it('hits a mob overlapped for the whole active window exactly once', () => {
    const p = player(500);
    const m = mob(500 + PLAYER_W + 4);

    swing(p, [m], true); // the press, with the box already on the mob
    hold(p, [m], false, TICKS_ACTIVE + 2); // and it stays there for the rest of the window

    expect(m.hp).toBe(KIND.hp - ATTACK_DAMAGE);
    expect(p.attackLeftMs ?? 0).toBe(0); // the window has run out
    expect(p.hitThisSwing!.has(m.id)).toBe(true);
    expect(p.swingId).toBe(1);
  });

  it('lands one death when two bodies swing at the same tick', () => {
    const m = mob(500 + PLAYER_W + 8, ATTACK_DAMAGE); // one hit from death
    const a = player(500);
    const b = player(500); // the same spot: both boxes on the same mob

    startSwing(a, true);
    stepPlayer(a, { ...NO_INPUT, attack: true }, MAIN_WORLD, dt);
    startSwing(b, true);
    stepPlayer(b, { ...NO_INPUT, attack: true }, MAIN_WORLD, dt);
    resolveHits(a, [m]); // the room's own order: each body resolves its own hits
    resolveHits(b, [m]);

    expect(m.hp).toBe(0); // never negative
    expect(m.dead).toBe(true);
    expect(m.respawnLeftMs).toBe(MONSTER_RESPAWN_MS); // set once, not restarted by the second body
    expect(a.hitThisSwing!.has(m.id)).toBe(true); // and only the body that landed it recorded it
    expect(b.hitThisSwing!.has(m.id)).toBe(false);
  });

  it('names the one swing that killed it, so the room pays exactly one body for the kill', () => {
    const m = mob(500 + PLAYER_W + 8, ATTACK_DAMAGE * 2); // two hits from death
    const a = player(500);
    const b = player(500); // the same spot: both boxes on the same mob

    startSwing(a, true);
    stepPlayer(a, { ...NO_INPUT, attack: true }, MAIN_WORLD, dt);
    const softened = resolveHits(a, [m]); // the first body takes it down to one hit of death

    startSwing(b, true);
    stepPlayer(b, { ...NO_INPUT, attack: true }, MAIN_WORLD, dt);
    const felled = resolveHits(b, [m]);

    expect(softened).toEqual([{ id: m.id, killed: false }]); // damaged it, did not fell it: no award here
    expect(felled).toEqual([{ id: m.id, killed: true }]);
    // the fact MapRoom acts on: across both hitters' entries, exactly one says killed
    expect([...softened, ...felled].filter((h) => h.killed)).toHaveLength(1);
    expect(m.dead).toBe(true);
  });

  it('will not open a second swing while the one that landed is still cooling down', () => {
    const p = player(500);
    const m = mob(500 + PLAYER_W + 8, KIND.hp * 4);
    swing(p, [m], true); // a press that lands
    hold(p, [m], false, TICKS_ACTIVE + 1); // the window runs out, the cooldown does not
    p.prevAttack = false; // the key came up and went down again well inside the cooldown
    startSwing(p, true);
    expect(p.attackLeftMs).toBe(0); // no new swing to hit with
    expect(resolveHits(p, [m])).toEqual([]);
    expect(m.hp).toBe(KIND.hp * 4 - ATTACK_DAMAGE); // and the mob has lost nothing more
  });
});

describe('applyDamage, death and respawn', () => {
  it('floors hp at 0 and starts the respawn clock on the killing call only', () => {
    const m = mob(900, ATTACK_DAMAGE + 1);
    expect(applyDamage(m, ATTACK_DAMAGE)).toBe(false);
    expect(m.hp).toBe(1);
    expect(m.dead).toBe(false);
    expect(m.respawnLeftMs).toBe(0);

    expect(applyDamage(m, ATTACK_DAMAGE)).toBe(true);
    expect(m.hp).toBe(0);
    expect(m.dead).toBe(true);
    expect(m.respawnLeftMs).toBe(MONSTER_RESPAWN_MS);

    expect(applyDamage(m, ATTACK_DAMAGE)).toBe(false); // already dead: a no-op
    expect(m.hp).toBe(0);
    expect(m.respawnLeftMs).toBe(MONSTER_RESPAWN_MS);
  });

  it('integrates nothing while dead, and only runs the respawn clock', () => {
    const m = mob(KIND.patrol.x0);
    applyDamage(m, KIND.hp);
    m.y = GROUND_Y - 100; // killed mid-air: it stays where it fell
    m.onGround = false;
    m.vy = 200;
    const was = { x: m.x, y: m.y, vx: m.vx, vy: m.vy, dir: m.dir, facing: m.facing };

    stepMonster(m, MAIN_WORLD, dt);

    expect(m.x).toBe(was.x);
    expect(m.y).toBe(was.y);
    expect(m.vx).toBe(was.vx);
    expect(m.vy).toBe(was.vy);
    expect(m.onGround).toBe(false);
    expect(m.dir).toBe(was.dir);
    expect(m.facing).toBe(was.facing);
    expect(m.respawnLeftMs).toBe(MONSTER_RESPAWN_MS - dt * 1000);
  });

  it('takes nothing from a swing over the patch it died on once the delete took it off the live iterable', () => {
    const p = player(500);
    const m = mob(500 + PLAYER_W + 8); // the patch it is going to die on, well inside the swing's box
    const live: MonsterSim[] = [m]; // what the room's hit loop iterates: the live mobs, as the wire has them

    let felledIn = 0; // counted so a swing that damages nothing fails here rather than spinning forever
    while (!m.dead && felledIn < 20) {
      press(p, live);
      felledIn++;
    }
    expect(m.dead, `the room's own presses felled it (${felledIn} swings tried)`).toBe(true);

    live.length = 0; // MapRoom.tick's state.monsters.delete(id): the mob is off the iterable the hits read
    const swingOverTheGrave = (): Hit[] => {
      startSwing(p, true);
      stepPlayer(p, { ...NO_INPUT, attack: true }, MAIN_WORLD, dt);
      const landed = resolveHits(p, live);
      hold(p, live, false, TICKS_SWING + 1); // a press, never a hold
      return landed;
    };

    expect(swingOverTheGrave()).toEqual([]);
    expect(swingOverTheGrave()).toEqual([]);
    expect(m.hp).toBe(0); // no damage, no second death, hp still floored where it died
    expect(m.dead).toBe(true);
    expect(m.respawnLeftMs).toBe(MONSTER_RESPAWN_MS); // the clock the delete started is never restarted

    // the box really did cover the patch: a mob stood there by the same swing, at the same moment, is hit
    const control = mob(500 + PLAYER_W + 8);
    live.push(m, control); // the dead one is back in the room's view exactly as the sim keeps it
    expect(swingOverTheGrave().map((h) => h.id)).toEqual([control.id]);
    expect(control.hp).toBe(KIND.hp - ATTACK_DAMAGE);
    expect(m.hp).toBe(0);
  });

  it('respawns at full hp, on the patrol spot, walking again', () => {
    const m = mob(KIND.patrol.x0 + 120);
    applyDamage(m, KIND.hp);
    m.y = GROUND_Y - 100;
    m.onGround = false;
    m.vy = 200;
    m.dir = -1;
    m.facing = -1;

    respawnMonster(m, KIND);

    expect(m.dead).toBe(false);
    expect(m.respawnLeftMs).toBe(0);
    expect(m.hp).toBe(KIND.hp);
    expect(m.x).toBe(KIND.patrol.x0);
    expect(m.patrolX0).toBe(KIND.patrol.x0);
    expect(m.patrolX1).toBe(KIND.patrol.x1);
    expect(m.y).toBe(GROUND.y - PLAYER_H); // the surface under the patrol's left bound
    expect(m.onGround).toBe(true);
    expect(m.vy).toBe(0);
    expect(m.dir).toBe(1);
    expect(m.facing).toBe(1);

    stepMonster(m, MAIN_WORLD, dt); // and it walks again
    expect(m.vx).toBe(PATROL_SPEED);
  });
});

const parkedMob = (): MonsterSim => spawnMonster('slime-0', MONSTER_KINDS.slime!, MAIN_WORLD);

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
    prevAttack: false,
    attackLeftMs: 0,
    attackCooldownLeftMs: 0,
    swingId: 0,
    hitThisSwing: new Set<string>(),
    hp: HP_BASE,
    dead: false,
  };
}

/** A mob pinned beside the body so the boxes overlap, at any hp. */
function mobOverlapping(hp = MONSTER_KINDS.slime!.hp): MonsterSim {
  const m = parkedMob();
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
