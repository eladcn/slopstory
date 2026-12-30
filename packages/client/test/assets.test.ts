// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bake } from '../tools/generate-assets';
import { decodePng } from '../tools/png';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const clientDir = path.join(repoRoot, 'packages/client');
const committedDir = path.join(clientDir, 'public/assets');
const tsx = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');
const ASSET_FILES = ['world.png', 'world.json', 'atlas-manifest.json'] as const;

const HERO_FRAME = 'walk_1_pass';
const BAND = 'pxl-fore';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  c: string;
}
interface Layer {
  key: string;
  srcW: number;
  srcH: number;
  rects: Rect[];
}
interface Frame {
  name: string;
  rows: string[];
}
interface Design {
  heroCanvas: { srcW: number; srcH: number };
  mobCanvas: { srcW: number; srcH: number };
  layers: Layer[];
  frames: Record<string, Frame[]>;
}
interface AtlasLayout {
  frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
}

const design = JSON.parse(
  readFileSync(path.join(repoRoot, 'design/world/frames.json'), 'utf8'),
) as Design;
const spritesCss = readFileSync(path.join(repoRoot, 'design/world/sprites.css'), 'utf8');
const tokensCss = readFileSync(path.join(repoRoot, 'design/system/tokens.css'), 'utf8');

const frameByName = new Map<string, { kind: 'hero' | 'mob'; frame: Frame }>();
for (const [setKey, list] of Object.entries(design.frames)) {
  for (const frame of list) {
    frameByName.set(frame.name, { kind: setKey.startsWith('mob:') ? 'mob' : 'hero', frame });
  }
}

function readAsset(dir: string, file: string): Buffer {
  return readFileSync(path.join(dir, file));
}

function bakeInProcess(outDir: string): void {
  bake(outDir);
}

function bakeInFreshProcess(outDir: string): void {
  const run = spawnSync(process.execPath, [tsx, 'tools/generate-assets.ts'], {
    cwd: clientDir,
    env: { ...process.env, ASSETS_OUT_DIR: outDir, PATH: process.env.PATH ?? '' },
    encoding: 'utf8',
  });
  if (run.status !== 0) throw new Error(`generate-assets.ts exited ${run.status}: ${run.stderr}`);
}

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'world-atlas-'));
}

/** The colour tokens, read straight out of the design system's `:root`. */
function rootTokens(): Map<string, string> {
  const rootBlock = /:root\s*\{([^}]*)\}/.exec(tokensCss)?.[1];
  if (rootBlock === undefined) throw new Error('tokens.css has no :root block');
  const tokens = new Map<string, string>();
  for (const match of rootBlock.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g)) {
    const [, token, hex] = match;
    if (token !== undefined && hex !== undefined) tokens.set(token, hex);
  }
  return tokens;
}

function rgb(hex: string): [number, number, number] {
  const digits = hex.slice(1);
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

interface Gradient {
  token: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The design's own gradient layers for one selector, in source pixels. */
function gradientLayers(className: string): Gradient[] {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const body = new RegExp(`\\.${escaped}\\s*\\{([^}]*)\\}`).exec(spritesCss)?.[1];
  if (body === undefined) throw new Error(`sprites.css has no .${className} block`);
  const layers: Gradient[] = [];
  for (const match of body.matchAll(
    /linear-gradient\(\s*var\((--[\w-]+)\)\s*,\s*var\((--[\w-]+)\)\s*\)\s*([\d.]+)px\s+([\d.]+)px\s*\/\s*([\d.]+)px\s+([\d.]+)px\s*no-repeat/g,
  )) {
    const [, from, to, x, y, w, h] = match;
    if (from === undefined || to === undefined || x === undefined || y === undefined) continue;
    if (w === undefined || h === undefined) continue;
    if (from !== to) throw new Error(`.${className}: mixed gradient stops`);
    layers.push({
      token: from,
      x: Number(x) / 2,
      y: Number(y) / 2,
      w: Number(w) / 2,
      h: Number(h) / 2,
    });
  }
  return layers;
}

/** code -> token for one hero frame, derived the same way the generator derives it. */
function heroFrameTokens(name: string, rows: string[]): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const layer of gradientLayers(`sprite-hero--${name}`)) {
    for (let y = layer.y; y < layer.y + layer.h; y++) {
      for (let x = layer.x; x < layer.x + layer.w; x++) {
        const char = rows[y]?.[x];
        if (char === undefined || char === '.')
          throw new Error(`${name}: stray layer at ${x},${y}`);
        tokens.set(char, layer.token);
      }
    }
  }
  return tokens;
}

