import Phaser from 'phaser';
import { GROUND_CAP_H, PLAYER_H, PLAYER_W, TILE } from '@slopstory/shared';
import { token, tokenColor } from '../tokens';

export class BootScene extends Phaser.Scene {
  constructor() {
    super('boot');
  }

  create(): void {
    const g = this.make.graphics({ x: 0, y: 0 }, false);
    const ink = tokenColor('--border-ink');
    const outline = Number.parseInt(token('--avatar-outline'), 10);

    // the .ground recipe from tokens.css, split so tiling repeats loam only, never the grass line
    g.fillStyle(ink);
    g.fillRect(0, 0, TILE, 2);
    g.fillStyle(tokenColor('--world-grass-light'));
    g.fillRect(0, 2, TILE, 4);
    g.fillStyle(tokenColor('--world-grass'));
    g.fillRect(0, 6, TILE, 4);
    g.fillStyle(tokenColor('--world-grass-dark'));
    g.fillRect(0, 10, TILE, 2);
    g.generateTexture('ground-cap', TILE, GROUND_CAP_H);

    g.fillStyle(tokenColor('--world-loam'));
    g.fillRect(0, 0, TILE, TILE);
    g.fillStyle(tokenColor('--world-loam-light'));
    g.fillRect(0, 0, TILE, 4);
    g.fillStyle(tokenColor('--world-loam-dark'));
    g.fillRect(0, 20, TILE, 12);
    g.generateTexture('loam-tile', TILE, TILE);

    // the .ladder recipe from tokens.css: ink rails, rung bands every 12 px inside a tile
    g.fillStyle(ink);
    g.fillRect(0, 0, 4, TILE);
    g.fillRect(TILE - 4, 0, 4, TILE);
    g.fillStyle(tokenColor('--world-ladder-rung'));
    g.fillRect(0, 0, TILE, 4);
    g.fillRect(0, 12, TILE, 4);
    g.fillRect(0, 24, TILE, 4);
    g.generateTexture('ladder-tile', TILE, TILE);

    const body = (fill: number, top: number, legs?: () => void): void => {
      g.clear();
      g.fillStyle(fill);
      g.fillRect(0, top, PLAYER_W, PLAYER_H - top);
      g.fillStyle(ink);
      g.fillRect(PLAYER_W - 8, top + 14, 4, 10); // leading edge: which way you face
      legs?.();
      // the ink outline carries the flat fill over grass, loam or sky
      g.lineStyle(outline, ink);
      g.strokeRect(outline / 2, top + outline / 2, PLAYER_W - outline, PLAYER_H - top - outline);
    };

    for (const [identity, cssVar] of [
      ['local', '--avatar-local'],
      ['remote', '--avatar-remote'],
    ] as const) {
      const fill = tokenColor(cssVar);

      body(fill, 0);
      g.generateTexture(`avatar-idle-${identity}`, PLAYER_W, PLAYER_H);

      body(fill, 2, () => {
        g.fillStyle(ink);
        g.fillRect(2, PLAYER_H - 8, 8, 8); // trailing leg
        g.fillRect(PLAYER_W - 12, PLAYER_H - 4, 10, 4); // leading leg
      });
      g.generateTexture(`avatar-run-${identity}`, PLAYER_W, PLAYER_H);

      body(fill, 10, () => {
        g.fillStyle(ink);
        g.fillRect(2, PLAYER_H - 6, PLAYER_W - 4, 6); // tucked legs
      });
      g.generateTexture(`avatar-jump-${identity}`, PLAYER_W, PLAYER_H);

      // a climber is airborne too, so the pose has to separate it from the jump rect
      body(fill, 6, () => {
        g.fillStyle(ink);
        g.fillRect(PLAYER_W - 6, 0, 6, 6); // leading hand reaching for the rail
        g.fillRect(0, 2, 6, 6); // trailing hand gripping the other rail
        g.fillRect(2, PLAYER_H - 8, PLAYER_W - 4, 4); // both feet braced on a rung
      });
      g.generateTexture(`avatar-climb-${identity}`, PLAYER_W, PLAYER_H);
    }

    g.destroy();

    this.scene.start('game');
  }
}
