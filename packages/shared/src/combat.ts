import { PLAYER_H, PLAYER_W } from './constants';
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
