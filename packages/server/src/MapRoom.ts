import { type AuthContext, type Client, type StepContext, Room } from '@colyseus/core';
import {
  MAIN_WORLD,
  MAX_CHANNELS,
  MAX_PLAYERS,
  MAP_IS_FULL,
  MONSTER_KINDS,
  RESPAWN_MS,
  TICK_MS,
  TICK_STATS_WINDOW,
  AUTOSAVE_MS,
  KICK_GRACE_MS,
  applyExp,
  applyTouch,
  baseMaxHp,
  isLook,
  kindOfMonsterId,
  KIND_CHARACTER,
  KIND_GUEST,
  LOOKS,
  pickPlayerName,
  playerAnim,
  respawnMonster,
  resolveHits,
  sanitizeInput,
  spawnMonster,
  startSwing,
  stepMonster,
  stepPlayer,
  type MoveInput,
  type MonsterSim,
  type TouchPlayerSim,
} from '@slopstory/shared';
import { MapState, Monster, MoveInputSchema, Player, TickStats } from './state';
import { identityFromCookie } from './auth/routes';
import { unwatchAccount, watchAccount, type SignInNotice } from './auth/sessions';
import { loadCharacter, saveCharacter, type SaveSnapshot } from './saves';

const NO_INPUT: MoveInput = { moveX: 0, jump: false, up: false, down: false, attack: false };

