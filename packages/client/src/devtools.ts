import { type Room } from '@colyseus/sdk';
import { kindOfMonsterId, sanitizeInput } from '@slopstory/shared';
import { type LoopPoints } from './audio';
import { type ChannelSnapshot } from './channels';
import { type Prediction } from './prediction';

interface SelfState {
  id: string;
  x: number;
  y: number;
  anim: string;
  serverX: number;
}

interface DevtoolMonster {
  id: string;
  kind: string;
  x: number;
  y: number;
  hp: number;
}

interface PeerNumbers {
  level: number;
  exp: number;
  hp: number;
  maxHp: number;
}

interface SelfNumbers extends PeerNumbers {
  dead: boolean;
  /** the wire's own word for this seat having been signed out behind its back; never true for a guest */
  kicked: boolean;
  name: string;
  kind: string;
  look: string;
}

interface DevtoolPose {
  rotation: number;
  texture: string;
  /** the frame the sprite wears: an atlas frame key for a body worn in place, the texture key for a boot-drawn pose */
  frame: string;
  /** the sprite's own horizontal mirror — the ten hero frames are asymmetric, so this alone decides which way a body faces */
  flipX: boolean;
  /** world y of the sprite's lowest drawn pixel — how a test checks the lying body still sits on the ground */
  bottom: number;
  /** the sprite's own scales: a source-pixel frame has no drawn size of its own, so the scale IS the size on screen */
  scaleX: number;
  scaleY: number;
}

/** A mob body: what any pose reports, plus the seating — the art's centre over the box it is drawn on. */
export interface DevtoolMobPose extends DevtoolPose {
  /** world x of the sprite itself, which is where the art's centre sits */
  x: number;
  /** world x of the 24x48 box as the render buffer has it — the art is centred on this, never on its left */
  boxX: number;
}

/** Where one texture's bytes come from: a region of the committed atlas, or a canvas drawn at boot. */
export interface DevtoolTexture {
  source: 'atlas' | 'canvas' | 'missing';
  w: number;
  h: number;
}

/**
 * What the sound engine is doing, read from outside: a test asserts the state and the play call, never
 * audibility. `playCount` only ever counts a call the manager was actually handed.
 */
export interface DevtoolSound {
  muted: boolean;
  playCount: number;
  theme?: string;
  blocked: boolean;
  loop?: LoopPoints;
  /** the sfx the engine has really been handed, in play order: the sting call sites are observable, not audible */
  sfx: string[];
}

/** A name tag as the display list really draws it: its text and the screen y its baseline sits at. */
export interface DevtoolTagSeat {
  text: string;
  y: number;
}

/**
 * The parallax world as the scene built it. The Canvas answer is a reported state — `renderer: 'canvas'`
 * with the three counts at 0 — never an absent reading, so a test can tell "no bands here" from "nobody asked".
 */
export interface DevtoolMap {
  renderer: 'webgl' | 'canvas';
  bands: number;
  members: number;
  layers: number;
}

/** One band's strips as the camera sees them: each member's world x minus the scroll its own factor answers for. */
export interface DevtoolBand {
  key: string;
  scrollFactor: number;
  /** `member.x - camera.scrollX * scrollFactorX`, in the order the members were added */
  offsets: number[];
  /** the screen y of the strip's top edge — the line a name tag has to stay above */
  top: number;
}

declare global {
  interface Window {
    __slop?: {
      state: () => SelfState;
      self: () => SelfNumbers | undefined;
      progress: (id: string) => PeerNumbers | undefined;
      remote: (id: string) => { x: number; y: number } | undefined;
      peers: () => string[];
      account: () => { handle: string };
      monsters: () => DevtoolMonster[];
      pose: (id: string) => DevtoolPose | undefined;
      mobPose: (id: string) => DevtoolMobPose | undefined;
      tags: () => string[];
      textures: () => Record<string, DevtoolTexture>;
      sound: () => DevtoolSound;
      channels: () => ChannelSnapshot | undefined;
      channel: () => number | undefined;
      map: () => DevtoolMap | undefined;
      bandOffsets: () => DevtoolBand[];
      tagSeats: () => DevtoolTagSeat[];
      input: (moveX: number, jump: boolean, down?: boolean, up?: boolean, attack?: boolean) => void;
      stop: () => void;
    };
  }
}

