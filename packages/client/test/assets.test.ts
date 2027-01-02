// @vitest-environment node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAIN_WORLD, SOUND_FADE_MS } from '@slopstory/shared';
import { HERO_SETS, MOB_SETS, mobSet } from '../src/heroFrames';
import { bake, bandRows, BANDS } from '../tools/generate-assets';
import { decodePng } from '../tools/png';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const clientDir = path.join(repoRoot, 'packages/client');
const committedDir = path.join(clientDir, 'public/assets');
const tsx = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');
const ASSET_FILES = ['world.png', 'world.json', 'atlas-manifest.json'] as const;

const HERO_FRAME = 'walk_1_pass';
const BAND = 'pxl-fore';

/**
 * Everything the atlas ships that no code draws yet: the two hero hurt frames (no sim state asks for
 * one), the bramble shrub at rest and in pain. The idle, walk, jump, climb and attack frames left this
 * list when #97 put the body on them, the mob's walk frames when it started wearing them, and the four
 * parallax bands when #139 hung them behind the play; the three world recipes are drawn as textures of
 * their own and are named apart. A frame that starts being drawn has to leave this list, and that is the
 * point of the list.
 */
const ATLAS_FRAMES_NOT_YET_CONSUMED = [
  'bramble_die',
  'bramble_hurt',
  'bramble_idle_0',
  'bramble_idle_1',
  'hurt_0',
  'hurt_1',
];

/** The generator-owned recipes — the only atlas keys the game asks for a texture of today. */
const ATLAS_RECIPE_KEYS = ['ground-cap', 'loam-tile', 'ladder-tile'];

interface RecipeRect {
  x: number;
  y: number;
  w: number;
  h: number;
  token: string;
}
interface RecipeSpec {
  w: number;
  h: number;
  rects: RecipeRect[];
}

/**
 * What the world must look like, transcribed from the rectangles BootScene drew before these four
 * were baked: DRAWN (CSS) pixels — a tileSprite repeats a frame, it does not stretch it — rects in
 * paint order, and every colour named by the `:root` token it must come from.
 */
function recipeSpecs(): Record<string, RecipeSpec> {
  const ink = (x: number, y: number, w: number, h: number): RecipeRect => ({
    x,
    y,
    w,
    h,
    token: '--border-ink',
  });
  const loamBehind: RecipeRect[] = [
    { x: 0, y: 0, w: 32, h: 32, token: '--world-loam' },
    { x: 0, y: 0, w: 32, h: 4, token: '--world-loam-light' },
    { x: 0, y: 20, w: 32, h: 12, token: '--world-loam-dark' },
  ];
  return {
    'ground-cap': {
      w: 32,
      h: 12,
      rects: [
        ink(0, 0, 32, 2),
        { x: 0, y: 2, w: 32, h: 4, token: '--world-grass-light' },
        { x: 0, y: 6, w: 32, h: 4, token: '--world-grass' },
        { x: 0, y: 10, w: 32, h: 2, token: '--world-grass-dark' },
      ],
    },
    'loam-tile': { w: 32, h: 32, rects: loamBehind },
    // the ladder really carries loam behind its rails, because BootScene never cleared the Graphics
    'ladder-tile': {
      w: 32,
      h: 32,
      rects: [
        ...loamBehind,
        ink(0, 0, 4, 32),
        ink(28, 0, 4, 32),
        { x: 0, y: 0, w: 32, h: 4, token: '--world-ladder-rung' },
        { x: 0, y: 12, w: 32, h: 4, token: '--world-ladder-rung' },
        { x: 0, y: 24, w: 32, h: 4, token: '--world-ladder-rung' },
      ],
    },
  };
}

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
  ms: number;
  rows: string[];
}
interface Design {
  heroCanvas: { srcW: number; srcH: number; cssW: number; cssH: number };
  mobCanvas: { srcW: number; srcH: number; cssW: number; cssH: number };
  layers: Layer[];
  frames: Record<string, Frame[]>;
}
interface AtlasLayout {
  frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
}
/** What the manifest promises the client about the art it baked. */
interface AtlasManifest {
  sets: Record<string, string[]>;
  frameMs: Record<string, number>;
  heroScale: { w: number; h: number };
  mobScale: { w: number; h: number };
  bands: BandRow[];
  bandScale: Record<string, { w: number; h: number }>;
}

