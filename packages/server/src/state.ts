import { schema, t, type SchemaType } from '@colyseus/schema';

/** The only client→server message. The server owns wire shapes; shared has no runtime deps. */
export const MoveInputSchema = schema(
  { moveX: t.number(), jump: t.boolean(), up: t.boolean(), down: t.boolean(), attack: t.boolean() },
  'MoveInput',
);
export type MoveInputSchema = SchemaType<typeof MoveInputSchema>;

/**
 * Wire state only: the simulation lives server-side in MapRoom. Everything `stepPlayer` integrates is
 * published, so a client rollback has a full restore point (`onGround` adopted verbatim, numbers smoothed).
 */
export const Player = schema(
  {
    x: t.number(),
    y: t.number(),
    vx: t.number(),
    vy: t.number(),
    facing: t.number(),
    onGround: t.boolean(),
    /** 'idle' | 'run' | 'jump' | 'climb' from `playerAnim`, plus 'dead' — the flat pose only the room sets. */
    anim: t.string(),
    name: t.string(),
    // server-written only, from client.auth; the client can never claim an identity
    handle: t.string(),
    // server-written like `handle`: 'character' when a row backed the session, 'guest' otherwise
    kind: t.string(),
    // one of LOOKS, the server falling back to the first when a hand-edited row names none
    look: t.string(),
    // server-written like `handle`: true the instant this seat's session is retired, before its socket goes
    kicked: t.boolean(),
    // server-owned: no client path writes these, the HUD only prints what arrives
    hp: t.number(),
    maxHp: t.number(),
    level: t.number(),
    exp: t.number(),
  },
  'Player',
);
export type Player = SchemaType<typeof Player>;

/**
 * A mob's wire shape: what a client draws. `kind`, `dir` and the patrol stay server-side — the client
 * reads authored kind data from MONSTER_KINDS, so repeating it per mob per tick would be dead weight.
 */
export const Monster = schema(
  { x: t.number(), y: t.number(), facing: t.number(), anim: t.string(), hp: t.number() },
  'Monster',
);
export type Monster = SchemaType<typeof Monster>;

/** The tick's measured cost, published once per stats window so the crowd claim is readable from the wire. */
export const TickStats = schema(
  {
    p50Ms: t.number(),
    p95Ms: t.number(),
    playerCount: t.number(),
  },
  'TickStats',
);
export type TickStats = SchemaType<typeof TickStats>;

export const MapState = schema(
  {
    players: t.map(Player),
    monsters: t.map(Monster),
    stats: t.ref(TickStats),
    channel: t.number(),
  },
  'MapState',
);
export type MapState = SchemaType<typeof MapState>;
