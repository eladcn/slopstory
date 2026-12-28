/// <reference types="vite/client" />
import Phaser from 'phaser';
import { VIEWPORT_H, VIEWPORT_W } from '@slopstory/shared';
import { BootScene } from './scenes/BootScene';
import { GameScene } from './scenes/GameScene';

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'app',
  backgroundColor: '#10131a',
  pixelArt: true,
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: VIEWPORT_W,
    height: VIEWPORT_H,
  },
  scene: [BootScene, GameScene],
});