/** One parallax band as the generator baked its row: the committed strip and the factor it scrolls at. */
interface BandRow {
  key: string;
  scrollFactor: number;
  srcW: number;
  srcH: number;
  cssW: number;
  cssH: number;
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

/** The manifest's frames for one set: a set the manifest does not ship is a broken contract. */
function setOf(manifest: AtlasManifest, set: string): string[] {
  const frames = manifest.sets[set];
  if (frames === undefined) throw new Error(`the manifest ships no ${set} set`);
  return frames;
}

/** The manifest's band rows: a manifest that ships no bands is as broken a contract as a missing set. */
function bandsOf(manifest: AtlasManifest): BandRow[] {
  if (manifest.bands === undefined) throw new Error('the manifest ships no bands');
  return manifest.bands;
}

/** Every file under `dir`, recursively — the sources a rule must not reach into. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourcesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
  );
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

/**
 * The theme's real length, read the way a player's browser reads it: the granule position of the last
 * Ogg page that carries samples, over the sample rate in the Vorbis identification header. No library.
 */
function oggDurationSec(bytes: Buffer): number {
  let sampleRate = 0;
  let lastGranule = 0n;
  let offset = 0;
  let pages = 0;
  while (offset + 27 <= bytes.length && bytes.readUInt32LE(offset) === 0x5367674f /* OggS */) {
    const segments = bytes.readUInt8(offset + 26);
    let body = offset + 27 + segments;
    for (let i = 0; i < segments; i++) body += bytes.readUInt8(offset + 27 + i)!;
    const granule = bytes.readBigInt64LE(offset + 6);
    if (granule > 0n && granule > lastGranule) lastGranule = granule;
    if (sampleRate === 0) {
      const id = bytes.subarray(offset, body).indexOf('\x01vorbis');
      if (id >= 0) sampleRate = bytes.readUInt32LE(offset + id + 12);
    }
    offset = body;
    pages++;
  }
  if (pages === 0 || sampleRate === 0 || offset !== bytes.length) {
    throw new Error('the committed bytes are not a complete Ogg stream');
  }
  return Number(lastGranule) / sampleRate;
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
      ...ATLAS_RECIPE_KEYS,
    ].sort();
    expect([...keys].sort()).toEqual(designed);
    expect(designed.filter((key) => !(key in layout.frames))).toEqual([]);
    expect(keys.filter((key) => !designed.includes(key))).toEqual([]);
  });

  it('draws nothing out of the atlas as its own texture but the three recipes, and ships every frame no body wears', () => {
    const layout = JSON.parse(
      readAsset(committedDir, 'world.json').toString('utf8'),
    ) as AtlasLayout;
    const manifest = JSON.parse(
      readAsset(committedDir, 'atlas-manifest.json').toString('utf8'),
    ) as AtlasManifest;
    const keys = Object.keys(layout.frames);
    // both bodies are drawn IN PLACE off the atlas, so the atlas ships what is worn and what is not:
    // only the three recipes are cut out of it as textures of their own
    const worn = [
      ...HERO_SETS.map((set) => setOf(manifest, set)),
      // the mob walks on the set its own anim names, the same mapping the scene wears it from
      setOf(manifest, mobSet('run')),
      // the four bands are drawn IN PLACE off the atlas by the parallax layers, so they are worn, not spare
      bandsOf(manifest).map((band) => band.key),
    ].flat();
    const shipped = [...worn, ...ATLAS_FRAMES_NOT_YET_CONSUMED];
    expect(keys.filter((key) => !ATLAS_RECIPE_KEYS.includes(key)).sort()).toEqual(
      [...shipped].sort(),
    );
    expect(shipped.filter((key) => !keys.includes(key))).toEqual([]);
    expect(ATLAS_RECIPE_KEYS.filter((key) => !keys.includes(key))).toEqual([]);
    // nothing worn is listed as unused, and nothing unused is a frame the game could wear
    expect(ATLAS_FRAMES_NOT_YET_CONSUMED.filter((key) => worn.includes(key))).toEqual([]);
  });

  // The mob is the second body drawn in place off the atlas, so its art is cut out by no recipe and its
  // size is the manifest's second scale — read off the design's own mob canvas, never a token.
  it('bakes the mob scale off the mob canvas frames.json declares and names the mob sets as authored', () => {
    const manifest = JSON.parse(
      readAsset(committedDir, 'atlas-manifest.json').toString('utf8'),
    ) as AtlasManifest;
    expect(manifest.mobScale).toEqual({
      w: design.mobCanvas.cssW / design.mobCanvas.srcW,
      h: design.mobCanvas.cssH / design.mobCanvas.srcH,
    });
    // every mob set the atlas ships, in frames.json's DECLARED order — the walk's four frames ARE the cadence
    for (const set of MOB_SETS) {
      expect(setOf(manifest, set), set).toEqual(design.frames[set]!.map((frame) => frame.name));
    }
  });

  it('names the sets in the order they were authored and times every designed frame of its own', () => {
    const manifest = JSON.parse(
      readAsset(committedDir, 'atlas-manifest.json').toString('utf8'),
    ) as AtlasManifest;

    // every frames.json frame, hero and mob alike, and nothing else: the four recipes declare no ms
    const designed: string[] = [];
    for (const list of Object.values(design.frames))
      for (const frame of list) designed.push(frame.name);
    expect(Object.keys(manifest.frameMs).sort()).toEqual([...designed].sort());
    expect(ATLAS_RECIPE_KEYS.filter((key) => key in manifest.frameMs)).toEqual([]);
    for (const [setKey, list] of Object.entries(design.frames)) {
      for (const frame of list) {
        expect(manifest.frameMs[frame.name], `${setKey}/${frame.name}`).toBe(frame.ms);
      }
    }

    // every set, keys sorted, each array in frames.json's DECLARED order — the atlas's own key order
    // is alphabetical, so this is the only committed place the jump's cadence exists
    expect(Object.keys(manifest.sets)).toEqual([...Object.keys(design.frames)].sort());
    for (const set of ['idle', 'walk', 'jump', 'climb', 'attack']) {
      expect(setOf(manifest, set), set).toEqual(design.frames[set]!.map((frame) => frame.name));
    }
    expect(setOf(manifest, 'jump')).toEqual(['jump_rise', 'jump_hold', 'fall', 'land']);
    const jumpSorted = [...setOf(manifest, 'jump')].sort();
    expect(setOf(manifest, 'jump')).not.toEqual(jumpSorted);

    // the hero frames bake at source size and draw at the design's CSS size: that ratio is the contract
    expect(manifest.heroScale).toEqual({
      w: design.heroCanvas.cssW / design.heroCanvas.srcW,
      h: design.heroCanvas.cssH / design.heroCanvas.srcH,
    });
  });

  // The four parallax bands are the atlas's only other in-place paint, and the manifest is where the
  // client reads them from: draw order, the factor each scrolls at, and the scale its own pixels draw at.
  it('names the four bands in draw order with the factor each scrolls at and the scale its pixels draw at', () => {
    const manifest = JSON.parse(
      readAsset(committedDir, 'atlas-manifest.json').toString('utf8'),
    ) as AtlasManifest;
    const bands = bandsOf(manifest);
    // one table in the generator decides the order and the factors; the sheet's own rows are pinned to it in mapArt.test.ts
    expect(bands.map((band) => band.key)).toEqual(BANDS.map((band) => band.key));
    expect(bands.map((band) => band.scrollFactor)).toEqual(BANDS.map((band) => band.scrollFactor));
    for (const band of bands) {
      const layer = design.layers.find((candidate) => candidate.key === band.key);
      expect(layer, `frames.json ships no ${band.key} layer`).toBeDefined();
      expect({ key: band.key, srcW: band.srcW, srcH: band.srcH }, band.key).toEqual({
        key: layer!.key,
        srcW: layer!.srcW,
        srcH: layer!.srcH,
      });
      const scale = manifest.bandScale[band.key];
      expect(scale, `${band.key} ships no scale`).toBeDefined();
      // derived off the row's own source and CSS pixels — and every strip really does draw at 2x2
      expect(scale, `${band.key} scale is not its CSS size over its source size`).toEqual({
        w: band.cssW / band.srcW,
        h: band.cssH / band.srcH,
      });
    }
    expect(
      Object.entries(manifest.bandScale).map(([key, scale]) => `${key} ${scale.w}x${scale.h}`),
    ).toEqual(['pxl-far 2x2', 'pxl-mid 2x2', 'pxl-near 2x2', 'pxl-fore 2x2']);
  });

  // Both directions of the join are the generator's own throws, proven by handing its function a mutated
  // sheet in memory: the design is never edited and a table row cannot quietly outlive its strip.
  it('refuses a design strip with no BANDS row and a BANDS row with no committed strip', () => {
    expect(bandRows(design.layers).map((row) => row.key)).toEqual(BANDS.map((band) => band.key));
    const strays: Layer[] = [...design.layers, { key: 'pxl-stray', srcW: 8, srcH: 8, rects: [] }];
    expect(() => bandRows(strays)).toThrow(/pxl-stray/);
    expect(() => bandRows(design.layers.filter((layer) => layer.key !== 'pxl-mid'))).toThrow(
      /pxl-mid/,
    );
  });

  it('leaves the simulation alone: no atlas frame name is read under packages/shared', () => {
    const layout = JSON.parse(
      readAsset(committedDir, 'world.json').toString('utf8'),
    ) as AtlasLayout;
    for (const file of sourcesUnder(path.join(repoRoot, 'packages/shared/src'))) {
      const source = readFileSync(file, 'utf8');
      for (const key of Object.keys(layout.frames)) {
        const named = new RegExp(`["'\`]${key}["'\`]`).test(source);
        expect(named, `${path.relative(repoRoot, file)} reads the art frame ${key}`).toBe(false);
      }
    }
  });

  it('paints each recipe from the token its rect names, at the size the game draws it', () => {
    const layout = JSON.parse(
      readAsset(committedDir, 'world.json').toString('utf8'),
    ) as AtlasLayout;
    const decoded = decodePng(readAsset(committedDir, 'world.png'));
    const tokens = rootTokens();
    for (const [key, spec] of Object.entries(recipeSpecs())) {
      const cell = layout.frames[key]?.frame;
      expect(cell, `${key} is not in the atlas`).toBeDefined();
      if (cell === undefined) continue;
      expect({ w: cell.w, h: cell.h }, `${key} is not baked at drawn size`).toEqual({
        w: spec.w,
        h: spec.h,
      });
      expect(
        cell.x >= 0 &&
          cell.y >= 0 &&
          cell.x + cell.w <= decoded.width &&
          cell.y + cell.h <= decoded.height,
        `${key} lies outside the atlas`,
      ).toBe(true);
      const grid: (Pixel | null)[][] = Array.from({ length: spec.h }, () =>
        Array<Pixel | null>(spec.w).fill(null),
      );
      for (const rect of spec.rects) {
        const hex = tokens.get(rect.token);
        if (hex === undefined) throw new Error(`tokens.css has no ${rect.token}`);
        for (let y = rect.y; y < rect.y + rect.h; y++) {
          for (let x = rect.x; x < rect.x + rect.w; x++) grid[y]![x] = rgb(hex);
        }
      }
      for (const [y, row] of grid.entries()) {
        for (const [x, pixel] of row.entries()) compareCell(decoded, cell, x, y, pixel);
      }
    }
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

  it('credits the generator, the frame sheet and the token sheet for every committed asset', () => {
    const credits = readFileSync(path.join(repoRoot, 'CREDITS.md'), 'utf8');
    const lines = credits.split('\n');
    for (const file of ASSET_FILES) {
      const line = lines.find((candidate) => candidate.includes(file));
      expect(line, `CREDITS.md never names ${file}`).toBeDefined();
      expect(line).toContain('packages/client/tools/generate-assets.ts');
      expect(line).toContain('design/world/frames.json');
      // criterion 7: the four recipes come from the token sheet, so the credit has to say so
      expect(line).toContain('design/system/tokens.css');
    }
  });
});

