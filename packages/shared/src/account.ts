/** The copy lives only here: the client renders these strings verbatim. */
export const HANDLE_INVALID = 'Use 3-16 letters, numbers or _';
export const PASSWORD_WEAK = 'Use at least 8 characters';

const HANDLE_SHAPE = /^[a-z0-9_]{3,16}$/;
const PASSWORD_MIN = 8;

/** Case- and space-insensitive: `Pip ` and `pip` are the same handle. */
export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase();
}

export function validateHandle(handle: string): string | null {
  return HANDLE_SHAPE.test(normalizeHandle(handle)) ? null : HANDLE_INVALID;
}

/** Length only — no composition rule. */
export function validatePassword(password: string): string | null {
  return password.length >= PASSWORD_MIN ? null : PASSWORD_WEAK;
}
