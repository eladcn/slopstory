import { type Client, type StepContext, Room } from '@colyseus/core';
import {
  MAIN_WORLD,
  MAX_PLAYERS,
  MONSTER_KINDS,
  PLAYER_NAMES,
  TICK_MS,
  playerAnim,
  sanitizeInput,
  spawnMonster,
  stepMonster,
  stepPlayer,
  type MoveInput,
  type MonsterSim,
  type PlayerSim,
} from '@slopstory/shared';
import { MapState, Monster, MoveInputSchema, Player } from './state';

const NO_INPUT: MoveInput = { moveX: 0, jump: false, up: false, down: false };

/** The sim → wire copy, field by field like the players' copy in `tick`. */
function writeMonster(entry: Monster, m: MonsterSim): void {
  entry.x = m.x;
  entry.y = m.y;
  entry.facing = m.facing;
  entry.anim = playerAnim(m);
  entry.hp = m.hp;
}

export class MapRoom extends Room<{ state: MapState; input: MoveInputSchema }> {
  autoDispose = false;

  // the HUD promises `/8`; the room is what makes that number true
  maxClients = MAX_PLAYERS;

  inputs = this.defineInput(MoveInputSchema, { bufferMaxSize: 8 });

  private sims = new Map<string, PlayerSim>();

  // keyed by a stable per-kind id (`${kind}-${index}`), so a late joiner sees the same mob, not a new one
  private monsters = new Map<string, MonsterSim>();

  onCreate(): void {
    this.state = new MapState();
    MAIN_WORLD.monsters.forEach((spawn, index) => {
      const id = `${spawn.kind}-${index}`;
      const kind = MONSTER_KINDS[spawn.kind];
      if (!kind)
        throw new Error(`world '${MAIN_WORLD.name}' spawns unknown monster kind '${spawn.kind}'`);
      const mob = spawnMonster(id, kind, MAIN_WORLD);
      this.monsters.set(id, mob);
      const entry = new Monster();
      writeMonster(entry, mob);
      this.state.monsters.set(id, entry);
    });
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

    for (const [id, mob] of this.monsters) {
      stepMonster(mob, MAIN_WORLD, ctx.dt);

      const entry = this.state.monsters.get(id);
      if (!entry) continue;
      writeMonster(entry, mob);
    }
  }
}
