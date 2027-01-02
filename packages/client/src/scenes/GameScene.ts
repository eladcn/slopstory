import { type Room, Client } from '@colyseus/sdk';
import {
  ENGAGED_MOB_MS,
  GROUND_CAP_H,
  MAIN_WORLD,
  MAP_IS_FULL,
  MONSTER_KINDS,
  PLAYER_H,
  PLAYER_W,
  VIEWPORT_W,
  type MoveInput,
  kindOfMonsterId,
} from '@slopstory/shared';
import Phaser from 'phaser';
import atlasManifest from '../../public/assets/atlas-manifest.json';
import { audioEngine, loopPoints, type AudioEngine } from '../audio';
import { mountChannelList, type ChannelList } from '../channels';
import { frameAt, heroSet, mobSet } from '../heroFrames';
import { bandDepth, bandMembers, isWebGL, type Band } from '../mapArt';
import { createHud, type Hud, type MobBar, syncSound, wireRoom, wireSound } from '../hud';
import { type KickedPose, type KickedSelf } from '../kicked';
import { kindWord, tagIdentity, tagLook, tagSeat, type TagLook } from '../nametag';
import { token } from '../tokens';
import {
  installDevtools,
  type DevtoolBand,
  type DevtoolMap,
  type DevtoolTagSeat,
  type DevtoolTexture,
} from '../devtools';
import { createPrediction, type Prediction } from '../prediction';
import { WORLD_ATLAS, type SfxEvent } from './BootScene';

interface NetPlayer {
  x: number;
  y: number;
  facing: number;
  anim: string;
  name: string;
  kind: string;
  look: string;
  level: number;
  exp: number;
  hp: number;
  maxHp: number;
  /** the wire's word for this seat having been signed out behind its back; absent until the server sets it */
  kicked?: boolean;
}

interface NetMonster {
  x: number;
  y: number;
  facing: number;
  anim: string;
  hp: number;
}

/** A body and its name tag are one entry: the sweep that drops a departed player drops both. */
interface Avatar {
  sprite: Phaser.GameObjects.Sprite;
  tag: Phaser.GameObjects.Text;
  /** the guest's word, a second node beside the name: Phaser 4.3 has no rich text for two colours on one body */
  kind?: Phaser.GameObjects.Text;
}

/**
 * The part of the committed art contract a body is drawn from. `sets` carries each set's frames in
 * the order they were AUTHORED — order is cadence, and the atlas's own key order is alphabetical —
 * `frameMs` how long each is worn, and the two scales what a source-pixel frame draws at: the hero's
 * and the mob's canvases are sized apart, so one number would stretch one of them.
 */
interface AtlasArt {
  sets: Record<string, string[]>;
  frameMs: Record<string, number>;
  heroScale: { w: number; h: number };
  mobScale: { w: number; h: number };
  /** the four parallax strips, in draw order, each with the factor it scrolls at */
  bands: Band[];
}

/** The two events the world stings for: the names are BootScene's load table's own keys, never a file. */
const HIT: SfxEvent = 'hit';
const KILL: SfxEvent = 'kill';

/** The first join answers with the list for one refusal only: the room's own cap, said in its own words. */
export function firstJoinFailure(error: unknown): 'channels' | 'disconnected' {
  return error instanceof Error && error.message === MAP_IS_FULL ? 'channels' : 'disconnected';
}

export class GameScene extends Phaser.Scene {
  private sprites = new Map<string, Avatar>();
  private mobSprites = new Map<string, Phaser.GameObjects.Sprite>();
  private room?: Room;
  private prediction?: Prediction;
  private predicted = false;
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private hud!: Hud;
  private channels?: ChannelList;
  /** the channel list is up: the world keeps ticking behind the scrim, but this body takes no input */
  private paused = false;
  private client = new Client();
  private unwire?: () => void;
  private frozen = false;
  private tagLooks!: { local: TagLook; remote: TagLook };
  private heroArt!: AtlasArt;
  private mobLift!: number;
  /** what `__slop.map()` reports: the Canvas answer, with no bands at all, is a state and never a hole */
  private mapReport: DevtoolMap = { renderer: 'canvas', bands: 0, members: 0, layers: 0 };
  /** the GPU layers with the band row each draws, kept so `__slop` can read where the strips really sit */
  private bandLayers: { band: Band; layer: Phaser.GameObjects.SpriteGPULayer }[] = [];
  /** Last hp seen on the wire per mob: a decrease from here is the only confirmed hit the client gets. */
  private lastMobHp = new Map<string, number>();
  /** The mob the chip is answering for, and when it was last hit; undefined means no chip is up. */
  private engaged?: { id: string; at: number };
  /** The last progression numbers seen for this seat: a rise from here is the server's award arriving. */
  private lastSelf?: { level: number; exp: number; maxHp: number };
  // the last frame the world still called ours, kept for the dialog that arrives after it goes quiet
  private lastKnown?: { name: string; map: string; channel: number };
  private kickedSeen = false;
  /** Read at use, not at construction: the scene is built inside `new Phaser.Game`, before the engine exists. */
  private get audio(): AudioEngine | undefined {
    return audioEngine();
  }
  /** The one-gesture resume, kept so `shutdown` can drop both arms. */
  private wake?: () => void;

