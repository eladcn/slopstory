import { type Room } from '@colyseus/sdk';
import { sanitizeInput } from '@slopstory/shared';
import { type Prediction } from './prediction';

interface SelfState {
  id: string;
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
      peers: () => string[];
      input: (moveX: number, jump: boolean, down?: boolean, up?: boolean) => void;
      stop: () => void;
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
        id: room.sessionId,
        x: drawn?.x ?? 0,
        y: drawn?.y ?? 0,
        anim: prediction.localAnim(),
        serverX: raw?.x ?? 0,
      };
    },
    remote: (id) => prediction.renderPos(id),
    // ids the client has been told about, self included — the two-tab check needs a peer id to read
    peers: () => [...(room.state?.players?.keys() ?? [])],
    // the optional args stage `down`/`up` too — how #8's smoke test drives drop-through and the ladder
    input: (moveX, jump, down = false, up = false) =>
      prediction.setExternalInput(sanitizeInput({ moveX, jump, down, up })),
    // releases the held key so the scene goes back to the keyboard
    stop: () => prediction.setExternalInput(null),
  };
}
