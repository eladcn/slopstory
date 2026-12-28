import { type Room } from '@colyseus/sdk';
import { kindOfMonsterId, sanitizeInput } from '@slopstory/shared';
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

interface SelfNumbers {
  level: number;
  exp: number;
  hp: number;
  maxHp: number;
}

declare global {
  interface Window {
    __slop?: {
      state: () => SelfState;
      self: () => SelfNumbers | undefined;
      remote: (id: string) => { x: number; y: number } | undefined;
      peers: () => string[];
      account: () => { handle: string };
      monsters: () => DevtoolMonster[];
      input: (moveX: number, jump: boolean, down?: boolean, up?: boolean, attack?: boolean) => void;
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
    // the server's own progression numbers for this seat; undefined until the first patch carries them
    self: () => {
      const entry = room.state?.players?.get(room.sessionId) as SelfNumbers | undefined;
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
    // the optional args stage `down`, `up` and `attack` too — the only way the browser tools press a key
    input: (moveX, jump, down = false, up = false, attack = false) =>
      prediction.setExternalInput(sanitizeInput({ moveX, jump, down, up, attack })),
    // releases the held key so the scene goes back to the keyboard
    stop: () => prediction.setExternalInput(null),
  };
}
