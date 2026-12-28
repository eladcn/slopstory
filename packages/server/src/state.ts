import { schema, t, type SchemaType } from '@colyseus/schema';

/** The only client→server message. The server owns wire shapes; shared has no runtime deps. */
export const MoveInputSchema = schema(
  { moveX: t.number(), jump: t.boolean(), up: t.boolean(), down: t.boolean() },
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
    anim: t.string(),
    name: t.string(),
  },
  'Player',
);
export type Player = SchemaType<typeof Player>;

export const MapState = schema(
  {
    players: t.map(Player),
  },
  'MapState',
);
export type MapState = SchemaType<typeof MapState>;
