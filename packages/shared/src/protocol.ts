export interface MoveInput {
  moveX: -1 | 0 | 1;
  jump: boolean;
  /** Climb a ladder; the client shares this key with jump (↑/W) per design #5. */
  up: boolean;
  /** Drop through a one-way platform (with jump) and climb down a ladder. */
  down: boolean;
  /** Attack press (J/Z). */
  attack: boolean;
}

/** Trust boundary: everything from a socket goes through here before touching the simulation. */
export function sanitizeInput(raw: unknown): MoveInput {
  if (typeof raw !== 'object' || raw === null)
    return { moveX: 0, jump: false, up: false, down: false, attack: false };
  const o = raw as {
    moveX?: unknown;
    jump?: unknown;
    up?: unknown;
    down?: unknown;
    attack?: unknown;
  };
  const clamped =
    typeof o.moveX === 'number' && Number.isFinite(o.moveX)
      ? o.moveX > 0
        ? 1
        : o.moveX < 0
          ? -1
          : 0
      : 0;
  return {
    moveX: clamped,
    jump: Boolean(o.jump),
    up: Boolean(o.up),
    down: Boolean(o.down),
    attack: Boolean(o.attack),
  };
}
