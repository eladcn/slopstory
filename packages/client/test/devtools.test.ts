import { describe, expect, it } from 'vitest';
import { installDevtools, type DevtoolSound } from '../src/devtools';
import { type Prediction } from '../src/prediction';
import { type Room } from '@colyseus/sdk';

// only the window assignment and the two injected readers are exercised — no DOM beyond the global
(globalThis as { window?: unknown }).window ??= {};

interface WireEntry {
  level: number;
  exp: number;
  hp: number;
  maxHp: number;
  anim: string;
  name: string;
  kind: string;
  look: string;
  kicked?: boolean;
}

interface SelfNumbers {
  level: number;
  exp: number;
  hp: number;
  maxHp: number;
  dead: boolean;
  kicked: boolean;
  name: string;
  kind: string;
  look: string;
}

interface Slop {
  self(): SelfNumbers | undefined;
  pose(
    id: string,
  ):
    | { rotation: number; texture: string; frame: string; flipX: boolean; bottom: number }
    | undefined;
  sound(): DevtoolSound;
}

function install(
  entry: WireEntry | undefined,
  pose?: (id: string) => unknown,
  sound?: () => DevtoolSound,
): Slop {
  const room = {
    sessionId: 'seat-1',
    state: {
      players: new Map<string, WireEntry>(entry ? [['seat-1', entry]] : []),
      monsters: new Map(),
    },
  } as unknown as Room;
  installDevtools(
    room,
    {} as Prediction,
    (pose ?? (() => undefined)) as never,
    () => [],
    () => ({}),
    sound ?? (() => ({ muted: false, playCount: 0, blocked: false, sfx: [] })),
    () => undefined,
  );
  return (globalThis as { window: { __slop: Slop } }).window.__slop;
}

describe('__slop.self', () => {
  it('reads the strip numbers and calls death off the wire anim', () => {
    const slop = install({
      level: 3,
      exp: 40,
      hp: 60,
      maxHp: 60,
      anim: 'idle',
      name: 'Vesperine',
      kind: 'character',
      look: 'Ember',
    });
    expect(slop.self()).toEqual({
      level: 3,
      exp: 40,
      hp: 60,
      maxHp: 60,
      dead: false,
      kicked: false,
      name: 'Vesperine',
      kind: 'character',
      look: 'Ember',
    });

    const dead = install({
      level: 1,
      exp: 0,
      hp: 0,
      maxHp: 60,
      anim: 'dead',
      name: '',
      kind: 'guest',
      look: 'Hollow',
    });
    expect(dead.self()).toEqual({
      level: 1,
      exp: 0,
      hp: 0,
      maxHp: 60,
      dead: true,
      kicked: false, // a wire that never wrote the flag reads false, never the raw undefined
      name: '',
      kind: 'guest',
      look: 'Hollow',
    });
  });

  it('is undefined before the first patch carries the seat', () => {
    const slop = install(undefined);
    expect(slop.self()).toBeUndefined();
  });
});

describe('__slop.pose', () => {
  it('reports the atlas frame the body really wears and how it lies', () => {
    // the flat pose is the idle set's first atlas frame on its side, worn off the committed atlas
    const pose = (id: string) =>
      id === 'seat-1'
        ? { rotation: Math.PI / 2, texture: 'world', frame: 'idle_0', flipX: false, bottom: 640 }
        : undefined;
    const slop = install(
      {
        level: 1,
        exp: 0,
        hp: 0,
        maxHp: 60,
        anim: 'dead',
        name: '',
        kind: 'guest',
        look: 'Hollow',
      },
      pose,
    );
    expect(slop.pose('seat-1')).toEqual({
      rotation: Math.PI / 2,
      texture: 'world',
      frame: 'idle_0',
      flipX: false,
      bottom: 640,
    });
    expect(slop.pose('nobody')).toBeUndefined();
  });
});

describe('__slop.sound', () => {
  it("reports the engine's own account: the mute, the plays, the bed and its window", () => {
    const slop = install(
      { level: 1, exp: 0, hp: 0, maxHp: 60, anim: 'idle', name: '', kind: 'guest', look: 'Hollow' },
      undefined,
      () => ({
        muted: true,
        playCount: 1,
        theme: 'fernhollow-glade',
        blocked: false,
        loop: { startSec: 107.263, fadeSec: 0.4 },
        sfx: [],
      }),
    );
    expect(slop.sound()).toEqual({
      muted: true,
      playCount: 1,
      theme: 'fernhollow-glade',
      blocked: false,
      loop: { startSec: 107.263, fadeSec: 0.4 },
      sfx: [],
    });
  });

  it('answers for a page whose engine never mounted: silent, unmuted and unblocked', () => {
    const slop = install({
      level: 1,
      exp: 0,
      hp: 0,
      maxHp: 60,
      anim: 'idle',
      name: '',
      kind: 'guest',
      look: 'Hollow',
    });
    expect(slop.sound()).toEqual({ muted: false, playCount: 0, blocked: false, sfx: [] });
  });
});
