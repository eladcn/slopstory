import { type Room, Client } from '@colyseus/sdk';
import {
  GROUND_CAP_H,
  MAIN_WORLD,
  PLAYER_H,
  PLAYER_W,
  type MoveInput,
  VIEWPORT_H,
  VIEWPORT_W,
} from '@slopstory/shared';
import Phaser from 'phaser';
import { installDevtools } from '../devtools';
import { token, tokenColor } from '../tokens';

interface NetPlayer {
  x: number;
  y: number;
  facing: number;
  anim: string;
}

export class GameScene extends Phaser.Scene {
  private sprites = new Map<string, Phaser.GameObjects.Sprite>();
  private room?: Room;
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private lastSent = '';

  constructor() {
    super('game');
  }

  async create(): Promise<void> {
    for (const pl of MAIN_WORLD.platforms) {
      const cx = pl.x + pl.w / 2;
      this.add.tileSprite(cx, pl.y + GROUND_CAP_H / 2, pl.w, GROUND_CAP_H, 'ground-cap');
      const bodyH = pl.h - GROUND_CAP_H;
      this.add.tileSprite(cx, pl.y + GROUND_CAP_H + bodyH / 2, pl.w, bodyH, 'loam-tile');
    }
    this.cameras.main.setBounds(0, 0, MAIN_WORLD.width, MAIN_WORLD.height);

    const client = new Client();
    let room: Room;
    try {
      room = await client.joinOrCreate('map');
    } catch {
      this.showDisconnect();
      return;
    }
    this.room = room;

    this.cursors = this.input.keyboard!.createCursorKeys();
    this.keys = this.input.keyboard!.addKeys('A,D,W,S') as Record<
      string,
      Phaser.Input.Keyboard.Key
    >;

    room.onLeave(() => this.showDisconnect());

    if (import.meta.env.DEV) installDevtools(room, () => room.state.players.get(room.sessionId));
  }

  update(): void {
    const room = this.room;
    if (!room) return;

    const left = this.cursors.left.isDown || this.keys.A!.isDown;
    const right = this.cursors.right.isDown || this.keys.D!.isDown;
    const jump = this.cursors.space.isDown || this.cursors.up.isDown || this.keys.W!.isDown;
    const moveX: MoveInput['moveX'] = right === left ? 0 : right ? 1 : -1;
    const input: MoveInput = { moveX, jump };
    const encoded = JSON.stringify(input);
    if (encoded !== this.lastSent) {
      this.lastSent = encoded;
      room.send('input', input);
    }

    const live = new Set<string>();
    room.state.players.forEach((player: NetPlayer, key: string) => {
      live.add(key);
      const texture = `avatar-${player.anim}-${key === room.sessionId ? 'local' : 'remote'}`;
      let sprite = this.sprites.get(key);
      if (!sprite) {
        sprite = this.add.sprite(player.x + PLAYER_W / 2, player.y + PLAYER_H / 2, texture);
        this.sprites.set(key, sprite);
        if (key === room.sessionId) this.cameras.main.startFollow(sprite, true);
      }
      sprite.setPosition(player.x + PLAYER_W / 2, player.y + PLAYER_H / 2);
      sprite.setTexture(texture);
      sprite.setFlipX(player.facing < 0);
    });

    for (const [key, sprite] of this.sprites) {
      if (live.has(key)) continue;
      sprite.destroy();
      this.sprites.delete(key);
    }
  }

  private showDisconnect(): void {
    this.cameras.main.stopFollow();
    const text = this.add
      .text(VIEWPORT_W / 2, VIEWPORT_H / 2, 'Disconnected — click to retry', {
        color: token('--text-primary'),
        fontSize: '32px',
      })
      .setOrigin(0.5)
      .setDepth(10);
    const pad = Number.parseInt(token('--space-6'), 10);
    const bounds = text.getBounds();
    this.add
      .graphics()
      .setDepth(9)
      .fillStyle(tokenColor('--surface-panel'))
      .fillRect(bounds.x - pad, bounds.y - pad, bounds.width + pad * 2, bounds.height + pad * 2);
    this.input.once('pointerdown', () => location.reload());
  }
}
