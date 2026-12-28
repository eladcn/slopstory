import { schema, t, type SchemaType } from '@colyseus/schema';

/** Wire state only: the simulation lives server-side in MapRoom. */
export const Player = schema(
  {
    x: t.number(),
    y: t.number(),
    facing: t.number(),
    anim: t.string(),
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