  constructor(private readonly onKickedSeat?: (self: KickedSelf) => void) {
    super('game');
  }

  async create(): Promise<void> {
    // read once the document is up, like BootScene reads its colours
    this.tagLooks = { local: tagLook(true), remote: tagLook(false) };
    this.heroArt = {
      sets: atlasManifest.sets,
      frameMs: atlasManifest.frameMs,
      heroScale: atlasManifest.heroScale,
      mobScale: atlasManifest.mobScale,
      bands: atlasManifest.bands,
    };
    this.mobLift = Number.parseInt(token('--space-1'), 10); // the bar sits one token above the drawn art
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
    this.addBands();

    // built before the join awaits, so Joining and the skeleton render while the room is still opening
    this.hud = createHud(this.game.canvas.parentElement!, {
      mapName: MAIN_WORLD.name,
      url: location.origin,
    });
    // `game.destroy()` emits DESTROY and never SHUTDOWN, so the DOM this scene owns has to be torn
    // down on the event that really fires — otherwise a re-entry leaves the old strip stacked under it.
    this.events.once('destroy', () => this.shutdown());
    this.hud.setOnReconnect(() => void this.reconnect());

    // armed unconditionally — while blocked, before the first snapshot, muted too: the player who never finds
    // the Enable sound button must not be punished for it
    const theme = MAIN_WORLD.theme;
    if (theme) {
      this.wake = wireSound(this.hud, () => this.audio, theme);
      document.addEventListener('keydown', this.wake, { once: true });
      document.addEventListener('pointerdown', this.wake, { once: true });
    }

    this.hud.setOnMute(() => {
      const eng = this.audio;
      if (!eng) return;
      eng.setMuted(!eng.muted());
      syncSound(this.hud, eng);
    });

    this.cursors = this.input.keyboard!.createCursorKeys();
    this.keys = this.input.keyboard!.addKeys('A,D,W,S,J,Z') as Record<
      string,
      Phaser.Input.Keyboard.Key
    >;
    // the dialog hands focus back here when it closes
    this.game.canvas.tabIndex = -1;
    document.addEventListener('keydown', (event) => {
      if (event.code !== 'KeyC' || this.channels !== undefined || this.room === undefined) return;
      this.openChannelList();
    });

    try {
      this.attachRoom(await this.client.joinOrCreate('map'));
    } catch (error) {
      // a full map is the one refusal the design answers with the list, not with a dead-connection scrim
      if (firstJoinFailure(error) === 'channels') this.openChannelList();
      else this.hud.setConnection('disconnected');
    }
  }

  /**
   * The four parallax bands: one GPU layer each, its members laid out by the pure rule and drawn IN PLACE
   * off the committed atlas. `SpriteGPULayer` is a WebGL-only object and carries no scroll factor of its
   * own, so the factor goes on every member; a browser that cannot answer WebGL gets none of them and the
   * tileSprites already in `create` keep the world playable.
   */
  private addBands(): void {
    if (!isWebGL(this.game.config.renderType)) return; // the field already reports canvas / 0 / 0 / 0
    let bands = 0;
    let members = 0;
    for (const band of this.heroArt.bands) {
      const laid = bandMembers(band, MAIN_WORLD, VIEWPORT_W);
      if (laid.length === 0) continue;
      const layer = this.add.spriteGPULayer(WORLD_ATLAS, laid.length);
      for (const member of laid) layer.addMember(member);
      layer.setDepth(bandDepth(band.key));
      this.bandLayers.push({ band, layer });
      bands += 1;
      members += laid.length;
    }
    this.mapReport = { renderer: 'webgl', bands, members, layers: this.bandLayers.length };
  }

