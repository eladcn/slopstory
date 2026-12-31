import type { SoundManagerLike, StorageLike } from '../src/audio';

// The fake is the whole sound surface this module is allowed to know about; Phaser never enters the suite.
export class FakeManager implements SoundManagerLike {
  plays: { key: string; loop?: boolean }[] = [];
  mutes: boolean[] = [];
  resumes = 0;
  volumeWrites = 0;
  state: 'suspended' | 'running' = 'running';
  /** Keys the manager was never given bytes for — Phaser throws for these, and so does this. */
  missing: string[] = [];

  private level = 1;

  get volume(): number {
    return this.level;
  }

  set volume(value: number) {
    this.volumeWrites++;
    this.level = value;
  }

  play(key: string, config: { loop?: boolean }): void {
    if (this.missing.includes(key)) throw new Error(`Audio key "${key}" not found in cache`);
    this.plays.push({ key, loop: config.loop });
  }

  setMute(muted: boolean): void {
    this.mutes.push(muted);
  }

  contextState(): 'suspended' | 'running' {
    return this.state;
  }

  resume(): void {
    this.resumes++;
    this.state = 'running'; // what unlock() does to a real context, so a wake can be believed
  }
}

/** A browser storage with its two calls counted, and a `throws` switch for the locked-down one. */
export class FakeStorage implements StorageLike {
  values = new Map<string, string>();
  writes = 0;
  throws = false;
  reads = 0;

  getItem(key: string): string | null {
    this.reads++;
    if (this.throws) throw new Error('SecurityError: The operation is insecure.');
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.writes++; // counted before the throw, so a lost-but-attempted persist is still observable
    if (this.throws) throw new Error('SecurityError: The operation is insecure.');
    this.values.set(key, value);
  }
}
