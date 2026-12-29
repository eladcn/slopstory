import {
  HURT_INVULN_MS,
  MAIN_WORLD,
  MONSTER_KINDS,
  PLAYER_H,
  PLAYER_W,
  RESPAWN_MS,
  TICK_MS,
  TOUCH_DAMAGE,
  baseMaxHp,
} from '@slopstory/shared';
import { Client, type Room } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node 22's global WebSocket rides unmodified here: the claim is about the wire, not about transport hooks.

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const GROUND = MAIN_WORLD.platforms.find((p) => !p.oneWay)!;
const GROUND_STAND_Y = GROUND.y - PLAYER_H; // the y every body comes to rest at
const SPAWN = MAIN_WORLD.spawn;
const MOB_ID = `${MAIN_WORLD.monsters[0]!.kind}-0`;

interface NetPlayer {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  anim: string;
  hp: number;
  maxHp: number;
  [key: string]: unknown;
}

const net = (room: Room, id: string): NetPlayer | undefined =>
  (room.state?.players as { get(id: string): NetPlayer | undefined } | undefined)?.get(id);

const mob = (room: Room): { x: number; y: number; hp: number } | undefined =>
  (
    room.state?.monsters as { get(id: string): { x: number; y: number; hp: number } } | undefined
  )?.get(MOB_ID);

/** Hold an input through the declared input channel until released — the way a held key sends frames. */
function holdInput(room: Room, get: () => { moveX: -1 | 0 | 1; jump: boolean }): () => void {
  const input = room.input<{ moveX: number; jump: boolean; up: boolean; down: boolean }>({
    mode: 'reliable',
  });
  const timer = setInterval(() => {
    const frame = get();
    input.data.moveX = frame.moveX;
    input.data.jump = frame.jump;
    input.data.up = false;
    input.data.down = false;
    input.send();
  }, TICK_MS);
  return () => {
    clearInterval(timer);
    input.data.moveX = 0;
    input.data.jump = false;
    input.send();
  };
}

/** Walk toward the slime forever; stand still once overlapping it, stand still entirely once dead. */
function chaseTheMob(room: Room): () => void {
  return holdInput(room, () => {
    const self = net(room, room.sessionId);
    const m = mob(room);
    if (!self || !m || self.hp === 0) return { moveX: 0 as const, jump: false };
    const d = m.x - self.x;
    return { moveX: (Math.abs(d) < 12 ? 0 : d > 0 ? 1 : -1) as -1 | 0 | 1, jump: false };
  });
}

let server: TestServer;
const joined: Room[] = [];

async function join(): Promise<Room> {
  const room = await new Client(BASE_URL(server.port)).joinOrCreate('map');
  joined.push(room);
  return room;
}

beforeAll(async () => {
  server = await startTestServer();
}, 60_000);

afterAll(async () => {
  await Promise.allSettled(joined.map((room) => room.leave(true)));
  await server?.stop();
});

