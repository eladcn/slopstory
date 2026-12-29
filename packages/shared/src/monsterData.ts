import { PATROL_SPEED, PLAYER_W } from './constants';
import { MAIN_WORLD } from './world';

/** Authored stats for one mob type. The wire carries none of this: the client imports this record. */
export interface MonsterKind {
  /** Display name, from design/combat/mob-anatomy.html. */
  name: string;
  /** Max hit points; #22 owns the fighting, here it is only the number the wire reports at spawn. */
  hp: number;
  /** Authored reward; read by nothing until #24's level-up. */
  exp: number;
  /** Patrol bounds for the mob's box, in world x. */
  patrol: { x0: number; x1: number };
  /** px/s — its own knob, distinct from RUN_SPEED. */
  speed: number;
}

export const MONSTER_KINDS: Record<string, MonsterKind> = {
  // the Bramblet of design/combat/mob-anatomy.html: 30 hp, +40 EXP
  slime: { name: 'Bramblet', hp: 30, exp: 40, patrol: { x0: 900, x1: 1500 }, speed: PATROL_SPEED },
};

// Design-time bound on the authored patrol: a mob walking off the map would be a data bug, so fail
// loudly at import rather than in play. (A literal-type range check would cost more than it saves.)
for (const [key, kind] of Object.entries(MONSTER_KINDS)) {
  const { x0, x1 } = kind.patrol;
  const right = MAIN_WORLD.width - PLAYER_W;
  if (!(x0 >= 0 && x0 < x1 && x1 <= right))
    throw new Error(
      `monster kind '${key}' patrols ${x0}..${x1}, outside [0, ${right}] of ${MAIN_WORLD.name}`,
    );
}
