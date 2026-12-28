import { type Room } from '@colyseus/sdk';
import { sanitizeInput } from '@slopstory/shared';

interface SelfState {
  x: number;
  y: number;
  anim: string;
}

declare global {
  interface Window {
    __slop?: {
      state: () => SelfState;
      input: (moveX: number, jump: boolean) => void;
    };
  }
}

export function installDevtools(room: Room, getSelf: () => SelfState | undefined): void {
  window.__slop = {
    state: () => {
      const self = getSelf();
      return { x: self?.x ?? 0, y: self?.y ?? 0, anim: self?.anim ?? 'idle' };
    },
    input: (moveX, jump) => room.send('input', sanitizeInput({ moveX, jump })),
  };
}
