const LIMIT = 10;
const WINDOW_MS = 60_000;

// ponytail: a per-process Map is right because the brief ships exactly one container; the upgrade
// path is the same bucket in a shared store (redis INCR + expire) once there is more than one.
const hits = new Map<string, number[]>();

/** Sliding window: at most LIMIT attempts per key per WINDOW_MS. */
export function allow(key: string): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
  if (recent.length >= LIMIT) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}
