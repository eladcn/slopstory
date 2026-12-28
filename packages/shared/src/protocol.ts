export interface MoveInput {
  moveX: -1 | 0 | 1;
  jump: boolean;
}

/** Trust boundary: everything from a socket goes through here before touching the simulation. */
export function sanitizeInput(raw: unknown): MoveInput {
  if (typeof raw !== 'object' || raw === null) return { moveX: 0, jump: false };
  const moveX = (raw as { moveX?: unknown }).moveX;
  const jump = (raw as { jump?: unknown }).jump;
  const clamped =
    typeof moveX === 'number' && Number.isFinite(moveX) ? (moveX > 0 ? 1 : moveX < 0 ? -1 : 0) : 0;
  return { moveX: clamped, jump: Boolean(jump) };
}
