/** What a room is told when an account it seats signs in again: the generation the new token was cut at. */
export type SignInNotice = (generation: number) => void;

// accountId → the seats watching it. In-process only, because the brief ships exactly one container;
// the day there is more than one this Map is the whole body of the swap.
const watchers = new Map<number, Set<SignInNotice>>();

export function watchAccount(accountId: number, cb: SignInNotice): void {
  const watching = watchers.get(accountId);
  if (watching) watching.add(cb);
  else watchers.set(accountId, new Set([cb]));
}

/**
 * The callback is named, not the account: one account may legally sit in two channels at once and
 * dropping the whole account would silence the other room's seat.
 */
export function unwatchAccount(accountId: number, cb: SignInNotice): void {
  const watching = watchers.get(accountId);
  if (!watching) return;
  watching.delete(cb);
  if (watching.size === 0) watchers.delete(accountId);
}

/** The one place a kick starts. No watcher, no work: a sign-in with no tab open pays nothing. */
export function notifySignIn(accountId: number, generation: number): void {
  for (const cb of watchers.get(accountId) ?? []) cb(generation);
}