  /** Where each strip really draws: the layer's own buffer against the camera the world is seen through. */
  private bandOffsets(): DevtoolBand[] {
    const { scrollX, scrollY } = this.cameras.main;
    // a member property is `number | MemberAnimation`; these bands animate nothing, so anything else is a
    // bug in this scene and reads as NaN rather than being quietly counted as 0
    const worn = (value: number | object): number =>
      typeof value === 'number' ? value : Number.NaN;
    return this.bandLayers.map(({ band, layer }) => {
      const offsets: number[] = [];
      let top = 0;
      for (let i = 0; i < layer.memberCount; i++) {
        const member = layer.getMember(i);
        if (member === null) continue;
        offsets.push(worn(member.x) - scrollX * member.scrollFactorX);
        if (i === 0) top = worn(member.y) - scrollY - (worn(member.scaleY) * band.srcH) / 2;
      }
      return { key: band.key, scrollFactor: band.scrollFactor, offsets, top };
    });
  }

  /** The name tags as the display list draws them — the same read `tags()` makes, with the y they sit at. */
  private tagSeats(): DevtoolTagSeat[] {
    const scrollY = this.cameras.main.scrollY;
    return this.children.list
      .filter((obj): obj is Phaser.GameObjects.Text => obj instanceof Phaser.GameObjects.Text)
      .map((tag) => ({ text: String(tag.text), y: tag.y - scrollY }));
  }

  /** design/world/channels.html: the list opens over the live map, which is never torn down. */
  private openChannelList(): void {
    this.game.canvas.focus(); // focus has somewhere to come back to
    this.paused = true;
    this.channels = mountChannelList(this.game.canvas.parentElement!, {
      mapName: MAIN_WORLD.name,
      current: () => (this.room?.state as { channel?: number } | undefined)?.channel,
      onJoin: (channel) => this.joinChannel(channel),
      onClose: () => this.closeChannelList(),
    });
  }

  /** The dialog's one teardown: whatever ends it, the world must not be left paused against no dialog. */
  private closeChannelList(): void {
    this.channels?.destroy();
    this.channels = undefined;
    this.paused = false;
    this.game.canvas.focus();
  }

