import { type Client, type StepContext, Room } from '@colyseus/core';
import {
  MAIN_WORLD,
  MAX_PLAYERS,
  PLAYER_NAMES,
  TICK_MS,
  playerAnim,
  sanitizeInput,
  stepPlayer,
  type MoveInput,
  type PlayerSim,
} from '@slopstory/shared';
import { MapState, MoveInputSchema, Player } from './state';

const NO_INPUT: MoveInput = { moveX: 0, jump: false, up: false, down: false };

export class MapRoom extends Room<{ state: MapState; input: MoveInputSchema }> {
  autoDispose = false;

  // the HUD promises `/8`; the room is what makes that number true
  maxClients = MAX_PLAYERS;

  inputs = this.defineInput(MoveInputSchema, { bufferMaxSize: 8 });

  private sims = new Map<string, PlayerSim>();

  onCreate(): void {
    this.state = new MapState();
    // 1000 / TICK_MS, not 30: keeps ctx.dt exactly TICK_MS / 1000, the dt the client predicts at.
    this.setFixedTimestep((ctx) => this.tick(ctx), 1000 / TICK_MS);
  }

  onJoin(client: Client): void {
    const x = MAIN_WORLD.spawn.x + 40 * this.state.players.size;
    this.sims.set(client.sessionId, {
      x,
      y: MAIN_WORLD.spawn.y,
      vx: 0,
      vy: 0,
      onGround: true,
      facing: 1,
      prevJump: false,
      dropThroughLeftMs: 0,
      climbing: false,
    });

    const player = new Player();
    player.x = x;
    player.y = MAIN_WORLD.spawn.y;
    player.vx = 0;
    player.vy = 0;
    player.facing = 1;
    player.onGround = true;
    player.anim = 'idle';
    player.name = PLAYER_NAMES[this.state.players.size % PLAYER_NAMES.length]!;
    this.state.players.set(client.sessionId, player);
  }

  onLeave(client: Client): void {
    this.sims.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
  }

  private tick(ctx: StepContext): void {
    for (const [sessionId, sim] of this.sims) {
      // one input per step; the idle frame stops a frozen tab, bufferMaxSize bounds a flood
      const frame = this.inputs.get(sessionId)?.next({ idle: NO_INPUT });
      const input = sanitizeInput(frame);
      stepPlayer(sim, input, MAIN_WORLD, ctx.dt);

      const player = this.state.players.get(sessionId);
      if (!player) continue;
      player.x = sim.x;
      player.y = sim.y;
      player.vx = sim.vx;
      player.vy = sim.vy;
      player.facing = sim.facing;
      player.onGround = sim.onGround;
      player.anim = playerAnim(sim);
    }
  }
}
