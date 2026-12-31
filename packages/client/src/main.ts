/// <reference types="vite/client" />
import '../../../design/system/tokens.css';
import Phaser from 'phaser';
import { MASTER_VOLUME, VIEWPORT_H, VIEWPORT_W } from '@slopstory/shared';
import { token } from './tokens';
import { BootScene } from './scenes/BootScene';
import { GameScene } from './scenes/GameScene';
import { mountGate } from './gate';
import { createAudio, setAudioEngine, type SoundManagerLike } from './audio';

const root = document.getElementById('app')!;
const gate = mountGate(root, () => {
  gate.unmount(); // the buttons leave the DOM here, so no door can be taken twice
  startGame();
});

// The sibling of the HUD's own hint key: a mute outlives the tab, and a throwing storage never outlives the page.
const SOUND_MUTE_KEY = 'slopstory.sound.muted';

function storedMute(): boolean {
  try {
    return localStorage.getItem(SOUND_MUTE_KEY) === 'true';
  } catch {
    return false; // a locked-down browser still boots, and boots unmuted
  }
}

function storeMute(muted: boolean): void {
  try {
    localStorage.setItem(SOUND_MUTE_KEY, String(muted));
  } catch {
    // the choice is lost with the storage, never with the game
  }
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
  const game = new Phaser.Game({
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

  // Phaser 4.3 has no sound section in its game config at all, so the master volume is written to the manager
  setAudioEngine(
    createAudio(soundManager(game), {
      volume: MASTER_VOLUME,
      isMuted: storedMute,
      persist: storeMute,
    }),
  );
}
