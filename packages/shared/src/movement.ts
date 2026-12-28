import { GRAVITY, JUMP_VELOCITY, PLAYER_H, PLAYER_W, RUN_SPEED } from './constants';
import type { MoveInput } from './protocol';
import type { World } from './world';

export interface PlayerSim {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  facing: 1 | -1;
  prevJump: boolean;
}

/** Pure, fixed-step player integration. Mutates `p`. Screen coords: +y is down. */
export function stepPlayer(p: PlayerSim, input: MoveInput, world: World, dt: number): void {
  p.vx = input.moveX * RUN_SPEED;
  if (input.moveX !== 0) p.facing = input.moveX > 0 ? 1 : -1;

  if (input.jump && p.onGround && !p.prevJump) {
    p.vy = -JUMP_VELOCITY;
    p.onGround = false;
  }

  p.vy += GRAVITY * dt;
  p.vy = Math.min(p.vy, 2000); // ponytail: terminal-velocity ceiling stops tunnelling at this step size; revisit with one-way platforms in #7

  p.x += p.vx * dt;
  p.x = Math.max(0, Math.min(p.x, world.width - PLAYER_W));

  const prevFeet = p.y + PLAYER_H;
  p.y += p.vy * dt;
  const nextFeet = p.y + PLAYER_H;

  let landed = false;
  if (p.vy >= 0) {
    for (const pl of world.platforms) {
      const overlapping = p.x + PLAYER_W > pl.x && p.x < pl.x + pl.w;
      if (overlapping && prevFeet <= pl.y && nextFeet >= pl.y) {
        p.y = pl.y - PLAYER_H;
        p.vy = 0;
        p.onGround = true;
        landed = true;
        break;
      }
    }
  }
  if (!landed) p.onGround = false;

  p.prevJump = input.jump;
}

export function playerAnim(p: PlayerSim): 'idle' | 'run' | 'jump' {
  if (!p.onGround) return 'jump';
  if (Math.abs(p.vx) > 0) return 'run';
  return 'idle';
}