describe('touch damage on the wire', () => {
  // criterion 2 (and criterion 1's feel at server rate): a live player overlapping a live mob
  // loses hp in discrete TOUCH_DAMAGE steps visible on room state, never a per-tick drain.
  it('a live player overlapping a live mob loses hp in discrete wire steps down to 0 and anim dead', async () => {
    const victim = await join();
    const watcher = await join();
    let release = (): void => {};
    try {
      for (let i = 0; i < 500 && !net(victim, victim.sessionId); i++) await wait(20);
      expect(net(victim, victim.sessionId)?.hp).toBe(baseMaxHp());

      const hpSteps: number[] = [];
      const dropTimes: number[] = [];
      release = chaseTheMob(victim);

      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        const self = net(victim, victim.sessionId);
        if (self && (hpSteps.length === 0 || hpSteps[hpSteps.length - 1] !== self.hp)) {
          hpSteps.push(self.hp);
          dropTimes.push(Date.now());
          if (self.hp === 0) break;
        }
        await wait(20);
      }

      expect(hpSteps.length, 'hp never moved — the touch pass is dead code').toBeGreaterThan(2);
      expect(hpSteps[0]).toBe(baseMaxHp());
      expect(hpSteps[hpSteps.length - 1], 'never reached 0').toBe(0);
      for (let i = 1; i < hpSteps.length; i++) {
        expect(hpSteps[i]).toBe(hpSteps[i - 1]! - TOUCH_DAMAGE); // exactly one hit per step
        if (i > 1) {
          // discrete: no two drops inside one invulnerability window — never 3000/TICK_MS of them
          expect(dropTimes[i]! - dropTimes[i - 1]!).toBeGreaterThanOrEqual(HURT_INVULN_MS * 0.7);
        }
      }
      const dead = net(victim, victim.sessionId)!;
      expect(dead.anim).toBe('dead');
      expect(mob(victim)!.hp).toBe(MONSTER_KINDS.slime!.hp); // touching a player never hurts the mob

      // the same steps read on the other tab's copy of the player
      const seen = net(watcher, victim.sessionId)!;
      expect(seen.hp).toBe(0);
      expect(seen.anim).toBe('dead');
      console.log(`[touch-damage] hp over the wire: ${hpSteps.join(' → ')}`);
    } finally {
      release();
    }
  }, 60_000);

  // criterion 3 + criterion 5's wire shape, observed during one death.
  it('driving move/jump on a dead body changes nothing, the wire says dead, and no dead/lastHurtAt rides', async () => {
    const victim = await join();
    const watcher = await join();
    let release = (): void => {};
    try {
      const chase = chaseTheMob(victim);
      const killBy = Date.now() + 40_000;
      while (Date.now() < killBy && net(victim, victim.sessionId)?.hp !== 0) await wait(20);
      chase();
      const died = net(victim, victim.sessionId);
      expect(died?.hp, 'player never died').toBe(0);
      const tDeath = Date.now();

      // the wire's own vocabulary says dead — on both tabs, inside a second — and carries no extra fields
      const entryKeys = Object.keys(died!);
      expect(died!.anim).toBe('dead');
      expect('dead' in died!).toBe(false);
      expect('lastHurtAt' in died!).toBe(false);
      for (const key of ['dead', 'lastHurtAt', 'deadAt']) expect(entryKeys).not.toContain(key);
      const mobKeys = Object.keys(mob(victim)!);
      expect(mobKeys).not.toContain('dead');
      expect(mobKeys).not.toContain('lastHurtAt');
      for (let i = 0; i < 100 && net(watcher, victim.sessionId)?.anim !== 'dead'; i++)
        await wait(20);
      expect(net(watcher, victim.sessionId)!.anim).toBe('dead');
      expect(Date.now() - tDeath).toBeLessThan(1000);

      await wait(150); // let NO_INPUT settle the body: vx decays to 0, a mid-air body lands
      let frozen: { x: number; y: number; vx: number; vy: number } | undefined;
      for (let i = 0; i < 100; i++) {
        const p = net(victim, victim.sessionId);
        if (p && p.onGround && p.hp === 0) {
          frozen = { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
          break;
        }
        await wait(20);
      }
      expect(frozen, 'body never settled on the floor while dead').toBeDefined();

      const samples: string[] = [];
      release = holdInput(victim, () => ({ moveX: 1 as const, jump: true })); // held keys lie dead
      const holdBy = tDeath + RESPAWN_MS - 300; // stay inside the death: the snap would move the body
      while (Date.now() < holdBy) {
        let stillDead = false;
        for (const room of [victim, watcher]) {
          const p = net(room, victim.sessionId);
          if (!p) continue;
          if (p.hp !== 0) continue; // the respawn snap on the other tab lands earlier: only dead frames count
          stillDead = true;
          expect(p.anim, 'the wire stopped reading dead while input was held').toBe('dead');
          samples.push(`${p.x},${p.y},${p.vx},${p.vy}`);
        }
        if (!stillDead) break;
        await wait(25);
      }
      expect(samples.length).toBeGreaterThan(10);
      expect(new Set(samples)).toEqual(
        new Set([`${frozen!.x},${frozen!.y},${frozen!.vx},${frozen!.vy}`]),
      );
      // held right and jump, and the server still integrated it with no horizontal motion at all
      expect(net(victim, victim.sessionId)!.vx).toBe(0);
    } finally {
      release();
    }
  }, 60_000);

  // criterion 4a: automatic respawn from a flat-ground death, on the PRD's clock, controllable again.
  it('respawns a flat-ground death at spawn with full hp, idle and controllable, within RESPAWN_MS + 1 s', async () => {
    const victim = await join();
    let release = (): void => {};
    try {
      // stage the death while the slime is well right of spawn, so it is not camping the seat
      // when the body comes back (its patrol runs straight through the spawn point)
      const farBy = Date.now() + 30_000;
      while (Date.now() < farBy) {
        const m = mob(victim);
        if (m && m.x > SPAWN.x + 200) break;
        await wait(50);
      }
      const chase = chaseTheMob(victim);
      const killBy = Date.now() + 40_000;
      while (Date.now() < killBy && net(victim, victim.sessionId)?.hp !== 0) await wait(20);
      chase();
      expect(net(victim, victim.sessionId)?.hp, 'player never died').toBe(0);
      const tDeath = Date.now();

      // the clock is the one knob: halfway through RESPAWN_MS the body must still be lying there
      await wait(Math.max(0, RESPAWN_MS / 2 - 300));
      expect(net(victim, victim.sessionId)?.hp, 'stood up long before RESPAWN_MS').toBe(0);

      const liveBy = tDeath + RESPAWN_MS + 1000;
      let p: NetPlayer | undefined;
      while (Date.now() < liveBy) {
        p = net(victim, victim.sessionId);
        if (p && p.hp === p.maxHp && p.anim !== 'dead') break;
        await wait(25);
      }
      expect(p, 'never came back').toBeDefined();
      expect(p!.anim).toBe('idle');
      expect(p!.hp).toBe(p!.maxHp);
      expect(Math.abs(p!.x - SPAWN.x)).toBeLessThan(PLAYER_W); // the seat is spawn
      expect(p!.y).toBeGreaterThanOrEqual(SPAWN.y - PLAYER_H); // and on the floor there
      expect(p!.y).toBeLessThanOrEqual(SPAWN.y);
      console.log(
        `[touch-damage] respawned ${Date.now() - tDeath}ms after death (RESPAWN_MS=${RESPAWN_MS})`,
      );

      // controllable again: the same keys that did nothing while dead now move it
      release = holdInput(victim, () => ({ moveX: 1 as const, jump: false }));
      const x0 = net(victim, victim.sessionId)!.x;
      const movedBy = Date.now() + 1000;
      while (Date.now() < movedBy && net(victim, victim.sessionId)!.x - x0 < 50) await wait(25);
      expect(net(victim, victim.sessionId)!.x - x0).toBeGreaterThanOrEqual(50);
    } finally {
      release();
    }
  }, 60_000);

  // criterion 4b: the NO_INPUT release — a body killed mid-air falls and lands before the respawn snap.
  it('lands a mid-air death under gravity before the snap, then stands it at spawn', async () => {
    const victim = await join();
    let release = (): void => {};
    try {
      // stage: walk into the slime until one hit from death, then hop as it closes so the
      // killing touch lands mid-air — the body must then finish its fall while dead
      let jump = false;
      let chase = holdInput(victim, () => {
        const self = net(victim, victim.sessionId);
        const m = mob(victim);
        if (!self || !m || self.hp === 0) return { moveX: 0 as const, jump: false };
        const d = m.x - self.x;
        return { moveX: (Math.abs(d) < 14 ? 0 : d > 0 ? 1 : -1) as -1 | 0 | 1, jump };
      });

      let diedMidAir = false;
      let yAtDeath = 0;
      let tDeath = 0;
      const attemptBy = Date.now() + 70_000;
      while (Date.now() < attemptBy && !diedMidAir) {
        const self = net(victim, victim.sessionId);
        const m = mob(victim);
        if (self && m) {
          jump = self.hp === TOUCH_DAMAGE && Math.abs(m.x - self.x) < 30; // hop as it comes
          if (self.hp === 0) {
            tDeath = Date.now();
            yAtDeath = self.y;
            diedMidAir = self.y < GROUND_STAND_Y - 20;
            if (!diedMidAir) {
              // died on the floor: wait out the respawn and try the hop again
              chase();
              const back = Date.now() + RESPAWN_MS + 1500;
              while (Date.now() < back && net(victim, victim.sessionId)?.hp === 0) await wait(50);
              chase = holdInput(victim, () => {
                const s = net(victim, victim.sessionId);
                const mm = mob(victim);
                if (!s || !mm || s.hp === 0) return { moveX: 0 as const, jump: false };
                const d = mm.x - s.x;
                return { moveX: (Math.abs(d) < 14 ? 0 : d > 0 ? 1 : -1) as -1 | 0 | 1, jump };
              });
            }
          }
        }
        await wait(10);
      }
      chase();
      expect(
        diedMidAir,
        `never died mid-air (last death at y=${yAtDeath}, floor=${GROUND_STAND_Y})`,
      ).toBe(true);

      // hold the keys the whole way down: the release integrates the fall on its own
      release = holdInput(victim, () => ({ moveX: 1 as const, jump: false }));
      let landed = false;
      const landBy = Math.min(Date.now() + RESPAWN_MS, tDeath + RESPAWN_MS);
      while (Date.now() < landBy && !landed) {
        const p = net(victim, victim.sessionId);
        if (!p) break;
        if (p.hp !== 0) break; // respawned before landing — the bound below catches it
        if (p.y === GROUND_STAND_Y && p.onGround && p.anim === 'dead') landed = true;
        await wait(10);
      }
      expect(landed, `body froze at y=${yAtDeath} instead of falling to the floor`).toBe(true);
      release(); // stand still at the respawn, so the pose below reads idle and not run

      const liveBy = tDeath + RESPAWN_MS + 1000;
      let p: NetPlayer | undefined;
      while (Date.now() < liveBy) {
        p = net(victim, victim.sessionId);
        if (p && p.hp === p.maxHp && p.anim !== 'dead') break;
        await wait(25);
      }
      expect(p, 'never came back').toBeDefined();
      expect(p!.anim).toBe('idle');
      expect(p!.hp).toBe(p!.maxHp);
      expect(Math.abs(p!.x - SPAWN.x)).toBeLessThan(PLAYER_W);
      console.log(
        `[touch-damage] mid-air death at y=${yAtDeath} landed at y=${GROUND_STAND_Y}, ` +
          `respawned ${Date.now() - tDeath}ms after death`,
      );
    } finally {
      release();
    }
  }, 120_000);
});