function bandTokens(band: Layer): Map<string, string> {
  const tokens = new Map<string, string>();
  const byGeometry = new Map<string, string>();
  for (const gradient of gradientLayers(`pxl--${band.key}`)) {
    byGeometry.set(`${gradient.x},${gradient.y},${gradient.w},${gradient.h}`, gradient.token);
  }
  for (const rect of band.rects) {
    const token = byGeometry.get(`${rect.x},${rect.y},${rect.w},${rect.h}`);
    if (token === undefined) {
      throw new Error(`${band.key}: no layer for the rect at ${rect.x},${rect.y}`);
    }
    tokens.set(rect.c, token);
  }
  return tokens;
}

type Pixel = readonly [number, number, number];

function expectedHeroPixels(name: string): (Pixel | null)[][] {
  const entry = frameByName.get(name);
  if (entry === undefined) throw new Error(`frames.json has no ${name}`);
  const canvas = entry.kind === 'mob' ? design.mobCanvas : design.heroCanvas;
  const rows = entry.frame.rows;
  if (rows.length !== canvas.srcH || rows.some((row) => row.length !== canvas.srcW)) {
    throw new Error(`${name}: its rows do not fill the ${canvas.srcW}x${canvas.srcH} canvas`);
  }
  const tokens = rootTokens();
  const codeTokens = heroFrameTokens(name, rows);
  return rows.map((row, y) =>
    [...row].map((char, x) => {
      if (char === '.') return null;
      const token = codeTokens.get(char);
      if (token === undefined) throw new Error(`${name}: no token for ${char} at ${x},${y}`);
      const hex = tokens.get(token);
      if (hex === undefined) throw new Error(`tokens.css has no ${token}`);
      return rgb(hex);
    }),
  );
}

/** The band as frames.json draws it: rects in authored order, clipped to the band's box. */
function expectedBandPixels(layer: Layer): (Pixel | null)[][] {
  const tokens = rootTokens();
  const codeTokens = bandTokens(layer);
  const grid: (Pixel | null)[][] = Array.from({ length: layer.srcH }, () =>
    Array<Pixel | null>(layer.srcW).fill(null),
  );
  for (const rect of layer.rects) {
    const token = codeTokens.get(rect.c);
    if (token === undefined) throw new Error(`${layer.key}: no token for ${rect.c}`);
    const hex = tokens.get(token);
    if (hex === undefined) throw new Error(`tokens.css has no ${token}`);
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        if (x < 0 || y < 0 || x >= layer.srcW || y >= layer.srcH) continue;
        grid[y]![x] = rgb(hex);
      }
    }
  }
  return grid;
}

function compareCell(
  decoded: { rgba: Uint8Array; width: number },
  cell: { x: number; y: number },
  x: number,
  y: number,
  expected: Pixel | null,
): void {
  const offset = ((cell.y + y) * decoded.width + cell.x + x) * 4;
  const rgba = [
    decoded.rgba[offset] ?? 0,
    decoded.rgba[offset + 1] ?? 0,
    decoded.rgba[offset + 2] ?? 0,
    decoded.rgba[offset + 3] ?? 0,
  ];
  if (expected === null) {
    expect([x, y, rgba]).toEqual([x, y, [0, 0, 0, 0]]);
    return;
  }
  const [r, g, b] = expected;
  expect([x, y, rgba]).toEqual([x, y, [r, g, b, 255]]);
}

