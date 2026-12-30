import {
  ATTACK_ACTIVE_MS,
  ATTACK_COOLDOWN_MS,
  ATTACK_DAMAGE,
  ATTACK_REACH,
  HURT_INVULN_MS,
  MONSTER_RESPAWN_MS,
  PLAYER_H,
  PLAYER_W,
  TOUCH_DAMAGE,
} from './constants';
import { MAIN_WORLD, type World } from './world';
import { stepPlayer, type PlayerSim } from './movement';
import type { MonsterKind } from './monsterData';

/**
 * A patrolling mob. It *is* a `PlayerSim` (plus its patrol), so it runs through the one movement
 * model: gravity, world clamp and landing all belong to `stepPlayer`, never to `stepMonster`.
 */
export interface MonsterSim extends PlayerSim {
  id: string;
  /** The MONSTER_KINDS key — the wire carries no kind field, so this is the authored label's source. */
  kind: string;
  hp: number;
  patrolX0: number;
  patrolX1: number;
  dir: 1 | -1;
  /** A dead mob holds still off the wire until `respawnLeftMs` runs out; the flag never crosses it. */
  dead: boolean;
  /** Countdown (ms) to walking the patrol again, started by the hit that killed it. */
  respawnLeftMs: number;
}

/** Mob ids are `${kind}-${index}` (MapRoom.onCreate); the kind is readable back off the id. */
export function kindOfMonsterId(id: string): string {
  return id.slice(0, id.lastIndexOf('-'));
}

/** Feet on the surface under the patrol's left bound, walking right. */
export function spawnMonster(id: string, kind: MonsterKind, world: World): MonsterSim {
  const x = kind.patrol.x0;
  const surface = world.platforms
    .filter((pl) => pl.x <= x && pl.x + pl.w >= x + PLAYER_W)
    .reduce((lowest, pl) => (pl.y > lowest.y ? pl : lowest));
  return {
    id,
    kind: kindOfMonsterId(id),
    x,
    y: surface.y - PLAYER_H,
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
    hp: kind.hp,
    patrolX0: kind.patrol.x0,
    patrolX1: kind.patrol.x1,
    dir: 1,
    speed: kind.speed,
    dead: false,
    respawnLeftMs: 0,
  };
}

/**
 * One patrol step: turn at the bounds, then hand the whole body to `stepPlayer`. Convention: the turn
 * is decided from the box's leading edge before the step, so x never leaves `[patrolX0, patrolX1]`.
 */
export function stepMonster(m: MonsterSim, world: World, dt: number): void {
  // a dead mob keeps the pose it died in, mid-air or not: the respawn countdown is the only clock it runs
  if (m.dead) {
    m.respawnLeftMs = Math.max(0, m.respawnLeftMs - dt * 1000);
    return;
  }
  if (m.dir > 0 ? m.x + PLAYER_W >= m.patrolX1 : m.x <= m.patrolX0) m.dir = (m.dir * -1) as 1 | -1;
  stepPlayer(m, { moveX: m.dir, jump: false, up: false, down: false, attack: false }, world, dt);
}

/** An axis-aligned box in world coords; `x + w` and `y + h` are its far edges. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The body's simulated box — 24 × 48 whatever the drawn art is (design/combat: art size ≠ hitbox). */
export function bodyRect(b: { x: number; y: number }): Rect {
  return { x: b.x, y: b.y, w: PLAYER_W, h: PLAYER_H };
}

/** The swing's box: ATTACK_REACH × PLAYER_H hanging off the facing edge, and never the other side. */
export function attackHitbox(p: { x: number; y: number; facing: number }): Rect {
  return {
    x: p.facing > 0 ? p.x + PLAYER_W : p.x - ATTACK_REACH,
    y: p.y,
    w: ATTACK_REACH,
    h: PLAYER_H,
  };
}

/** The one AABB test: edges merely touching do not overlap, so every inequality is strict. */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** hp floored at 0; true only for the call that landed the killing blow, so one death per mob per tick. */
export function applyDamage(m: MonsterSim, amount: number): boolean {
  if (m.dead) return false;
  m.hp = Math.max(0, m.hp - amount);
  if (m.hp > 0) return false;
  m.dead = true;
  m.respawnLeftMs = MONSTER_RESPAWN_MS;
  return true;
}

