/**
 * The sound policy, free of Phaser: what may play, how often, and what the stage has to say about it.
 * The one Phaser touch lives in main.ts's adapter over `game.sound`, so this file is testable under plain node.
 */

export interface SoundPlayConfig {
  loop?: boolean;
}

/** The slice of Phaser's sound manager this game uses, and nothing more. */
export interface SoundManagerLike {
  play(key: string, config: SoundPlayConfig): void;
  setMute(muted: boolean): void;
  volume: number;
  contextState(): 'suspended' | 'running';
  resume(): void;
}

/** Where the loop seam sits: the window `loopPoints` owns, reported back through devtools. */
export interface LoopPoints {
  startSec: number;
  fadeSec: number;
}

/**
 * The pure rule behind the loop window, and the only place it is computed. Clamping is the whole job:
 * a 3 s jingle handed the map's 400 ms fade must still get a window inside itself.
 */
export function loopPoints(durationSec: number, fadeMs: number): LoopPoints {
  const fadeSec = Math.min(fadeMs / 1000, durationSec);
  return { startSec: Math.max(0, durationSec - fadeSec), fadeSec };
}

export interface AudioEngine {
  playTheme(key: string, loop: LoopPoints): void;
  playSfx(key: string): void;
  setMuted(muted: boolean): void;
  muted(): boolean;
  theme(): string | undefined;
  blocked(): boolean;
  playCount(): number;
  loop(): LoopPoints | undefined;
  resume(): void;
}

/** The one engine a page has; `main.ts` installs it, the scenes read it, and a test may never have one. */
let engine: AudioEngine | undefined;

export function setAudioEngine(e: AudioEngine): void {
  engine = e;
}

export function audioEngine(): AudioEngine | undefined {
  return engine;
}

export function createAudio(
  mgr: SoundManagerLike,
  opts: { volume: number; isMuted: () => boolean; persist: (muted: boolean) => void },
): AudioEngine {
  let mutedFlag = opts.isMuted(); // read at construction, so a stored mute is in force before any call
  let themeKey: string | undefined;
  let loopWindow: LoopPoints | undefined;
  let plays = 0;

  mgr.volume = opts.volume; // one write, one master bus

  /** The browser's own silence, read live: the one read of the context that `play()` refuses on and `blocked()` reports. */
  const suspended = (): boolean => mgr.contextState() === 'suspended';

  /** A muted engine touches neither the manager nor the count: `playCount` stays audibility-free. */
  function play(key: string, loop: boolean): boolean {
    // a muted engine and a suspended context both touch neither the manager nor the count:
    // playCount stays the audibility-free signal PRD req 7 asks for
    if (mutedFlag || suspended()) return false;
    try {
      mgr.play(key, { loop });
    } catch {
      // a manager holding no such sound refuses it, and a bed whose bytes never arrived is silence, not a fault
      return false;
    }
    plays++;
    return true;
  }

  return {
    playTheme(key, loop): void {
      // idempotent per key: a reconnect through attachRoom and a second gesture must not stack a second bed
      if (themeKey === key) return;
      if (play(key, true)) {
        themeKey = key;
        loopWindow = loop;
      }
    },

    playSfx(key): void {
      play(key, false);
    },

    setMuted(muted): void {
      mutedFlag = muted;
      mgr.setMute(muted);
      opts.persist(muted);
    },

    muted(): boolean {
      return mutedFlag;
    },

    theme(): string | undefined {
      return themeKey;
    },

    blocked(): boolean {
      return suspended();
    },

    playCount(): number {
      return plays;
    },

    loop(): LoopPoints | undefined {
      return loopWindow;
    },

    resume(): void {
      mgr.resume();
    },
  };
}
