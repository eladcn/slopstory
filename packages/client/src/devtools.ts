import { type Room } from '@colyseus/sdk';
import { sanitizeInput } from '@slopstory/shared';
import { type Prediction } from './prediction';

interface SelfState {
  x: number;
  y: number;
  anim: string;
  serverX: number;
}

declare global {
  interface Window {
    __slop?: {
      state: () => SelfState;
      remote: (id: string) => { x: number; y: number } | undefined;
      input: (moveX: number, jump: boolean) => void;
    };
  }
}

export function installDevtools(room: Room, prediction: Prediction): void {
  window.__slop = {
    // drawn local position + the server's raw x, so prediction and authority are comparable from the console
    state: () => {
      const drawn = prediction.renderPos(room.sessionId);
      const raw = room.state?.players?.get(room.sessionId) as { x: number } | undefined;
      return {
        x: drawn?.x ?? 0,
        y: drawn?.y ?? 0,
        anim: prediction.localAnim(),
        serverX: raw?.x ?? 0,
      };
    },
    remote: (id) => prediction.renderPos(id),
    input: (moveX, jump) => {
      const clean = sanitizeInput({ moveX, jump });
      prediction.step(1, clean.moveX, clean.jump);
    },
  };
}
