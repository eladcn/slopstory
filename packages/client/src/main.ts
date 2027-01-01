/// <reference types="vite/client" />
import '../../../design/system/tokens.css';
import Phaser from 'phaser';
import { MAIN_WORLD, MASTER_VOLUME, VIEWPORT_H, VIEWPORT_W } from '@slopstory/shared';
import { token } from './tokens';
import { BootScene } from './scenes/BootScene';
import { GameScene } from './scenes/GameScene';
import { mountGate, type EnterMode } from './gate';
import { enterAccount, mountCharacterCreation, type CharacterCreation } from './character';
import { mountKicked, type Kicked, type KickedSelf } from './kicked';
import { createAudio, setAudioEngine, storedMute, storeMute, type SoundManagerLike } from './audio';

const root = document.getElementById('app')!;

let gate = mountGate(root, enter);
let creation: CharacterCreation | undefined;
let game: Phaser.Game | undefined;
let kicked: Kicked | undefined;
// One door only: taken the moment the world starts or the Create screen goes up, so a click landing
// while the account probe is still in flight cannot take a second door over the first. `Not me — go
// back` hands it back, because that player is standing at the gate again with nothing started.
let entered = false;

// The guest door opens on the world at once; the account door asks the server whether this session
// already has a character first, and a session with none gets the Create screen instead (#70).
function enter(mode: EnterMode): void {
  if (entered) return; // the first door taken is the only door
  if (mode === 'guest') enterWorld();
  else enterAccount({ enterWorld, createCharacter, started: () => entered });
}

// The single place the game is started: every door, and only a finished character, arrives here.
function enterWorld(): void {
  entered = true;
  gate.unmount(); // the buttons leave the DOM here, so no door can be taken twice
  creation?.unmount();
  creation = undefined;
  startGame();
}

// Over the stage, not behind the gate: while it is up no world is started and no second dialog shows.
function createCharacter(): void {
  entered = true; // a mounted Create screen is a taken door too: a second probe stacks no second one
  gate.unmount();
  creation = mountCharacterCreation(root, {
    mapName: MAIN_WORLD.name,
    onCreate: () => enterWorld(),
    onBack: () => {
      creation?.unmount();
      creation = undefined;
      entered = false; // back at the gate: the doors open again, and signing in works a second time
      gate = mountGate(root, enter); // back to the gate; still no game started
    },
  });
}

/**
 * The ONE branch (design #79): a seat the wire said was kicked gets the dialog over its frozen
 * stage; every other leave was long ago answered by the hud's pill path and stays untouched.
 */
function announceKicked(self: KickedSelf): void {
  kicked = mountKicked(root, {
    ...self,
    onPlayHere: () => void claimBack(self),
  });
}

// The dialog's button is the route's only caller: claim the account back for this browser, then
// re-enter through the one door. A refusal leaves the dialog standing with a pressable button.
async function claimBack(self: KickedSelf): Promise<void> {
  let claimed = false;
  try {
    claimed = (await fetch('/auth/claim', { method: 'POST' })).ok;
  } catch {
    claimed = false; // no answer is no claim: the dialog comes back rather than a dead screen
  }
  kicked?.unmount();
  if (!claimed) {
    announceKicked(self);
    return;
  }
  game?.destroy(true); // the one game first leaves the stage, then the one door opens it again
  enterWorld();
}

/** What the three managers Phaser may hand out really answer at runtime; the union's types name them unevenly. */
interface SoundSurface {
  play(key: string, config: { loop?: boolean }): unknown;
  setMute(muted: boolean): unknown;
  volume: number;
  unlock(): void;
  context?: { state?: string };
}

/** The client's only Phaser sound call: the surface `audio.ts` asks for, laid over `game.sound`. */
function soundManager(game: Phaser.Game): SoundManagerLike {
  const sound = game.sound as unknown as SoundSurface;
  return {
    play: (key, config) => {
      sound.play(key, { loop: config.loop });
    },
    setMute: (muted) => {
      sound.setMute(muted);
    },
    get volume(): number {
      return sound.volume;
    },
    set volume(value: number) {
      sound.volume = value;
    },
    // NoAudioSoundManager carries no context at all: "no audio" has to read as not blocked, or the
    // Enable sound button could never leave the screen
    contextState: () => (sound.context?.state === 'suspended' ? 'suspended' : 'running'),
    resume: () => sound.unlock(),
  };
}

// Which door was chosen changes nothing yet — a guest and an account both join the same room.
function startGame(): void {
  game = new Phaser.Game({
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
    scene: [BootScene, new GameScene(announceKicked)],
  });

  // Phaser 4.3 has no sound section in its game config at all, so the master volume is written to the manager
  setAudioEngine(
    createAudio(soundManager(game), {
      volume: MASTER_VOLUME,
      isMuted: () => storedMute(() => localStorage),
      persist: (muted) => storeMute(() => localStorage, muted),
    }),
  );
}
