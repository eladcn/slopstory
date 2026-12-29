import { HURT_INVULN_MS, PLAYER_H, PLAYER_W, TOUCH_DAMAGE } from './constants';
import { stepPlayer, type PlayerSim } from './movement';
import type { MonsterKind } from './monsterData';
import type { World } from './world';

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
    hp: kind.hp,
    patrolX0: kind.patrol.x0,
    patrolX1: kind.patrol.x1,
    dir: 1,
    speed: kind.speed,
  };
}

/**
 * One patrol step: turn at the bounds, then hand the whole body to `stepPlayer`. Convention: the turn
 * is decided from the box's leading edge before the step, so x never leaves `[patrolX0, patrolX1]`.
 */
export function stepMonster(m: MonsterSim, world: World, dt: number): void {
  if (m.dir > 0 ? m.x + PLAYER_W >= m.patrolX1 : m.x <= m.patrolX0) m.dir = (m.dir * -1) as 1 | -1;
  stepPlayer(m, { moveX: m.dir, jump: false, up: false, down: false }, world, dt);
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