describe('the world atlas', () => {
  it('bakes the same bytes twice in one process and in a fresh one', () => {
    const first = tempDir();
    const second = tempDir();
    const third = tempDir();
    bakeInProcess(first);
    bakeInProcess(second);
    bakeInFreshProcess(third);
    for (const file of ASSET_FILES) {
      const bytes = readAsset(first, file);
      expect(
        readAsset(second, file).equals(bytes),
        `${file} differs between two in-process bakes`,
      ).toBe(true);
      expect(readAsset(third, file).equals(bytes), `${file} differs from a fresh process`).toBe(
        true,
      );
    }
  });

  it('commits exactly what a fresh bake produces, with a clean working tree', () => {
    const fresh = tempDir();
    bakeInProcess(fresh);
    for (const file of ASSET_FILES) {
      expect(
        readAsset(committedDir, file).equals(readAsset(fresh, file)),
        `${file} in the repo is not what the generator writes`,
      ).toBe(true);
    }
    const status = spawnSync('git', ['status', '--porcelain', 'packages/client/public/assets'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(status.stdout.trim()).toBe('');
  });

  it('lays out exactly the frames and bands frames.json describes, both ways', () => {
    const layout = JSON.parse(
      readAsset(committedDir, 'world.json').toString('utf8'),
    ) as AtlasLayout;
    const keys = Object.keys(layout.frames);
    const designed = [
      ...[...frameByName.keys()],
      ...design.layers.map((layer) => layer.key),
    ].sort();
    expect([...keys].sort()).toEqual(designed);
    expect(designed.filter((key) => !(key in layout.frames))).toEqual([]);
    expect(keys.filter((key) => !designed.includes(key))).toEqual([]);
  });

  it('paints the hero frame and the band exactly as the design files say', () => {
    const layout = JSON.parse(
      readAsset(committedDir, 'world.json').toString('utf8'),
    ) as AtlasLayout;
    const png = readAsset(committedDir, 'world.png');
    const decoded = decodePng(png);

    const hero = frameByName.get(HERO_FRAME);
    if (hero === undefined) throw new Error(`frames.json has no ${HERO_FRAME}`);
    const heroCell = layout.frames[HERO_FRAME]?.frame;
    const heroCanvas = hero.kind === 'mob' ? design.mobCanvas : design.heroCanvas;
    expect(heroCell).toEqual({
      x: expect.any(Number),
      y: expect.any(Number),
      w: heroCanvas.srcW,
      h: heroCanvas.srcH,
    });
    if (heroCell === undefined) throw new Error(`${HERO_FRAME} is not in the atlas`);
    for (const [y, row] of expectedHeroPixels(HERO_FRAME).entries()) {
      for (const [x, pixel] of row.entries()) compareCell(decoded, heroCell, x, y, pixel);
    }

    const layer = design.layers.find((candidate) => candidate.key === BAND);
    if (layer === undefined) throw new Error(`frames.json has no ${BAND}`);
    const bandCell = layout.frames[BAND]?.frame;
    if (bandCell === undefined) throw new Error(`${BAND} is not in the atlas`);
    expect(bandCell).toEqual({
      x: expect.any(Number),
      y: expect.any(Number),
      w: layer.srcW,
      h: layer.srcH,
    });
    for (const [y, row] of expectedBandPixels(layer).entries()) {
      for (const [x, pixel] of row.entries()) compareCell(decoded, bandCell, x, y, pixel);
    }
  });

  it('credits the generator and the frame sheet for every committed asset', () => {
    const credits = readFileSync(path.join(repoRoot, 'CREDITS.md'), 'utf8');
    const lines = credits.split('\n');
    for (const file of ASSET_FILES) {
      const line = lines.find((candidate) => candidate.includes(file));
      expect(line, `CREDITS.md never names ${file}`).toBeDefined();
      expect(line).toContain('packages/client/tools/generate-assets.ts');
      expect(line).toContain('design/world/frames.json');
    }
  });
});
