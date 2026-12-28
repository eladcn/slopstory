import { type Client, Room } from '@colyseus/core';
import {
  MAIN_WORLD,
  MAX_INPUT_MSGS_PER_SEC,
  TICK_MS,
  playerAnim,
  sanitizeInput,
  stepPlayer,
  type MoveInput,
  type PlayerSim,
} from '@slopstory/shared';
import { MapState, Player } from './state';

interface RateWindow {
  count: number;
  windowStart: number;
}

const NO_INPUT: MoveInput = { moveX: 0, jump: false };

export class MapRoom extends Room<{ state: MapState }> {
  autoDispose = false;

  private sims = new Map<string, PlayerSim>();
  private lastInputs = new Map<string, MoveInput>();
  private rates = new Map<string, RateWindow>();

  onCreate(): void {
    this.state = new MapState();
    this.setSimulationInterval(() => this.tick(), TICK_MS);
    this.onMessage('input', (client, raw) => this.handleInput(client, raw));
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
    });
    this.lastInputs.set(client.sessionId, { ...NO_INPUT });

    const player = new Player();
    player.x = x;
    player.y = MAIN_WORLD.spawn.y;
    player.facing = 1;
    player.anim = 'idle';
    this.state.players.set(client.sessionId, player);
  }

  onLeave(client: Client): void {
    this.sims.delete(client.sessionId);
    this.lastInputs.delete(client.sessionId);
    this.rates.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
  }

  private handleInput(client: Client, raw: unknown): void {
    const now = Date.now();
    const rate = this.rates.get(client.sessionId) ?? { count: 0, windowStart: now };
    if (now - rate.windowStart > 1000) {
      rate.count = 0;
      rate.windowStart = now;
    }
    rate.count++;
    this.rates.set(client.sessionId, rate);
    if (rate.count > MAX_INPUT_MSGS_PER_SEC) return; // drop the flood, keep the last accepted input
    this.lastInputs.set(client.sessionId, sanitizeInput(raw));
  }

  private tick(): void {
    const dt = TICK_MS / 1000;
    for (const [sessionId, sim] of this.sims) {
      stepPlayer(sim, this.lastInputs.get(sessionId) ?? NO_INPUT, MAIN_WORLD, dt);
      const player = this.state.players.get(sessionId);
      if (!player) continue;
      player.x = sim.x;
      player.y = sim.y;
      player.facing = sim.facing;
      player.anim = playerAnim(sim);
    }
  }
}