/** Back to the spawn pose at full hp — `spawnMonster` owns where that is, so the rule is not restated. */
export function respawnMonster(m: MonsterSim, kind: MonsterKind): void {
  Object.assign(m, spawnMonster(m.id, kind, MAIN_WORLD));
}

/**
 * Opens a swing on the press edge. Both gates are needed: the live-window and cooldown countdowns stop a
 * held key draining the mob, and `prevAttack` stops a key still down from opening the next swing.
 */
export function startSwing(p: PlayerSim, attack: boolean): void {
  if (!attack || p.prevAttack) return;
  if (p.attackLeftMs > 0 || p.attackCooldownLeftMs > 0) return;
  p.attackLeftMs = ATTACK_ACTIVE_MS;
  p.attackCooldownLeftMs = ATTACK_COOLDOWN_MS + ATTACK_ACTIVE_MS;
  p.swingId = p.swingId + 1;
  p.hitThisSwing = new Set<string>();
}

/** One mob this swing damaged: `killed` is true only on the call that dealt the killing blow. */
export interface Hit {
  id: string;
  killed: boolean;
}

/**
 * The room's hit resolution for one tick of one swing: the hitbox stays put while the active window
 * runs, and `hitThisSwing` is what makes a mob overlapped for the whole window worth exactly one hit.
 * Returns one entry per mob that took damage this tick, carrying `applyDamage`'s killing-blow flag so
 * the room can pay the EXP to the one body that felled it. The award itself is the room's: this module
 * is pure and shared with the client's prediction, so it knows nothing of the schema.
 */
export function resolveHits(p: PlayerSim, monsters: Iterable<MonsterSim>): Hit[] {
  const landed: Hit[] = [];
  if (p.attackLeftMs <= 0) return landed;
  const box = attackHitbox(p);
  const hit = p.hitThisSwing;
  for (const m of monsters) {
    if (m.dead || hit.has(m.id) || !overlaps(box, bodyRect(m))) continue;
    hit.add(m.id);
    landed.push({ id: m.id, killed: applyDamage(m, ATTACK_DAMAGE) });
  }
  return landed;
}

/**
 * The server's own player body: the shared sim plus the hit points and the hurt clock the room owns.
 * `dead`, `lastHurtAt` and `deadAt` live here and nowhere else — the wire carries none of them.
 */
export interface TouchPlayerSim extends PlayerSim {
  hp: number;
  dead: boolean;
  /** ms stamp of the last touch landed; `undefined` means never hurt, so the first touch always lands.
   * A 0-valued stamp would read as "hurt at epoch" and silently swallow a hit on a room younger than the invuln window. */
  lastHurtAt?: number;
  /** ms stamp of the touch that killed; the room's tick compares it against the clock to respawn. */
  deadAt?: number;
}

/**
 * One touch pass: a live player overlapping a live mob loses one discrete hit of HP per
 * `HURT_INVULN_MS`. Pure over its arguments like `stepPlayer`/`stepMonster` — it mutates only the
 * sim it is handed and takes the clock as `now`, never reading a timer. Death is stamped in the
 * same call that lands the killing hit, so the room's input gate sees it this very tick.
 */
export function applyTouch(p: TouchPlayerSim, m: MonsterSim, now: number): void {
  if (p.dead || m.hp <= 0) return; // a body takes no more hits; a mob killed the same tick it touches deals nothing
  const overlapping = Math.abs(p.x - m.x) < PLAYER_W && Math.abs(p.y - m.y) < PLAYER_H;
  if (!overlapping) return;
  if (p.lastHurtAt !== undefined && now - p.lastHurtAt < HURT_INVULN_MS) return;
  p.lastHurtAt = now;
  p.hp = Math.max(0, p.hp - TOUCH_DAMAGE);
  if (p.hp === 0) {
    p.dead = true;
    p.deadAt = now;
  }
}