// the knob is read server-side: constants.ts is bundled into the client, where `process` does not exist
const kickGraceMs = (): number => {
  const raw = process.env.KICK_GRACE_MS;
  const n = raw === undefined ? KICK_GRACE_MS : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : KICK_GRACE_MS;
};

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

  /** Which copy of the map this instance is; `channels.ts` labels its rows with it. */
  channel = 1;

  inputs = this.defineInput(MoveInputSchema, { bufferMaxSize: 8 });

  private sims = new Map<string, TouchPlayerSim>();
  private tickSamples: number[] = [];

  // sessionId → the account whose row it writes; a guest holds no key here, so it writes nothing
  private accounts = new Map<string, number>();
  // a kicked seat loses its `accounts` key, so what to unsubscribe is kept beside it, not looked up later
  private kickNotices = new Map<string, { accountId: number; notice: SignInNotice }>();
  private kicked = new Set<string>();
  // the tick's own clock (performance.now), so autosave shares the simulation's time and its timer
  private saveDue = new Map<string, number>();

  // keyed by a stable per-kind id (`${kind}-${index}`), so a late joiner sees the same mob, not a new one
  private monsters = new Map<string, MonsterSim>();

  onCreate(options: { channel?: number } = {}): void {
    // the channel is a client's join option, so an out-of-range claim is refused rather than clamped
    const channel = Number(options.channel ?? 1);
    if (!Number.isInteger(channel) || channel < 1 || channel > MAX_CHANNELS)
      throw new Error(`Unknown channel ${options.channel}`);

    this.channel = channel;
    this.state = new MapState();
    this.state.channel = channel;
    this.state.stats = new TickStats();
    // the listing is what matchMaker.query filters on; assignable only while the room is CREATING
    this.metadata = { world: 'main', channel };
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

  /** A cookie we cannot read is a cookie problem, not a refusal — core drops a falsy answer as one. */
  onAuth(
    _client: Client,
    _options: unknown,
    context: AuthContext,
  ): { handle: string; name: string; look: string; accountId: number; generation: number } {
    try {
      return identityFromCookie(context.headers.get('cookie'));
    } catch {
      return { handle: '', name: '', look: '', accountId: 0, generation: 0 };
    }
  }

  onJoin(client: Client): void {
    // the cap is a game rule, so the rejection is ours to read; nothing is created for a rejected join
    if (this.state.players.size >= MAX_PLAYERS) throw new Error(MAP_IS_FULL);

    const identity = client.auth as {
      handle?: string;
      name?: string;
      look?: string;
      accountId?: number;
      generation?: number;
    };
    const accountId = identity.accountId ?? 0;
    const generation = identity.generation ?? 0;
    // a standing row seats the body where it was last left, in THIS room: the row's channel is what a
    // save wrote and a room never relocates a player across channels. loadCharacter already refused
    // anything it could not place, so there is nothing to clamp here; no row — or a guest — is spawn.
    const saved = accountId ? loadCharacter(accountId) : undefined;
    // a row at hp 0 is a body that died with its tab open, and a death is not part of the snapshot: it
    // comes back the way a death already puts it, whole at spawn. The row still reads hp 0 — refusing to
    // seat a corpse is the read's business, never the writer's
    const died = saved !== undefined && saved.hp <= 0;
    // a hand-edited maxHp of zero cannot be the number that returns a body to life at hp 0
    const whole = saved !== undefined && saved.maxHp > 0 ? saved.maxHp : baseMaxHp();
    const seated = died ? undefined : saved;
    const x = seated?.x ?? MAIN_WORLD.spawn.x + 40 * this.state.players.size;
    const y = seated?.y ?? MAIN_WORLD.spawn.y;
    this.sims.set(client.sessionId, {
      x,
      y,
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
      hp: seated?.hp ?? whole, // a fresh body at level 1; the wire entry is built from the same number below
      dead: false,
    });

    const player = new Player();
    player.x = x;
    player.y = y;
    player.vx = 0;
    player.vy = 0;
    player.facing = 1;
    player.onGround = true;
    player.anim = 'idle';
    // the one write of an identity the server read off the session; the input frame carries none of it
    const chosen = identity.name ?? '';
    // taken is read here, at join: the room's event loop serialises joins, so no two live players share a name
    player.name =
      chosen || pickPlayerName(new Set([...this.state.players.values()].map((live) => live.name)));
    player.handle = identity.handle ?? '';
    player.kind = chosen ? KIND_CHARACTER : KIND_GUEST;
    // the server-side fallback is what makes a hand-edited look column harmless to every client
    player.look = isLook(identity.look) ? identity.look : LOOKS[0];
    player.maxHp = seated?.maxHp ?? whole;
    player.hp = seated?.hp ?? player.maxHp;
    player.level = saved?.level ?? 1;
    player.exp = saved?.exp ?? 0;
    this.state.players.set(client.sessionId, player);

    if (accountId) {
      this.accounts.set(client.sessionId, accountId);
      this.saveDue.set(client.sessionId, performance.now() + AUTOSAVE_MS);
      // the callback closes over the join's own generation, so the comparison needs no lookup
      const notice: SignInNotice = (active) => {
        if (active === generation) return;
        this.kick(client.sessionId);
      };
      watchAccount(accountId, notice);
      this.kickNotices.set(client.sessionId, { accountId, notice });
    }
  }

  /** One seat's session just died: stop it, write it once, then let its tab go. */
  private kick(sessionId: string): void {
    if (this.kicked.has(sessionId)) return; // one kick per seat, however many sign-ins arrive
    this.kicked.add(sessionId);
    const player = this.state.players.get(sessionId);
    if (player) player.kicked = true; // the one write of the flag, published while the socket is up
    try {
      this.writeSave(sessionId); // …but once, here, with the room's own numbers, while the seat is keyed
    } catch (err) {
      console.error(`[saves] kick save for account ${this.accounts.get(sessionId)} failed`, err);
    }
    this.accounts.delete(sessionId); // the autosave pass and onLeave both write nothing from here on
    // the eviction is the client's own leave: this transport has no per-socket disconnect, and leave()
    // is what runs onLeave — which is why the save above had to happen here
    this.clock.setTimeout(() => this.clients.get(sessionId)?.leave(), kickGraceMs());
  }

  onLeave(client: Client): void {
    // the last tick's numbers reach the file before the seat disappears; a broken save is logged, never
    // thrown at a room that is already saying goodbye
    try {
      this.writeSave(client.sessionId);
    } catch (err) {
      console.error(
        `[saves] leave save for account ${this.accounts.get(client.sessionId)} failed`,
        err,
      );
    }
    const seated = this.kickNotices.get(client.sessionId);
    if (seated) unwatchAccount(seated.accountId, seated.notice);
    this.sims.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
    this.accounts.delete(client.sessionId);
    this.saveDue.delete(client.sessionId);
    this.kickNotices.delete(client.sessionId);
    this.kicked.delete(client.sessionId);
  }

  /** The row's numbers, read off the server-owned sim and wire entry — never off a client frame. */
  private snapshotOf(sim: TouchPlayerSim, player: Player): SaveSnapshot {
    return {
      level: player.level,
      hp: sim.hp,
      maxHp: player.maxHp,
      exp: player.exp,
      map: MAIN_WORLD.name,
      channel: this.channel,
      x: sim.x,
      y: sim.y,
    };
  }

  /** A seat with no account behind it saves nothing; the caller owns what a thrown save costs. */
  private writeSave(sessionId: string): void {
    const accountId = this.accounts.get(sessionId);
    const sim = this.sims.get(sessionId);
    const player = this.state.players.get(sessionId);
    if (accountId === undefined || !sim || !player) return;
    saveCharacter(accountId, this.snapshotOf(sim, player));
  }

  private tick(ctx: StepContext): void {
    const started = performance.now();
    const now = started; // one clock per tick: the hurt and respawn stamps are compared against it

    for (const [sessionId, sim] of this.sims) {
      // a kicked seat is a statue: the frame is dropped before it is consumed, so the numbers cannot move
      if (this.kicked.has(sessionId)) continue;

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
      // the press edge is read off the last step's key, which the step below overwrites
      startSwing(sim, input.attack);
      stepPlayer(sim, input, MAIN_WORLD, ctx.dt);
      const hits = resolveHits(sim, this.monsters.values());

      const player = this.state.players.get(sessionId);
      if (!player) continue;
      // the one EXP award in the room, in the hitter's own loop: `killed` is true on exactly one body's
      // call per mob, so two players on one mob pay once, to the last hitter
      for (const hit of hits) {
        if (!hit.killed) continue;
        const kind = MONSTER_KINDS[kindOfMonsterId(hit.id)];
        if (!kind) continue;
        const next = applyExp(
          { level: player.level, exp: player.exp, maxHp: player.maxHp, hp: sim.hp },
          kind.exp,
        );
        player.level = next.level;
        player.exp = next.exp;
        player.maxHp = next.maxHp;
        // the sim owns hp and the touch pass below copies it onto the wire after this, so the refill has
        // to be taken there — and never for a body that died, which the respawn path already makes whole
        if (!sim.dead) sim.hp = next.hp;
      }
      player.x = sim.x;
      player.y = sim.y;
      player.vx = sim.vx;
      player.vy = sim.vy;
      player.facing = sim.facing;
      player.onGround = sim.onGround;
      player.anim = playerAnim(sim);
    }

    // autosave rides the tick that already runs: better-sqlite3 is synchronous, so a second timer or
    // an await here would either double-write the row or stall the simulation
    for (const sessionId of this.accounts.keys()) {
      const due = this.saveDue.get(sessionId);
      if (due === undefined || now < due) continue;
      // a save that throws costs this window, not the world: the tick carries on and so does the player
      try {
        this.writeSave(sessionId);
      } catch (err) {
        console.error(`[saves] autosave for account ${this.accounts.get(sessionId)} failed`, err);
      }
      // and the next due tick tries again
      this.saveDue.set(sessionId, now + AUTOSAVE_MS);
    }

    for (const [id, mob] of this.monsters) {
      stepMonster(mob, MAIN_WORLD, ctx.dt);

      if (mob.dead) {
        // the schema delete and re-add are the announcement: no dead flag crosses the wire
        if (mob.respawnLeftMs > 0) {
          if (this.state.monsters.has(id)) this.state.monsters.delete(id);
          continue;
        }
        const kind = MONSTER_KINDS[mob.kind];
        if (!kind) continue;
        respawnMonster(mob, kind);
        const reborn = new Monster();
        writeMonster(reborn, mob);
        this.state.monsters.set(id, reborn);
        continue;
      }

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
