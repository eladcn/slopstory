import { type InputHandle, type Room } from '@colyseus/sdk';
import { Predict } from '@colyseus/sdk/predict';
import {
  ATTACK_ACTIVE_MS,
  LOCAL_SMOOTH_MS,
  MAIN_WORLD,
  REMOTE_LERP_MS,
  playerAnim,
  sanitizeInput,
  stepPlayer,
  type MoveInput,
  type PlayerAnim,
  type PlayerSim,
} from '@slopstory/shared';

/** The server's declared input schema (MapRoom.defineInput), minus its schema surface. */
export interface MoveInputWire {
  moveX: number;
  jump: boolean;
  up: boolean;
  down: boolean;
  attack: boolean;
}

interface PlayerState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
}

/** The two fields the interpolation reads off any entity. */
interface Position {
  x: number;
  y: number;
}

const IDLE_SIM: PlayerSim = {
  x: 0,
  y: 0,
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

/** The decoded players map, taken off the SDK's own room state type. */
type PlayersMap = NonNullable<Room['state']>['players'];

/** The decoded monsters map, same source — no hand-written wire shape. */
type MonstersMap = NonNullable<Room['state']>['monsters'];

export interface Prediction {
  predict: Predict;
  input: InputHandle<MoveInputWire>;
  attach(): void;
  attachLocal(): boolean;
  step(
    count: number,
    moveX: -1 | 0 | 1,
    jump: boolean,
    down?: boolean,
    up?: boolean,
    attack?: boolean,
  ): void;
  setExternalInput(input: MoveInput | null): void;
  externalInput(): MoveInput | undefined;
  players(): PlayersMap | undefined;
  renderPos(id: string): { x: number; y: number } | undefined;
  monsters(): MonstersMap | undefined;
  renderMonsterPos(id: string): { x: number; y: number } | undefined;
  localAnim(): PlayerAnim;
  localFacing(): 1 | -1;
}

/**
 * The prediction seam: local player predicted with the shared `stepPlayer`, remotes lerped by the SDK.
 * Phaser- and DOM-free on purpose, so a node test drives it against the real server.
 */
export function createPrediction(room: Room): Prediction {
  const predict = Predict.get(room, { mode: 'lerp', delay: REMOTE_LERP_MS });
  const input = room.input<MoveInputWire>({ mode: 'reliable' });

  let sim: PlayerSim | undefined; // the predicted sim; its existence means self is reconciling
  let external: MoveInput | null = null; // devtools-staged input held across frames like a pressed key
  const jumpBySeq = new Map<number, boolean>(); // jump held per sent input — the server's prevJump at the ack
  let prevAttackKey = false; // rising edge of the attack key, so the pose opens once per press

  return {
    predict,
    input,

    attach(): void {
      predict.attachAll('players', { mode: 'lerp', fields: ['x', 'y'], delay: REMOTE_LERP_MS });
      // a mob is never predicted, only interpolated — the same treatment a remote player gets
      predict.attachAll('monsters', { mode: 'lerp', fields: ['x', 'y'], delay: REMOTE_LERP_MS });
    },

    attachLocal(): boolean {
      if (sim) return true;
      const self = room.state?.players?.get(room.sessionId) as PlayerState | undefined;
      if (!self) return false;
      const live: PlayerSim = {
        x: self.x,
        y: self.y,
        vx: self.vx,
        vy: self.vy,
        onGround: self.onGround,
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
      sim = live;
      predict.sim({
        input,
        world: { p: self, sim: live }, // p is a decoded schema instance ⇒ auto-bound mirror; sim is opaque
        smoothMs: LOCAL_SMOOTH_MS,
        step: (ctx, w, cmd) => {
          const s = w.sim;
          s.x = w.p.x;
          s.y = w.p.y; // the mirror is the truth for x/y
          stepPlayer(s, sanitizeInput(cmd), MAIN_WORLD, ctx.dt);
          w.p.x = s.x;
          w.p.y = s.y;
        },
        adopt: (w) => {
          // without reseeding these a rollback replays on a stale velocity
          w.sim.vx = self.vx;
          w.sim.vy = self.vy;
          w.sim.onGround = self.onGround;
          // neutral, not carried: the replay re-derives both from the resent inputs each step
          w.sim.dropThroughLeftMs = 0;
          w.sim.climbing = false;
          w.sim.prevJump = jumpBySeq.get(input.lastProcessed) ?? false;
          for (const seq of jumpBySeq.keys()) if (seq < input.lastProcessed) jumpBySeq.delete(seq);
        },
      });
      return true;
    },

    step(
      count: number,
      moveX: -1 | 0 | 1,
      jump: boolean,
      down = false,
      up = false,
      attack = false,
    ): void {
      for (let i = 0; i < count; i++) {
        input.data.moveX = moveX;
        input.data.jump = jump;
        input.data.down = down;
        input.data.up = up;
        input.data.attack = attack;
        // the swing pose is cosmetic and local; the damage is the server's, and is never predicted
        if (attack && !prevAttackKey && sim && sim.attackLeftMs <= 0)
          sim.attackLeftMs = ATTACK_ACTIVE_MS;
        prevAttackKey = attack;
        jumpBySeq.set(input.send(), jump);
      }
    },

    setExternalInput(input: MoveInput | null): void {
      external = input;
    },

    externalInput(): MoveInput | undefined {
      return external ?? undefined;
    },

    players(): PlayersMap | undefined {
      return room.state?.players;
    },

    renderPos(id: string): { x: number; y: number } | undefined {
      const player = room.state?.players?.get(id) as PlayerState | undefined;
      if (!player) return undefined;
      return { x: predict.value(player, 'x'), y: predict.value(player, 'y') };
    },

    monsters(): MonstersMap | undefined {
      return room.state?.monsters;
    },

    renderMonsterPos(id: string): { x: number; y: number } | undefined {
      const mob = room.state?.monsters?.get(id) as Position | undefined;
      if (!mob) return undefined;
      return { x: predict.value(mob, 'x'), y: predict.value(mob, 'y') };
    },

    localAnim(): PlayerAnim {
      return playerAnim(sim ?? IDLE_SIM);
    },

    localFacing(): 1 | -1 {
      return sim?.facing ?? 1;
    },
  };
}
