import { describe, expect, it } from 'vitest';
import { KIND_CHARACTER, KIND_GUEST } from '@slopstory/shared';
import { installDevtools } from '../src/devtools';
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
}

interface SelfNumbers {
  name: string;
  kind: string;
  look: string;
  level: number;
  exp: number;
  hp: number;
  maxHp: number;
  dead: boolean;
}

interface Slop {
  self(): SelfNumbers | undefined;
  pose(id: string): { rotation: number; texture: string } | undefined;
}

function install(entry: WireEntry | undefined, pose?: (id: string) => unknown): Slop {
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
      name: 'Zephyr',
      kind: KIND_CHARACTER,
      look: 'Vesper',
    });
    expect(slop.self()).toEqual({
      name: 'Zephyr',
      kind: KIND_CHARACTER,
      look: 'Vesper',
      level: 3,
      exp: 40,
      hp: 60,
      maxHp: 60,
      dead: false,
    });

    const dead = install({
      level: 1,
      exp: 0,
      hp: 0,
      maxHp: 60,
      anim: 'dead',
      name: 'Nim',
      kind: KIND_GUEST,
      look: 'Hollow',
    });
    expect(dead.self()).toEqual({
      name: 'Nim',
      kind: KIND_GUEST,
      look: 'Hollow',
      level: 1,
      exp: 0,
      hp: 0,
      maxHp: 60,
      dead: true,
    });
  });

  it('is undefined before the first patch carries the seat', () => {
    const slop = install(undefined);
    expect(slop.self()).toBeUndefined();
  });
});

describe('__slop.pose', () => {
  it('reports what the sprite really wears and how it lies', () => {
    const pose = (id: string) =>
      id === 'seat-1' ? { rotation: Math.PI / 2, texture: 'avatar-idle-local' } : undefined;
    const slop = install(
      {
        level: 1,
        exp: 0,
        hp: 0,
        maxHp: 60,
        anim: 'dead',
        name: 'Nim',
        kind: KIND_GUEST,
        look: 'Hollow',
      },
      pose,
    );
    expect(slop.pose('seat-1')).toEqual({ rotation: Math.PI / 2, texture: 'avatar-idle-local' });
    expect(slop.pose('nobody')).toBeUndefined();
  });
});
