import { PLAYER_H } from './constants';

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

export interface World {
  name: string;
  platforms: Platform[];
  ladders: Ladder[];
  spawn: { x: number; y: number };
  width: number;
  height: number;
}

/** The room's seat limit; the HUD's `Players n/8` label prints this same number. */
export const MAX_PLAYERS = 8;

/** Names handed out in join order, so the first two tabs are the mock's Pip and Jo. */
export const PLAYER_NAMES = ['Pip', 'Jo', 'Ash', 'Wren', 'Bo', 'Ida', 'Ned', 'Sunny'];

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
  // design/hud/hud.html draws the player standing here (empty state: avatar left 1008, nameplate 1020) —
  // clear of the controls panel (x 16–248), the centred callout (x ~340–940) and the You chip (x >1176).
  // ponytail: 40px join stagger (MapRoom.onJoin) reaches the You chip by the 6th player; raise the
  // stagger or spread spawns in a row if an 8-player lobby ever reads as stacked.
  spawn: { x: 1008, y: 640 - PLAYER_H },
};
