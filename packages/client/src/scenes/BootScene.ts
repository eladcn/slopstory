import Phaser from 'phaser';
import { PLAYER_H, PLAYER_W, TILE } from '@slopstory/shared';

const STONE = 0x6b7280;
const STONE_DARK = 0x3f4756;
const SKIN = 0xf2c14e;
const CLOTH = 0x2f6fb0;
const CLOTH_DARK = 0x1b4372;

export class BootScene extends Phaser.Scene {
  constructor() {
    super('boot');
  }

  create(): void {
    const g = this.make.graphics({ x: 0, y: 0 }, false);

    g.fillStyle(STONE);
    g.fillRect(0, 0, TILE, TILE);
    g.fillStyle(STONE_DARK);
    g.fillRect(0, 0, TILE, 6);
    g.fillRect(TILE - 4, 0, 4, TILE);
    g.generateTexture('platform-tile', TILE, TILE);

    const body = (top: number): void => {
      g.clear();
      g.fillStyle(CLOTH);
      g.fillRect(0, top + 10, PLAYER_W, PLAYER_H - top - 10);
      g.fillStyle(SKIN);
      g.fillRect(4, top, PLAYER_W - 8, 12);
      g.fillStyle(CLOTH_DARK);
      g.fillRect(PLAYER_W - 8, top + 14, 4, 10); // leading edge: which way you face
    };

    body(0);
    g.generateTexture('avatar-idle', PLAYER_W, PLAYER_H);

    body(2);
    g.fillStyle(CLOTH_DARK);
    g.fillRect(2, PLAYER_H - 8, 8, 8); // trailing leg
    g.fillRect(PLAYER_W - 12, PLAYER_H - 4, 10, 4); // leading leg
    g.generateTexture('avatar-run', PLAYER_W, PLAYER_H);

    body(10);
    g.fillStyle(CLOTH_DARK);
    g.fillRect(2, PLAYER_H - 6, PLAYER_W - 4, 6); // tucked legs
    g.generateTexture('avatar-jump', PLAYER_W, PLAYER_H);

    g.destroy();

    this.scene.start('game');
  }
}
