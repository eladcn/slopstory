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
import { createPrediction, type Prediction } from '../prediction';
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
  private prediction?: Prediction;
  private predicted = false;
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;

  constructor() {
    super('game');
  }

  async create(): Promise<void> {
    // ladders under platforms, so a platform cap hides the rung that meets it
    for (const l of MAIN_WORLD.ladders)
      this.add.tileSprite(l.x + l.w / 2, l.y + l.h / 2, l.w, l.h, 'ladder-tile');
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
    const prediction = createPrediction(room);
    prediction.attach();
    this.prediction = prediction;

    this.cursors = this.input.keyboard!.createCursorKeys();
    this.keys = this.input.keyboard!.addKeys('A,D,W,S') as Record<
      string,
      Phaser.Input.Keyboard.Key
    >;

    room.onLeave(() => this.showDisconnect());

    if (import.meta.env.DEV) installDevtools(room, prediction);
  }

  update(): void {
    const room = this.room;
    const prediction = this.prediction;
    if (!room || !prediction) return;
    if (!this.predicted) this.predicted = prediction.attachLocal(); // self may not be in state yet

    const left = this.cursors.left.isDown || this.keys.A!.isDown;
    const right = this.cursors.right.isDown || this.keys.D!.isDown;
    // per design #5 the vertical keys are shared: ↑/W is jump AND climb-up, ↓/S is down (drop + climb-down)
    const up = this.cursors.up.isDown || this.keys.W!.isDown;
    const down = this.cursors.down.isDown || this.keys.S!.isDown;
    const jump = this.cursors.space.isDown || up;
    const moveX: MoveInput['moveX'] = right === left ? 0 : right ? 1 : -1;
    const held = prediction.externalInput(); // devtools-staged input, held like a pressed key
    // send the due steps first, then read render values — the SDK warns on the reverse order
    prediction.step(
      prediction.predict.tick(performance.now()),
      held?.moveX ?? moveX,
      held?.jump ?? jump,
      held?.down ?? down,
      held?.up ?? up,
    );

    // the frames before the first state message have no players map: input flows, sync waits
    const players = prediction.players();
    if (!players) return;

    const live = new Set<string>();
    players.forEach((player: NetPlayer, key: string) => {
      live.add(key);
      const local = key === room.sessionId;
      const pos = prediction.renderPos(key) ?? player;
      // local anim/facing come off the predicted sim, so they never wait a round trip; facing is never interpolated
      const anim = local && this.predicted ? prediction.localAnim() : player.anim;
      const facing = local && this.predicted ? prediction.localFacing() : player.facing;
      const texture = `avatar-${anim}-${local ? 'local' : 'remote'}`;
      let sprite = this.sprites.get(key);
      if (!sprite) {
        sprite = this.add.sprite(pos.x + PLAYER_W / 2, pos.y + PLAYER_H / 2, texture);
        this.sprites.set(key, sprite);
        if (local) this.cameras.main.startFollow(sprite, true);
      }
      sprite.setPosition(pos.x + PLAYER_W / 2, pos.y + PLAYER_H / 2);
      sprite.setTexture(texture);
      sprite.setFlipX(facing < 0);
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
