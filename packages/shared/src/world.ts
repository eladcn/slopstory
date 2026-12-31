import { PLAYER_H, SOUND_FADE_MS } from './constants';

export interface Platform {
  x: number;
  y: number;
  w: number;
  h: number;
  oneWay: boolean;
}

export interface Ladder {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a mob lives: its patrol, speed and stats all come from the authored kind. */
export interface SpawnMonster {
  kind: string;
}

/**
 * The map's own music bed, authored beside the map: where the file is, the key it loads under, and the
 * window its loop seam is cut from. `durationSec` is measured off the committed bytes, never typed.
 */
export interface WorldTheme {
  file: string;
  key: string;
  durationSec: number;
  loopFadeMs: number;
}

export interface World {
  name: string;
  platforms: Platform[];
  ladders: Ladder[];
  monsters: SpawnMonster[];
  theme?: WorldTheme;
  spawn: { x: number; y: number };
  width: number;
  height: number;
}

export const MAIN_WORLD: World = {
  name: 'Fernhollow Glade',
  width: 3840, // 3 screens
  height: 704,
  platforms: [
    { x: 0, y: 640, w: 3840, h: 64, oneWay: false },
    // oneWay is honest: stepPlayer lands only from above (prevFeet <= pl.y), so there is no side collision
    { x: 1216, y: 544, w: 320, h: 12, oneWay: true },
    // run-under/jump-upon slab: top 96 px off the ground, inside the measured ~103 px jump rise
    { x: 2048, y: 544, w: 256, h: 12, oneWay: true },
    // high deck: top 192 px up, beyond jump reach — the ladder below it is the only way up
    { x: 2688, y: 448, w: 256, h: 12, oneWay: true },
  ],
  // top == the high deck's top y, bottom == the ground surface: climbing out stands you on the deck
  ladders: [{ x: 2784, y: 448, w: 32, h: 192 }],
  // one ambient mob on the ground run by spawn; its patrol (900..1500) is walked under the slab at
  // x 1216, whose top y 544 sits above the mob's feet at 640
  monsters: [{ kind: 'slime' }],
  // the bed is map data: a scene never names a file, and the length is the granule position of the last
  // Ogg page in the committed bytes over the Vorbis sample rate (107.662948 s), asserted in assets.test.ts
  theme: {
    file: 'fernhollow-glade.ogg',
    key: 'fernhollow-glade',
    durationSec: 107.663,
    loopFadeMs: SOUND_FADE_MS,
  },
  // design/hud/hud.html draws the player standing here (empty state: avatar left 1008, nameplate 1020) —
  // clear of the controls panel (x 16–248), the centred callout (x ~340–940) and the You chip (x >1176).
  // ponytail: 40px join stagger (MapRoom.onJoin) reaches the You chip by the 6th player; raise the
  // stagger or spread spawns in a row if an 8-player lobby ever reads as stacked.
  spawn: { x: 1008, y: 640 - PLAYER_H },
};
