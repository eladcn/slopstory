import {
  ATTACK_ACTIVE_MS,
  ATTACK_COOLDOWN_MS,
  ATTACK_DAMAGE,
  MONSTER_KINDS,
  MONSTER_RESPAWN_MS,
  PATROL_SPEED,
  PLAYER_W,
  TICK_MS,
  kindOfMonsterId,
} from '@slopstory/shared';
import { Client, type Room } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startTestServer, type TestServer } from './helpers/server';

// Node's global WebSocket is the point here: two real tabs, the declared input path in, the wire out.
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const SWING_TICKS = Math.ceil((ATTACK_ACTIVE_MS + ATTACK_COOLDOWN_MS) / TICK_MS) + 2;

// Stood off from the mob by these pixels, written out rather than read off ATTACK_REACH: the swing has
// to land at a real distance through the server, and a reach of 0 must not be able to pass this file.
const STAND_OFF = 12;
const BAND = 18;
const BACK_OFF = 12; // room taken when you have to turn round before swinging

interface WireMonster {
  x: number;
  y: number;
  facing: number;
  anim: string;
  hp: number;
}

interface MonstersMap {
  get(id: string): WireMonster | undefined;
  has(id: string): boolean;
  forEach(cb: (mob: WireMonster, id: string) => void): void;
}

interface SelfState {
  x: number;
  y: number;
  facing: number;
}

interface WireInput {
  moveX: number;
  jump: boolean;
  up: boolean;
  down: boolean;
  attack: boolean;
}

interface Fighter {
  room: Room;
  input: { data: WireInput; send(): number };
}

const monstersOf = (room: Room): MonstersMap | undefined =>
  (room.state as { monsters?: MonstersMap } | undefined)?.monsters;

const mobOf = (room: Room, id: string): WireMonster | undefined => monstersOf(room)?.get(id);

const selfOf = (room: Room): SelfState | undefined =>
  (
    room.state as { players?: { get(id: string): SelfState | undefined } } | undefined
  )?.players?.get(room.sessionId);

/** Gap, in pixels, between the attacker's leading body edge and the near edge of the mob. */
function gapAhead(p: SelfState, m: WireMonster): { toRight: boolean; gap: number } {
  const toRight = m.x >= p.x;
  return { toRight, gap: toRight ? m.x - (p.x + PLAYER_W) : p.x - (m.x + PLAYER_W) };
}

/** Walk so the mob ends up stood off in front of you, facing it; the swing itself is the server's affair. */
function nextMove(p: SelfState, m: WireMonster): { moveX: -1 | 0 | 1; inBand: boolean } {
  const { toRight, gap } = gapAhead(p, m);
  const facingMob = toRight ? p.facing >= 0 : p.facing < 0;
  if (facingMob && gap >= STAND_OFF && gap < STAND_OFF + BAND) return { moveX: 0, inBand: true };
  // too close, or in the band but looking the wrong way: give room, then come back in facing it
  if (gap < STAND_OFF + (facingMob ? 0 : BACK_OFF))
    return { moveX: toRight ? -1 : 1, inBand: false };
  return { moveX: toRight ? 1 : -1, inBand: false }; // close in, which is also what turns you to face it
}

async function until(what: string, probe: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(20);
  }
}

let server: TestServer;
const joined: Room[] = [];
let mobId: string;

async function join(): Promise<Room> {
  const room = await new Client(BASE_URL(server.port)).joinOrCreate('map');
  joined.push(room);
  return room;
}

async function leave(...rooms: Room[]): Promise<void> {
  await Promise.allSettled(rooms.map((room) => room.leave(true)));
}

/** A joined client whose first snapshot has landed: no state, no mob to aim at. */
async function joinReady(): Promise<Room> {
  const room = await join();
  await until('the mob to reach a tab', () => mobOf(room, mobId) !== undefined, 5000);
  return room;
}

/** A joined client holding the room's declared input — the only way anything presses a key here. */
async function joinFighter(): Promise<Fighter> {
  const room = await joinReady();
  return { room, input: room.input<WireInput>({ mode: 'reliable' }) };
}

function frame(fighter: Fighter, moveX: -1 | 0 | 1, attack: boolean): void {
  fighter.input.data.moveX = moveX;
  fighter.input.data.jump = false;
  fighter.input.data.up = false;
  fighter.input.data.down = false;
  fighter.input.data.attack = attack;
  fighter.input.send();
}

/**
 * Walk the mob into the band in front of you and press: key down for one frame, up for longer than the
 * swing plus its cooldown, so every press is a press and never a hold. Returns when the mob's hp leaves
 * `fromHp`, with the time of the press that did it.
 */