  /** The server's own refusal, verbatim, is what the dialog prints; the current room survives it. */
  private async joinChannel(channel: number): Promise<string | undefined> {
    const previous = this.room;
    let next: Room;
    try {
      next = await this.client.joinOrCreate('map', { channel });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    this.attachRoom(next);
    // the channel just left must lose this tab from its roster, or the list lies about who is where
    await previous?.leave(true);
    return undefined;
  }

  private attachRoom(room: Room): void {
    this.closeChannelList(); // a re-join never inherits a dialog opened against the old room
    this.unwire?.();
    for (const avatar of this.sprites.values()) {
      avatar.sprite.destroy();
      avatar.tag.destroy();
      avatar.kind?.destroy();
    }
    this.sprites.clear();
    for (const sprite of this.mobSprites.values()) sprite.destroy();
    this.mobSprites.clear();
    // a re-join starts the furniture from nothing: no bar for a mob this connection no longer sees, and
    // no chip carried over from a fight it has no memory of
    this.hud.setMobBars([], 0);
    this.hud.setEngagedMob(undefined);
    this.lastMobHp.clear();
    this.engaged = undefined;
    this.lastSelf = undefined;
    this.lastKnown = undefined;
    this.kickedSeen = false;

    this.room = room;
    const prediction = createPrediction(room);
    prediction.attach();
    this.prediction = prediction;
    this.predicted = false;
    this.frozen = false;
    this.unwire = wireRoom(this.hud, room);

    room.onLeave(() => {
      if (this.room !== room) return; // a channel we have already left must not freeze the one we joined
      this.frozen = true; // the canvas keeps the last frame: the world holds still at last known positions
      this.cameras.main.stopFollow();
      // the ONE branch (design #79): a retired seat gets its own dialog, and every other leave
      // falls through this handler exactly as it always did
      if (!(this.kickedSeen || room.state?.players?.get(room.sessionId)?.kicked === true)) return;
      this.unwire?.(); // the pill path is this leave's rival: it never gets to speak
      const entry = room.state?.players?.get(room.sessionId) as { name?: string } | undefined;
      this.onKickedSeat?.({
        name: entry?.name ?? this.lastKnown?.name ?? '',
        map: MAIN_WORLD.name,
        channel:
          this.lastKnown?.channel ?? (room.state as { channel?: number } | undefined)?.channel ?? 1,
        pose: this.heroScreenBox(),
      });
    });

    if (import.meta.env.DEV) {
      // Phaser's own Text and TileSprite pipelines mint UUID-keyed display canvases: they are not art
      // the game asked for, so provenance is only reported for the textures it names.
      const uuidKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
      const readTextures = (): Record<string, DevtoolTexture> => {
        const atlasImage = this.textures.get(WORLD_ATLAS).source[0]?.image;
        const out: Record<string, DevtoolTexture> = {};
        for (const key of this.textures.getTextureKeys()) {
          if (key.startsWith('__') || uuidKey.test(key)) continue;
          const texture = this.textures.get(key);
          const frame = texture.get(texture.firstFrame);
          const image = frame?.source?.image;
          out[key] = {
            source:
              image === undefined || image === null
                ? 'missing'
                : image === atlasImage
                  ? 'atlas'
                  : image instanceof HTMLCanvasElement
                    ? 'canvas'
                    : 'missing',
            w: frame?.width ?? 0,
            h: frame?.height ?? 0,
          };
        }
        // the hero wears atlas frames in place rather than textures cut out of the atlas, so a test can
        // only tell such a frame's provenance if the atlas reports its own regions
        const atlas = this.textures.get(WORLD_ATLAS);
        for (const name of atlas.getFrameNames()) {
          if (name in out) continue;
          const region = atlas.get(name);
          out[name] = {
            source:
              region?.source?.image !== undefined &&
              region.source.image !== null &&
              region.source.image === atlasImage
                ? 'atlas'
                : 'missing',
            w: region?.width ?? 0,
            h: region?.height ?? 0,
          };
        }
        return out;
      };
      installDevtools(
        room,
        prediction,
        (id) => {
          const avatar = this.sprites.get(id);
          if (!avatar) return undefined;
          const sprite = avatar.sprite;
          return {
            rotation: sprite.rotation,
            texture: sprite.texture.key,
            frame: sprite.frame.name,
            flipX: sprite.flipX,
            bottom: sprite.getBounds().bottom,
            scaleX: sprite.scaleX,
            scaleY: sprite.scaleY,
          };
        },
        // the read goes to the display list rather than `sprites`, so a tag the sweep drops is still seen
        () =>
          this.children.list
            .filter((obj): obj is Phaser.GameObjects.Text => obj instanceof Phaser.GameObjects.Text)
            .map((tag) => String(tag.text)),
        readTextures,
        () => {
          const eng = this.audio;
          return {
            muted: eng?.muted() ?? false,
            playCount: eng?.playCount() ?? 0,
            theme: eng?.theme(),
            blocked: eng?.blocked() ?? false,
            loop: eng?.loop(),
            sfx: eng?.sfxKeys() ?? [],
          };
        },
        () => this.channels?.snapshot(),
        (id) => {
          const sprite = this.mobSprites.get(id);
          const mob = room.state?.monsters?.get(id);
          if (!sprite || !mob) return undefined;
          return {
            rotation: sprite.rotation,
            texture: sprite.texture.key,
            frame: sprite.frame.name,
            flipX: sprite.flipX,
            bottom: sprite.getBounds().bottom,
            scaleX: sprite.scaleX,
            scaleY: sprite.scaleY,
            x: sprite.x,
            boxX: (prediction.renderMonsterPos(id) ?? mob).x,
          };
        },
        () => this.mapReport,
        () => this.bandOffsets(),
        () => this.tagSeats(),
      );
    }
  }

  /** The atlas frame this set wears at `tick` — the manifest alone names the frames and their ms. */
  private frameNameOf(set: string, tick: number): string {
    const frames = this.heroArt.sets[set];
    if (frames === undefined) throw new Error(`GameScene: the manifest ships no ${set} set`);
    return frameAt(set, tick, frames, this.heroArt.frameMs);
  }

  private heroFrameName(anim: string, tick: number): string {
    return this.frameNameOf(heroSet(anim), tick);
  }

  /** Phaser calls this when the scene goes down; the two gesture arms are the scene's own listeners to drop. */
  shutdown(): void {
    this.hud?.destroy(); // a re-entry mounts a fresh strip; the old tab must not leave two behind
    const wake = this.wake;
    if (!wake) return;
    this.wake = undefined;
    document.removeEventListener('keydown', wake);
    document.removeEventListener('pointerdown', wake);
  }

  /**
   * The bed starts itself once the world is up: the engine's per-key idempotence is the "once", so a
   * reconnect or a second gesture cannot stack a second one. The window comes from the pure rule only.
   */
  private startTheme(): void {
    const eng = this.audio;
    const theme = MAIN_WORLD.theme;
    if (!eng || !theme) return;
    eng.playTheme(theme.key, loopPoints(theme.durationSec, theme.loopFadeMs));
    syncSound(this.hud, eng);
  }

  private async reconnect(): Promise<void> {
    this.hud.setConnection('joining');
    const token = this.room?.reconnectionToken;
    if (!token) {
      this.hud.setConnection('disconnected');
      return;
    }
    let next: Room;
    try {
      next = await this.client.reconnect(token);
    } catch {
      // the server keeps no session for the token, so rejoining is the path that actually runs
      try {
        next = await this.client.joinOrCreate('map');
      } catch {
        this.hud.setConnection('disconnected');
        return;
      }
    }
    this.attachRoom(next);
  }

  /** The hero's own screen box for the overlay: world units are canvas px at Scale.NONE, minus the camera's scroll. */
  private heroScreenBox(): KickedPose {
    const avatar = this.room ? this.sprites.get(this.room.sessionId) : undefined;
    if (!avatar) return { left: 0, top: 0, width: 0, height: 0 };
    const box = avatar.sprite.getBounds();
    return {
      left: box.x - this.cameras.main.scrollX,
      top: box.y - this.cameras.main.scrollY,
      width: box.width,
      height: box.height,
    };
  }

  update(): void {
    const room = this.room;
    const prediction = this.prediction;
    if (!room || !prediction) return;
    if (this.frozen) return;
    if (!this.predicted) this.predicted = prediction.attachLocal(); // self may not be in state yet

    const left = this.cursors.left.isDown || this.keys.A!.isDown;
    const right = this.cursors.right.isDown || this.keys.D!.isDown;
    // per design #5 the vertical keys are shared: ↑/W is jump AND climb-up, ↓/S is down (drop + climb-down)
    const up = this.cursors.up.isDown || this.keys.W!.isDown;
    const down = this.cursors.down.isDown || this.keys.S!.isDown;
    const jump = this.cursors.space.isDown || up;
    // J and Z are the same key to the game (design/combat/README.md: one press, one swing)
    const attack = this.keys.J!.isDown || this.keys.Z!.isDown;
    const moveX: MoveInput['moveX'] = right === left ? 0 : right ? 1 : -1;
    const held = prediction.externalInput(); // devtools-staged input, held like a pressed key
    // the server owns death, but prediction runs the local body off the local keyboard: while the wire
    // says dead the local steps must be idle too, or the corpse runs on one tab and lies flat on the other
    const dead = room.state?.players?.get(room.sessionId)?.anim === 'dead';
    // a retired seat's account no longer owns this body: the server already gates its input, and
    // reading the flag here is also what strikes the pill path out before the leave arrives
    const kicked = room.state?.players?.get(room.sessionId)?.kicked === true;
    if (kicked) this.unwire?.();
    this.kickedSeen = this.kickedSeen || kicked;
    const idle: MoveInput = { moveX: 0, jump: false, down: false, up: false, attack: false };
    const frame =
      dead || kicked || this.paused ? idle : (held ?? { moveX, jump, down, up, attack });
    // send the due steps first, then read render values — the SDK warns on the reverse order
    prediction.step(
      prediction.predict.tick(performance.now()),
      frame.moveX,
      frame.jump,
      frame.down,
      frame.up,
      frame.attack,
    );

    // the frames before the first state message have no players map: input flows, sync waits
    const players = prediction.players();
    if (!players) return;

    // the first snapshot is the world's cue: the tab that never clicks hears its theme from here
    this.startTheme();

    const live = new Set<string>();
    let self: NetPlayer | undefined; // this seat's own entry, read once per frame off the same patch the body is drawn from
    players.forEach((player: NetPlayer, key: string) => {
      live.add(key);
      const local = key === room.sessionId;
      const pos = prediction.renderPos(key) ?? player;
      // local anim/facing come off the predicted sim, so they never wait a round trip; facing is never interpolated
      const anim =
        player.anim === 'dead'
          ? 'dead'
          : local && this.predicted
            ? prediction.localAnim()
            : player.anim;
      const facing = local && this.predicted ? prediction.localFacing() : player.facing;
      // the flat pose is the idle art on its side: the same atlas frame a standing body wears first,
      // rotated — no boot-drawn rectangle and no new asset
      const deadPose = anim === 'dead';
      // an anim the game does not know throws here rather than drawing a static body: design #96
      const frame = this.heroFrameName(anim, deadPose ? 0 : performance.now());
      const look = this.tagLooks[tagIdentity(player.kind, local)];
      // the tag reads the same state entry as the body: the server's name, never a local guess or the sessionId
      const seat = tagSeat(player.name, pos.x, pos.y, look.gap);
      let avatar = this.sprites.get(key);
      if (!avatar) {
        const sprite = this.add.sprite(seat.x, pos.y + PLAYER_H, WORLD_ATLAS, frame);
        const tag = this.add
          .text(seat.x, seat.y, seat.text, {
            fontFamily: look.fontFamily,
            fontSize: look.fontSize,
            color: look.color,
          })
          .setOrigin(0.5, 1)
          .setDepth(1) // above every body: the crowd never buries a name
          .setStroke(look.strokeColor, look.strokeThickness)
          .setShadow(look.shadowOffset, look.shadowOffset, look.shadowColor, 0); // a hard ink offset, never a blur (tokens.css "shape")
        avatar = { sprite, tag };
        this.sprites.set(key, avatar);
        if (local) this.cameras.main.startFollow(sprite, true);
      }
      avatar.sprite.setTexture(WORLD_ATLAS, frame);
      avatar.sprite.setScale(this.heroArt.heroScale.w, this.heroArt.heroScale.h);
      // the mob's own seat rule, design/system/tokens.css: the art overhangs the 24x48 sim box with its
      // FEET on the box baseline, so the centre sits half a DRAWN art-size above it — displayWidth/Height
      // are the sizes Phaser scales the source-pixel frame to, and the only ones the baseline is on.
      // Rotating puts the width where the height was, so the flat body compensates with the width instead.
      avatar.sprite.setPosition(
        seat.x,
        pos.y +
          PLAYER_H -
          (deadPose ? avatar.sprite.displayWidth : avatar.sprite.displayHeight) / 2,
      );
      avatar.sprite.setRotation(deadPose ? Math.PI / 2 : 0);
      avatar.sprite.setFlipX(facing < 0);
      avatar.tag.setText(seat.text);
      const word = kindWord(player.kind);
      if (word && !avatar.kind) {
        avatar.kind = this.add
          .text(seat.x, seat.y, word, {
            fontFamily: look.fontFamily,
            fontSize: look.fontSize,
            color: look.kindColor,
          })
          .setOrigin(1, 1)
          .setDepth(1) // above every body, like the name
          .setStroke(look.strokeColor, look.strokeThickness)
          .setShadow(look.shadowOffset, look.shadowOffset, look.shadowColor, 0);
      } else if (!word && avatar.kind) {
        avatar.kind.destroy();
        avatar.kind = undefined;
      }
      if (avatar.kind && word) {
        // both nodes right-edge-anchored so the pair, not the name alone, stays centred on the seat
        avatar.tag.setOrigin(1, 1);
        const pairRight = seat.x + (avatar.tag.width + avatar.kind.width) / 2;
        avatar.tag.setPosition(pairRight - avatar.kind.width, seat.y);
        avatar.kind.setPosition(pairRight, seat.y);
      } else {
        avatar.tag.setOrigin(0.5, 1);
        avatar.tag.setPosition(seat.x, seat.y);
      }
      // the strip wears the same state entry the body is drawn from, so a number never runs ahead of it
      if (local) {
        this.hud.updateSelf(player);
        self = player;
        this.lastKnown = {
          name: player.name,
          map: MAIN_WORLD.name,
          channel: (room.state as { channel?: number } | undefined)?.channel ?? 1,
        };
      }
    });

    for (const [key, avatar] of this.sprites) {
      if (live.has(key)) continue;
      avatar.sprite.destroy();
      avatar.tag.destroy();
      avatar.kind?.destroy();
      this.sprites.delete(key);
    }

    // mobs are server-owned: never predicted, interpolated by the SDK's lerp exactly like a remote player
    const liveMobs = new Set<string>();
    const scrollX = this.cameras.main.scrollX;
    // the award is the server's, so the only signal here is this seat's own numbers moving: a tab that
    // watched the kill pays nothing and raises nothing
    const was = this.lastSelf;
    // a paid seat is its own exp going up — or its level going up, which is what wraps the bar back down
    const paid =
      self !== undefined && was !== undefined && (self.exp > was.exp || self.level > was.level);
    if (self !== undefined && was !== undefined && self.level > was.level)
      this.hud.announceLevelUp({ level: self.level, fromMaxHp: was.maxHp, toMaxHp: self.maxHp });
    if (self) this.lastSelf = { level: self.level, exp: self.exp, maxHp: self.maxHp };

    const bars: MobBar[] = [];
    prediction.monsters()?.forEach((mob: NetMonster, id: string) => {
      liveMobs.add(id);
      const pos = prediction.renderMonsterPos(id) ?? mob;
      // ponytail: one performance.now() clocks every body, so a mob is in phase with the hero; hash it into the tick per id when a mob ever needs its own cadence
      const frame = this.frameNameOf(mobSet(mob.anim), performance.now());
      let sprite = this.mobSprites.get(id);
      if (!sprite) {
        sprite = this.add.sprite(pos.x, pos.y, WORLD_ATLAS, frame);
        this.mobSprites.set(id, sprite);
      }
      sprite.setTexture(WORLD_ATLAS, frame);
      // facing flips the art and the frame is source-size, so the drawn art — and every seat read off it — is the scale times the frame
      sprite.setScale(mob.facing * this.heroArt.mobScale.w, this.heroArt.mobScale.h);
      // design/system/tokens.css: the art overhangs the 24x48 sim box each side with its FEET on the
      // box baseline, so the centre sits half an art-height above the box's bottom edge
      sprite.setPosition(pos.x + PLAYER_W / 2, pos.y + PLAYER_H - sprite.displayHeight / 2);

      // maxHp has no source for a kind the client does not author, so that mob wears no furniture at all
      const kind = MONSTER_KINDS[kindOfMonsterId(id)];
      if (!kind) return;
      // the bar, the chip and the float all sit on tagSeat's seat: the one derivation for "above a body"
      const artTop = sprite.y - sprite.displayHeight / 2;
      const seat = tagSeat(kind.name, pos.x, artTop, this.mobLift);
      bars.push({ id, hp: mob.hp, maxHp: kind.hp, worldX: seat.x, worldY: seat.y });
      // an hp DECREASE on the wire is the only server-confirmed damage signal there is: first sight of a
      // mob and the respawn's increase are both silence
      const seen = this.lastMobHp.get(id);
      this.lastMobHp.set(id, mob.hp);
      if (seen === undefined || mob.hp >= seen) return;
      this.hud.spawnFloat('damage', `-${seen - mob.hp}`, seat.x, seat.y, scrollX);
      this.audio?.playSfx(HIT);
      this.hud.setEngagedMob({ id, name: kind.name, hp: mob.hp, maxHp: kind.hp });
      this.engaged = { id, at: performance.now() };
    });
    for (const [id, sprite] of this.mobSprites) {
      if (liveMobs.has(id)) continue;
      // the EXP float marks the patch the mob died on, off the same seat the bar wore, before the sprite goes
      const dead = paid ? MONSTER_KINDS[kindOfMonsterId(id)] : undefined;
      if (dead) {
        const seat = tagSeat(
          dead.name,
          sprite.x - PLAYER_W / 2,
          sprite.y - sprite.displayHeight / 2,
          this.mobLift,
        );
        this.hud.spawnFloat('exp', `+${dead.exp} EXP`, seat.x, seat.y, scrollX);
        this.audio?.playSfx(KILL);
      }
      sprite.destroy();
      this.mobSprites.delete(id);
    }
    this.hud.setMobBars(bars, scrollX);
    // the chip is one mob's and only while its hits are fresh: killed (off the wire) or stale, it goes
    if (
      this.engaged &&
      (!liveMobs.has(this.engaged.id) || performance.now() - this.engaged.at > ENGAGED_MOB_MS)
    ) {
      this.hud.setEngagedMob(undefined);
      this.engaged = undefined;
    }
  }
}
