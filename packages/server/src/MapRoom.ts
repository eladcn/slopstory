import { type Client, type StepContext, Room } from '@colyseus/core';
import {
  MAIN_WORLD,
  MAX_PLAYERS,
  MONSTER_KINDS,
  PLAYER_NAMES,
  RESPAWN_MS,
  TICK_MS,
  TICK_STATS_WINDOW,
  applyTouch,
  baseMaxHp,
  playerAnim,
  sanitizeInput,
  spawnMonster,
  stepMonster,
  stepPlayer,
  type MoveInput,
  type MonsterSim,
  type TouchPlayerSim,
} from '@slopstory/shared';
import { MapState, Monster, MoveInputSchema, Player, TickStats } from './state';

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

  inputs = this.defineInput(MoveInputSchema, { bufferMaxSize: 8 });

  private sims = new Map<string, TouchPlayerSim>();
  private tickSamples: number[] = [];

  // keyed by a stable per-kind id (`${kind}-${index}`), so a late joiner sees the same mob, not a new one
  private monsters = new Map<string, MonsterSim>();

  onCreate(): void {
    this.state = new MapState();
    this.state.stats = new TickStats();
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
    // the cap is a game rule, so the rejection is ours to read; nothing is created for a rejected join
    if (this.state.players.size >= MAX_PLAYERS) throw new Error('Map is full');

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
      hp: baseMaxHp(), // a fresh body at level 1; the wire entry is built from the same number below
      dead: false,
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
    player.maxHp = baseMaxHp();
    player.hp = player.maxHp;
    player.level = 1;
    player.exp = 0;
    this.state.players.set(client.sessionId, player);
  }

  onLeave(client: Client): void {
    this.sims.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
  }

  private tick(ctx: StepContext): void {
    const started = performance.now();
    const now = started; // one clock per tick: the hurt and respawn stamps are compared against it

    for (const [sessionId, sim] of this.sims) {
      // one input per step; the idle frame stops a frozen tab, bufferMaxSize bounds a flood
      const frame = this.inputs.get(sessionId)?.next({ idle: NO_INPUT });

      if (sim.dead && sim.deadAt !== undefined && now - sim.deadAt >= RESPAWN_MS) {
        // the PRD's clock: stand up at spawn, whole; the frame already consumed so no stale input bursts
        sim.dead = false;
        sim.deadAt = undefined;
        // a fresh body gets one hurt-window of grace — HURT_INVULN_MS already owns that meaning,
        // and without it the slime that patrols the spawn point would make the whole HP unobservable
        sim.lastHurtAt = now;
        sim.x = MAIN_WORLD.spawn.x;
        sim.y = MAIN_WORLD.spawn.y;
        sim.vx = 0;
        sim.vy = 0;
        sim.onGround = true;
        sim.climbing = false;
        sim.prevJump = false;
        const respawned = this.state.players.get(sessionId);
        sim.hp = respawned?.maxHp ?? baseMaxHp();
      }

      // death is a gate here, never inside `stepPlayer`: the client predicts through that same pure
      // function, and NO_INPUT keeps gravity integrating so a body killed mid-air still falls and lands
      const input = sim.dead ? NO_INPUT : sanitizeInput(frame);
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

    // touch after both bodies have moved: a mob killed by this tick's swing cannot also hurt this tick
    for (const [sessionId, sim] of this.sims) {
      for (const mob of this.monsters.values()) applyTouch(sim, mob, now);
      const player = this.state.players.get(sessionId);
      if (!player) continue;
      player.hp = sim.hp;
      if (sim.dead) player.anim = 'dead';
    }

    this.tickSamples.push(performance.now() - started);
    if (this.tickSamples.length < TICK_STATS_WINDOW) return;

    // percentile = the sorted value at floor(q * n)
    // ponytail: sorting 150 numbers every ~5 s; reach for a histogram when the bench says it is hot
    const sorted = [...this.tickSamples].sort((a, b) => a - b);
    this.state.stats.p50Ms = sorted[Math.floor(0.5 * sorted.length)]!;
    this.state.stats.p95Ms = sorted[Math.floor(0.95 * sorted.length)]!;
    this.state.stats.playerCount = this.state.players.size;
    this.tickSamples = [];
  }
}