// ---------------------------------------------------------------------------
// The map's theme is map data, so it is checked the way the atlas is — off the committed bytes and
// off the map's own record of them, never off a note someone typed next to the file.
// ---------------------------------------------------------------------------
describe("the map's theme", () => {
  const theme = MAIN_WORLD.theme!;
  const committed = path.join(committedDir, 'audio', theme.file);

  it('ships the bytes the item recorded, under the name and key the map names', () => {
    expect(theme.key).toMatch(/^[a-z0-9-]+$/);
    expect(theme.file).toBe(`${theme.key}.ogg`);
    expect(existsSync(committed), `${theme.file} is not committed`).toBe(true);

    const bytes = readFileSync(committed);
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('OggS');
    expect(bytes.length).toBe(2_844_728);
    expect(createHash('sha1').update(bytes).digest('hex')).toBe(
      'bcae250d19c51db000a742daa2e1e16f12018686',
    );
  });

  it('carries a length measured off those bytes rather than typed beside them', () => {
    const measured = oggDurationSec(readFileSync(committed));
    expect(Math.abs(theme.durationSec - measured)).toBeLessThan(0.05);
    expect(theme.loopFadeMs).toBe(SOUND_FADE_MS); // the seam window is the design's, not the map's own
  });

  it('credits the person who released it, with the source they released it from', () => {
    const credits = readFileSync(path.join(repoRoot, 'CREDITS.md'), 'utf8');
    const line = credits.split('\n').find((candidate) => candidate.includes(theme.file));
    expect(line, `CREDITS.md never names ${theme.file}`).toBeDefined();
    expect(line).toContain('opengameart.org');
    expect(line).toContain('Aureolus_Omicron');
    expect(line).toContain('CC0');
  });

  it('is named by the map alone, so no scene can hard-code a path to it', () => {
    const scenes = path.join(clientDir, 'src/scenes');
    const sources = readdirSync(scenes)
      .map((file) => readFileSync(path.join(scenes, file), 'utf8'))
      .join('\n');
    expect(sources).not.toContain(theme.file);
  });
});