export function installDevtools(
  room: Room,
  prediction: Prediction,
  readPose: (id: string) => DevtoolPose | undefined,
  tags: () => string[],
  readTextures: () => Record<string, DevtoolTexture>,
  readSound: () => DevtoolSound,
  readChannels: () => ChannelSnapshot | undefined,
  readMobPose?: (id: string) => DevtoolMobPose | undefined,
  readMap?: () => DevtoolMap | undefined,
  readBandOffsets?: () => DevtoolBand[],
  readTagSeats?: () => DevtoolTagSeat[],
): void {
  window.__slop = {
    // drawn local position + the server's raw x, so prediction and authority are comparable from the console
    state: () => {
      const drawn = prediction.renderPos(room.sessionId);
      const raw = room.state?.players?.get(room.sessionId) as { x: number } | undefined;
      return {
        id: room.sessionId,
        x: drawn?.x ?? 0,
        y: drawn?.y ?? 0,
        anim: prediction.localAnim(),
        serverX: raw?.x ?? 0,
      };
    },
    remote: (id) => prediction.renderPos(id),
    // what the local sprite really wears and how it lies — how the smoke test reads the flat pose
    pose: readPose,
    // the same reading for a server-owned body: the mob is not predicted, so only the scene knows its sprite
    mobPose: readMobPose ?? (() => undefined),
    // the server's own progression numbers for this seat; undefined until the first patch carries them
    self: () => {
      // the wire carries anim, not dead: the anim is the one death signal the schema allows
      const entry = room.state?.players?.get(room.sessionId) as
        | (PeerNumbers & {
            anim: string;
            name: string;
            kind: string;
            look: string;
            kicked?: boolean;
          })
        | undefined;
      return entry
        ? {
            level: entry.level,
            exp: entry.exp,
            hp: entry.hp,
            maxHp: entry.maxHp,
            dead: entry.anim === 'dead',
            kicked: entry.kicked === true,
            name: entry.name,
            kind: entry.kind,
            look: entry.look,
          }
        : undefined;
    },
    // any seat's numbers, so a tab that only watched can still read the one the server just levelled up
    progress: (id: string) => {
      const entry = room.state?.players?.get(id) as PeerNumbers | undefined;
      return entry
        ? { level: entry.level, exp: entry.exp, hp: entry.hp, maxHp: entry.maxHp }
        : undefined;
    },
    // ids the client has been told about, self included — the two-tab check needs a peer id to read
    peers: () => [...(room.state?.players?.keys() ?? [])],
    // who the server says owns this seat; '' for a guest and before the first patch
    account: () => ({
      handle:
        (room.state?.players?.get(room.sessionId) as { handle?: string } | undefined)?.handle ?? '',
    }),
    // the wire carries no kind field, so the authored one is read back off the id (`${kind}-${index}`)
    monsters: () => {
      const out: DevtoolMonster[] = [];
      room.state?.monsters?.forEach((mob: { x: number; y: number; hp: number }, id: string) => {
        out.push({ id, kind: kindOfMonsterId(id), x: mob.x, y: mob.y, hp: mob.hp });
      });
      return out;
    },
    // the scene's own display list answers, so a tag the sweep never destroyed is still reported here
    tags,
    // atlas region or boot-drawn rectangle — the only way a test can tell the two apart from outside
    textures: readTextures,
    // the engine's own account: whether sound is permitted, muted, and what it has really been asked to play
    sound: readSound,
    // the channel list as the player sees it, or nothing while it is shut
    channels: readChannels,
    // the channel this seat actually stands in, off the same wire entry the dialog reads
    channel: () => (room.state as { channel?: number } | undefined)?.channel,
    // what the world really built behind the play: 'canvas' with bands: 0 is the honest answer, and no
    // scene to ask is `undefined` rather than a report that claims one
    map: readMap ?? (() => undefined),
    // where each band's strips stand against the camera, read off the layer's own buffer
    bandOffsets: readBandOffsets ?? (() => []),
    // the name tags with the y they draw at, so "the grass does not bury a name" is a reading and not a promise
    tagSeats: readTagSeats ?? (() => []),
    // the optional args stage `down`, `up` and `attack` too — the only way the browser tools press a key
    input: (moveX, jump, down = false, up = false, attack = false) =>
      prediction.setExternalInput(sanitizeInput({ moveX, jump, down, up, attack })),
    // releases the held key so the scene goes back to the keyboard
    stop: () => prediction.setExternalInput(null),
  };
}
