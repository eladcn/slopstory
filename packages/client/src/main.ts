/// <reference types="vite/client" />
import '../../../design/system/tokens.css';
import Phaser from 'phaser';
import { VIEWPORT_H, VIEWPORT_W } from '@slopstory/shared';
import { token } from './tokens';
import { BootScene } from './scenes/BootScene';
import { GameScene } from './scenes/GameScene';
import { mountGate } from './gate';

const root = document.getElementById('app')!;
const gate = mountGate(root, () => {
  gate.unmount(); // the buttons leave the DOM here, so no door can be taken twice
  startGame();
});

// Which door was chosen changes nothing yet — a guest and an account both join the same room.
function startGame(): void {
  new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'app',
    backgroundColor: token('--world-sky'),
    pixelArt: true,
    // NONE keeps the stage at its authored size — a fractional scale would blur the pixel art.
    scale: {
      mode: Phaser.Scale.NONE,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width: VIEWPORT_W,
      height: VIEWPORT_H,
    },
    scene: [BootScene, GameScene],
  });
}
