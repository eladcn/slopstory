import Phaser from 'phaser';
import { MAIN_WORLD } from '@slopstory/shared';
import { reportArtFailure } from '../hud';

/** The one committed atlas; the world's tiles and the mob are frames of it. */
export const WORLD_ATLAS = 'world';
/** GameScene asks for these by texture key, so each becomes a texture of its own off the atlas. */
const ATLAS_RECIPE_KEYS = ['ground-cap', 'loam-tile', 'ladder-tile'] as const;

/** The event stings, in the theme's own shape: the key is the file, and no scene names a file. */
export const SFX_FILES = {
  hit: 'hit.wav',
  kill: 'kill.wav',
  death: 'death.wav',
  respawn: 'respawn.wav',
} as const;
export type SfxEvent = keyof typeof SFX_FILES;

export class BootScene extends Phaser.Scene {
  private artFailed = false;

  constructor() {
    super('boot');
  }

  preload(): void {
    // an audio file reports the same loaderror as the atlas, and a missing theme is silence, not a lost world:
    // the art dialog stays the atlas's own
    this.load.once('loaderror', (file?: { type?: string }) => {
      if (file?.type === 'audio') return;
      this.artFailed = true;
    });
    this.load.atlas(WORLD_ATLAS, '/assets/world.png', '/assets/world.json');
    const theme = MAIN_WORLD.theme;
    if (theme) this.load.audio(theme.key, '/assets/audio/' + theme.file);
    for (const [key, file] of Object.entries(SFX_FILES))
      this.load.audio(key, '/assets/audio/' + file);
  }

  create(): void {
    if (this.artFailed) {
      reportArtFailure(this.game.canvas.parentElement ?? document.body);
      return;
    }

    // One frame each, cut where world.json says the frame is, off the atlas's own loaded image.
    for (const key of ATLAS_RECIPE_KEYS) {
      const frame = this.textures.get(WORLD_ATLAS).get(key);
      this.textures.addSpriteSheetFromAtlas(key, {
        atlas: WORLD_ATLAS,
        frame: key,
        frameWidth: frame.width,
        frameHeight: frame.height,
      });
    }

    this.scene.start('game');
  }
}