async function pressUntilDamage(fighter: Fighter, fromHp: number, ms = 25_000): Promise<number> {
  const started = Date.now();
  let pressedAt = started;
  let sincePress = SWING_TICKS;
  while (mobOf(fighter.room, mobId)?.hp === fromHp) {
    if (Date.now() - started > ms) throw new Error(`never landed a hit on a mob at hp ${fromHp}`);
    const mob = mobOf(fighter.room, mobId);
    const self = selfOf(fighter.room);
    const move = mob && self ? nextMove(self, mob) : { moveX: 0 as const, inBand: false };
    const attack = move.inBand && sincePress >= SWING_TICKS;
    if (attack) {
      pressedAt = Date.now();
      sincePress = 0;
    } else sincePress++;
    frame(fighter, move.moveX, attack);
    await wait(TICK_MS);
  }
  return pressedAt;
}

beforeAll(async () => {
  server = await startTestServer();
  const probe = await join();
  await until(
    'the mob to reach the wire',
    () => {
      const ids: string[] = [];
      monstersOf(probe)?.forEach((_mob, id) => ids.push(id));
      mobId = ids[0]!;
      return ids.length > 0;
    },
    20_000,
  );
}, 60_000);

afterAll(async () => {
  await leave(...joined);
  await server?.stop();
});

describe('combat over the wire', () => {
  it('one press in front of the mob takes ATTACK_DAMAGE off it, and the other tab sees it within a second', async () => {
    const attacker = await joinFighter();
    const other = await joinReady();
    const before = mobOf(other, mobId)!.hp; // a number: the schema entry is live and mutates under you

    const pressedAt = await pressUntilDamage(attacker, before);
    await until(
      'the second tab to see the hp drop',
      () => mobOf(other, mobId)?.hp === before - ATTACK_DAMAGE,
      1000,
    );
    const seenAfterPress = Date.now() - pressedAt;

    expect(mobOf(attacker.room, mobId)!.hp).toBe(before - ATTACK_DAMAGE);
    expect(seenAfterPress).toBeLessThan(1000); // press to visible, read off the wire, never a frame rate
    console.log(
      `[combat] hp ${before} -> ${before - ATTACK_DAMAGE}: the second tab had it ` +
        `${seenAfterPress}ms after the press that landed`,
    );

    await leave(attacker.room, other);
  }, 60_000);

  it("a client's claimed hp and claimed kill change nothing about the mob", async () => {
    const other = await joinReady();
    const claimer = await joinReady();
    const before = mobOf(other, mobId)!.hp;

    // there is no handler for these; the SDK's own answer to an unhandled type is to drop the sender
    try {
      claimer.send('damage', { id: mobId, hp: 0 });
      claimer.send('kill', { id: mobId });
    } catch {
      // the sender is gone — nothing it said could have reached the simulation
    }
    await wait(500);

    const after = mobOf(other, mobId);
    expect(after?.hp).toBe(before); // exactly where it was — no hp the client claimed moved it
    expect(after).toBeDefined(); // and the mob is still on the map, still alive

    await leave(other, claimer);
  }, 60_000);

  it('the killing swing deletes the mob from both tabs, and it walks its patrol again after MONSTER_RESPAWN_MS', async () => {
    const attacker = await joinFighter();
    const other = await joinReady();

    for (;;) {
      const mob = mobOf(other, mobId);
      if (!mob) break; // deleted: the killing swing has landed
      const before = mob.hp;
      await pressUntilDamage(attacker, before);
      await until(
        'the hit to reach the second tab',
        () => {
          const m = mobOf(other, mobId);
          return !m || m.hp !== before;
        },
        3000,
      );
    }

    await until(
      'the mob to leave both tabs',
      () => !monstersOf(other)?.has(mobId) && !monstersOf(attacker.room)?.has(mobId),
      1000,
    );

    const killedAt = Date.now();
    await until(
      'the mob to walk its patrol again',
      () => monstersOf(other)?.has(mobId) === true,
      MONSTER_RESPAWN_MS + 5000,
    );
    const tookMs = Date.now() - killedAt;

    const kind = MONSTER_KINDS[kindOfMonsterId(mobId)]!;
    const reborn = mobOf(other, mobId)!;
    const justSpawned = (PATROL_SPEED * 3 * TICK_MS) / 1000; // no more than three ticks of ambling since the respawn
    expect(reborn.hp).toBe(kind.hp); // back at full hp, not at the 0 it died on
    expect(reborn.x).toBeGreaterThanOrEqual(kind.patrol.x0); // back at the patrol's left bound
    expect(reborn.x).toBeLessThan(kind.patrol.x0 + justSpawned);
    expect(Math.abs(tookMs - MONSTER_RESPAWN_MS)).toBeLessThan(1000); // the tick clock is the respawn clock; this one starts when the delete reaches the tab
    console.log(`[combat] dead for ${tookMs}ms, back at x=${reborn.x} hp=${reborn.hp}`);

    await leave(attacker.room, other);
  }, 120_000);
});
