import { CLIMB_SPEED, GRAVITY, JUMP_VELOCITY, PLAYER_H, PLAYER_W, RUN_SPEED } from './constants';
import type { MoveInput } from './protocol';
import type { Ladder, Platform, World } from './world';

/** Long enough to clear the slab just left; the prevFeet rule does the real blocking. */
const DROP_THROUGH_MS = 250;

export interface PlayerSim {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  facing: 1 | -1;
  prevJump: boolean;
  /** Countdown (ms) during which one-way platforms do not catch the player — drop-through. */
  dropThroughLeftMs: number;
  climbing: boolean;
  /** The attack key as it arrived last step, so a swing starts on the press edge and never on a hold. */
  prevAttack: boolean;
  /** Countdown (ms) of the live hitbox window; > 0 is a swing still in the air in front of the box. */
  attackLeftMs: number;
  /** Countdown (ms) until this body may open another swing. */
  attackCooldownLeftMs: number;
  /** Counts swings, so `hitThisSwing` can be read as “already hit by THIS swing”. */
  swingId: number;
  /** Mob ids the current swing has already damaged; emptied when the swing starts. */
  hitThisSwing: Set<string>;
  /** px/s override; players leave it unset (RUN_SPEED), a mob sets it once at spawn. */
  speed?: number;
}

function standingOnOneWay(p: PlayerSim, world: World): boolean {
  return world.platforms.some(
    (pl) => pl.oneWay && p.y + PLAYER_H === pl.y && p.x + PLAYER_W > pl.x && p.x < pl.x + pl.w,
  );
}

function overlappingLadder(p: PlayerSim, world: World): Ladder | undefined {
  return world.ladders.find(
    (l) => p.x + PLAYER_W > l.x && p.x < l.x + l.w && p.y + PLAYER_H > l.y && p.y < l.y + l.h,
  );
}

function landsOn(p: PlayerSim, pl: Platform): boolean {
  return p.x + PLAYER_W > pl.x && p.x < pl.x + pl.w;
}

/** Pure, fixed-step player integration. Mutates `p`. Screen coords: +y is down. */
export function stepPlayer(p: PlayerSim, input: MoveInput, world: World, dt: number): void {
  if (p.dropThroughLeftMs > 0) p.dropThroughLeftMs = Math.max(0, p.dropThroughLeftMs - dt * 1000);
  // both swing countdowns decay here, the one step the client's prediction runs too, or the two disagree
  if (p.attackLeftMs) p.attackLeftMs = Math.max(0, p.attackLeftMs - dt * 1000);
  if (p.attackCooldownLeftMs)
    p.attackCooldownLeftMs = Math.max(0, p.attackCooldownLeftMs - dt * 1000);

  // ponytail: per-entity speed lives on the sim until mob kinds differ enough to want their own step
  p.vx = input.moveX * (p.speed ?? RUN_SPEED);
  if (input.moveX !== 0) p.facing = input.moveX > 0 ? 1 : -1;

  const ladder = overlappingLadder(p, world);
  if (p.climbing && !ladder) p.climbing = false; // left the ladder: gravity resumes this very step

  if (input.down && input.jump && !p.prevJump && p.onGround && standingOnOneWay(p, world)) {
    // one drop per press: the prevJump edge guard stops it re-firing while the keys are held
    p.dropThroughLeftMs = DROP_THROUGH_MS;
    p.onGround = false;
    p.vy = 0;
    p.y += 2;
  } else if (p.climbing && input.jump && !p.prevJump && !input.up) {
    p.climbing = false; // jump (Space, or any jump without up) releases into a normal launch
    p.onGround = false;
    p.vy = -JUMP_VELOCITY;
  } else if (!p.climbing && ladder && input.up) {
    p.climbing = true; // only `up` grabs a ladder — landing never does
    p.onGround = false;
    p.vy = 0;
  } else if (input.jump && p.onGround && !p.prevJump) {
    p.vy = -JUMP_VELOCITY;
    p.onGround = false;
  }

  if (p.climbing && ladder) {
    p.vx = 0; // gravity is off for the step; the climb speed is the whole vertical story
    p.vy = input.up ? -CLIMB_SPEED : input.down ? CLIMB_SPEED : 0;
  } else {
    p.vy += GRAVITY * dt;
    p.vy = Math.min(p.vy, 2000); // ponytail: terminal-velocity ceiling stops tunnelling at this step size
  }

  p.x += p.vx * dt;
  p.x = Math.max(0, Math.min(p.x, world.width - PLAYER_W));

  const prevFeet = p.y + PLAYER_H;
  p.y += p.vy * dt;
  const nextFeet = p.y + PLAYER_H;

  let landed = false;
  if (p.vy >= 0) {
    for (const pl of world.platforms) {
      if (pl.oneWay && p.dropThroughLeftMs > 0) continue; // still falling through the slab just left; solid ones still block
      if (landsOn(p, pl) && prevFeet <= pl.y && nextFeet >= pl.y) {
        p.y = pl.y - PLAYER_H;
        p.vy = 0;
        p.onGround = true;
        p.climbing = false; // a floor takes you off the ladder
        landed = true;
        break;
      }
    }
  }
  if (p.climbing && ladder && p.y + PLAYER_H <= ladder.y) {
    // top exit: feet reach the ladder's top y — stand on the platform it serves
    p.y = ladder.y - PLAYER_H;
    p.vy = 0;
    p.onGround = true;
    p.climbing = false;
    landed = true;
  }
  if (!landed && !p.climbing) p.onGround = false;

  p.prevJump = input.jump;
  p.prevAttack = input.attack;
}

export function playerAnim(p: PlayerSim): 'idle' | 'run' | 'jump' | 'climb' | 'attack' {
  // a swing is a swing whether the body is on the ground or mid-air, so it outranks the fall and the climb
  if (p.attackLeftMs > 0) return 'attack';
  if (p.climbing) return 'climb'; // a climb is airborne — checked first or it reads as jump
  if (!p.onGround) return 'jump';
  if (Math.abs(p.vx) > 0) return 'run';
  return 'idle';
}

/** The one wire vocabulary of avatar animations; the client derives its texture keys from it. */
export type PlayerAnim = ReturnType<typeof playerAnim>;
