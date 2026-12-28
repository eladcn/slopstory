import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PLAYER_H, PLAYER_W, TILE, VIEWPORT_H, VIEWPORT_W } from '../src/index';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const css = readFileSync(path.join(repoRoot, 'design/system/tokens.css'), 'utf8');

/** Geometry tokens are authored in CSS px; the contract is the number behind the unit. */
function tokenPx(name: string): number {
  const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
  if (!value) throw new Error(`${name} is missing from design/system/tokens.css`);
  return Number.parseInt(value, 10);
}

describe('map contract', () => {
  it('geometry constants equal the design system tokens', () => {
    expect(VIEWPORT_W).toBe(tokenPx('stage-w'));
    expect(VIEWPORT_H).toBe(tokenPx('stage-h'));
    expect(PLAYER_W).toBe(tokenPx('avatar-w'));
    expect(PLAYER_H).toBe(tokenPx('avatar-h'));
    expect(TILE).toBe(tokenPx('tile'));
  });

  it('client sources keep every colour in tokens.css', () => {
    const src = path.join(repoRoot, 'packages/client/src');
    const offenders: string[] = [];
    for (const entry of readdirSync(src, { recursive: true }) as string[]) {
      if (!entry.endsWith('.ts')) continue;
      const source = readFileSync(path.join(src, entry), 'utf8');
      if (/#(?:[0-9a-fA-F]{3,8})\b|0x[0-9a-fA-F]{6}/.test(source)) offenders.push(entry);
    }
    expect(offenders).toEqual([]);
  });
});
