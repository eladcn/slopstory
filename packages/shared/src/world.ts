import { PLAYER_H } from './constants';

export interface Platform {
  x: number;
  y: number;
  w: number;
  h: number;
  oneWay: boolean;
}

export interface World {
  platforms: Platform[];
  spawn: { x: number; y: number };
  width: number;
  height: number;
}

export const MAIN_WORLD: World = {
  width: 3840, // 3 screens
  height: 720,
  platforms: [{ x: 0, y: 640, w: 3840, h: 80, oneWay: false }],
  spawn: { x: 120, y: 640 - PLAYER_H },
};
