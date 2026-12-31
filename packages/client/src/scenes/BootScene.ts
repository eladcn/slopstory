import Phaser from 'phaser';
import { MAIN_WORLD, PLAYER_H, PLAYER_W } from '@slopstory/shared';
import { reportArtFailure } from '../hud';
import { token, tokenColor } from '../tokens';

/** The one committed atlas; the world's tiles and the mob are frames of it. */
export const WORLD_ATLAS = 'world';
/** GameScene asks for these by texture key, so each becomes a texture of its own off the atlas. */
const ATLAS_RECIPE_KEYS = ['ground-cap', 'loam-tile', 'ladder-tile', 'mob-slime'] as const;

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
  }

  create(): void {
    if (this.artFailed) {
      reportArtFailure(this.game.canvas.parentElement ?? document.body);
      return;
    }

    const g = this.make.graphics({ x: 0, y: 0 }, false);
    const ink = tokenColor('--border-ink');
    const outline = Number.parseInt(token('--avatar-outline'), 10);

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

    // #97/#98 delete this block by putting the designer's hero frames on the avatar; until then the
    // ten poses are the only art the game still draws at boot.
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

      // the swing: an arm and blade out on the leading edge, feet planted as they are in the run pose
      body(fill, 4, () => {
        g.fillStyle(ink);
        g.fillRect(2, PLAYER_H - 8, 8, 8); // trailing foot planted
        g.fillRect(PLAYER_W - 12, PLAYER_H - 4, 10, 4); // leading foot planted
        g.fillRect(PLAYER_W - 10, 22, 10, 4); // arm out on the leading edge
        g.fillRect(PLAYER_W - 4, 14, 4, 16); // the blade, held off the body's front edge
      });
      g.generateTexture(`avatar-attack-${identity}`, PLAYER_W, PLAYER_H);
    }

    g.destroy();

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
