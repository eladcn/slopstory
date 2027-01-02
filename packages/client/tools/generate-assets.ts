/**
 * Bakes the world's art into the committed atlas files. Three design files are the only
 * sources: design/world/frames.json says which pixel is which colour code,
 * design/world/sprites.css says which token that code is, and design/system/tokens.css
 * says what that token looks like. Nothing here restates a bitmap or a colour.
 *
 * Deterministic by construction — every collection is sorted before it is walked, one
 * fixed deflate level, no clock and no randomness — so `npm run assets` on a clean tree
 * is a no-op on disk.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GROUND_CAP_H, TILE } from '@slopstory/shared';
import { encodePng } from './png';

const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(toolsDir, '../../..');
const framesJsonPath = path.join(repoRoot, 'design/world/frames.json');
const spritesCssPath = path.join(repoRoot, 'design/world/sprites.css');
const tokensCssPath = path.join(repoRoot, 'design/system/tokens.css');
const defaultOutDir =
  process.env.ASSETS_OUT_DIR ?? path.join(repoRoot, 'packages/client/public/assets');

/** The design renders one source pixel as 2 CSS pixels, so every CSS offset divides by it. */
const CSS_PX_PER_SOURCE_PX = 2;
const SHELF_WIDTH = 1024;
/** 1 px of transparent padding around every frame, so a future linear filter cannot bleed. */
const PADDING = 1;
const TRANSPARENT = '.';

interface Size {
  srcW: number;
  srcH: number;
}
interface Canvas extends Size {
  srcW: number;
  srcH: number;
  cssW: number;
  cssH: number;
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
  cssW: number;
  cssH: number;
  rects: Rect[];
}
interface Frame {
  name: string;
  ms: number;
  rows: string[];
}
interface FramesJson {
  heroCanvas: Canvas;
  mobCanvas: Canvas;
  layers: Layer[];
  frames: Record<string, Frame[]>;
}

/**
 * The four parallax strips, in draw order, and the ONLY home a scroll factor has in this repo's source
 * (design/world/README.md §4's table is the authority the pure test reads them back from). Geometry —
 * srcW/srcH and the CSS size they draw at — is never typed here: it is joined off `frames.json`'s layers.
 */
export const BANDS = [
  { key: 'pxl-far', scrollFactor: 0.15 },
  { key: 'pxl-mid', scrollFactor: 0.35 },
  { key: 'pxl-near', scrollFactor: 0.6 },
  { key: 'pxl-fore', scrollFactor: 1.3 },
] as const;

/** One band of the manifest: the design's committed strip geometry and the factor it scrolls at. */
export interface BandRow {
  key: string;
  scrollFactor: number;
  srcW: number;
  srcH: number;
  cssW: number;
  cssH: number;
}

/**
 * Join `BANDS` to `frames.json`'s layers by key, and throw BOTH ways: a strip the design paints with no
 * factor, or a factor with no committed strip, stops the bake — either one silently left out is a world
 * that scrolls flat and nobody notices on the screen.
 */
export function bandRows(layers: Layer[]): BandRow[] {
  const rows = BANDS.map((band) => {
    const layer = layers.find((candidate) => candidate.key === band.key);
    if (layer === undefined) throw new Error(`${band.key}: no such layer in frames.json`);
    return {
      key: band.key,
      scrollFactor: band.scrollFactor,
      srcW: layer.srcW,
      srcH: layer.srcH,
      cssW: layer.cssW,
      cssH: layer.cssH,
    };
  });
  const named = new Set<string>(BANDS.map((band) => band.key));
  for (const layer of layers) {
    if (!named.has(layer.key)) {
      throw new Error(`${layer.key}: no such band in generate-assets.ts BANDS table`);
    }
  }
  return rows;
}

interface Gradient {
  token: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Cell {
  key: string;
  width: number;
  height: number;
  rgba: Uint8Array;
}
interface Placed extends Cell {
  x: number;
  y: number;
}
interface RecipeRect {
  x: number;
  y: number;
  w: number;
  h: number;
  token: string;
}
interface Recipe {
  key: string;
  width: number;
  height: number;
  rects: RecipeRect[];
}

const BLOCK = /\.([A-Za-z0-9_-]+)\s*\{([^}]*)\}/g;
const GRADIENT =
  /linear-gradient\(\s*var\((--[\w-]+)\)\s*,\s*var\((--[\w-]+)\)\s*\)\s*([\d.]+)px\s+([\d.]+)px\s*\/\s*([\d.]+)px\s+([\d.]+)px\s*no-repeat/g;
const TOKEN_DECLARATION = /(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g;

/** Plain code-unit order: the same on every platform, unlike localeCompare. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedEntries<T>(record: Record<string, T>): [string, T][] {
  return (Object.entries(record) as [string, T][]).sort(([a], [b]) => byText(a, b));
}

function sourcePx(cssPx: string, what: string, where: string): number {
  const value = Number(cssPx);
  if (!Number.isInteger(value) || value % CSS_PX_PER_SOURCE_PX !== 0) {
    throw new Error(`${where}: ${what} ${cssPx}px is not a whole number of source pixels`);
  }
  return value / CSS_PX_PER_SOURCE_PX;
}

/** The `:root` block only: a `[data-skin]` override is another skin, and the atlas is the day one. */
function parseRootTokens(tokensCss: string): Map<string, string> {
  const rootBlock = /:root\s*\{([^}]*)\}/.exec(tokensCss)?.[1];
  if (rootBlock === undefined) throw new Error('tokens.css has no :root block');
  const tokens = new Map<string, string>();
  for (const match of rootBlock.matchAll(TOKEN_DECLARATION)) {
    const [, token, hex] = match;
    if (token === undefined || hex === undefined) continue;
    tokens.set(token, hex);
  }
  if (tokens.size === 0) throw new Error('tokens.css :root declares no colour token');
  return tokens;
}

function gradientsOf(body: string, where: string): Gradient[] {
  const gradients: Gradient[] = [];
  for (const match of body.matchAll(GRADIENT)) {
    const [, from, to, x, y, w, h] = match;
    if (from === undefined || to === undefined) continue;
    if (x === undefined || y === undefined || w === undefined || h === undefined) continue;
    if (from !== to) throw new Error(`${where}: gradient stops ${from} and ${to} disagree`);
    gradients.push({
      token: from,
      x: sourcePx(x, 'x', where),
      y: sourcePx(y, 'y', where),
      w: sourcePx(w, 'width', where),
      h: sourcePx(h, 'height', where),
    });
  }
  if (gradients.length === 0) throw new Error(`${where}: no colour layer to read`);
  return gradients;
}

function frameKind(setKey: string): 'hero' | 'mob' {
  return setKey.startsWith('mob:') ? 'mob' : 'hero';
}

/**
 * colour code -> token, read out of the gradient stack the design paints the same bitmaps
 * with: each layer's source pixel carries the code frames.json puts there. A code with two
 * tokens, or with none, is a broken design file and stops the bake — a fallback colour
 * would hide it.
 */
function deriveCodeMap(frames: FramesJson, spritesCss: string): Map<string, string> {
  const map = new Map<string, string>();
  const remember = (code: string, token: string, where: string): void => {
    const known = map.get(code);
    if (known !== undefined && known !== token) {
      throw new Error(`${where}: colour code ${code} maps to both ${known} and ${token}`);
    }
    map.set(code, token);
  };
  const byName = new Map<string, { kind: 'hero' | 'mob'; rows: string[] }>();
  for (const [setKey, list] of sortedEntries(frames.frames)) {
    for (const frame of list) byName.set(frame.name, { kind: frameKind(setKey), rows: frame.rows });
  }

  const blocks = sortedEntries(Object.fromEntries(cssBlocks(spritesCss)));
  for (const [className, body] of blocks) {
    if (className.startsWith('sprite-hero--') || className.startsWith('sprite-mob--')) {
      const kind = className.startsWith('sprite-mob--') ? 'mob' : 'hero';
      const name = className.replace(/^sprite-(?:hero|mob)--/, '');
      const frame = byName.get(name);
      if (frame === undefined) throw new Error(`${className}: no such frame in frames.json`);
      if (frame.kind !== kind) throw new Error(`${className}: ${name} is a ${frame.kind} frame`);
      for (const gradient of gradientsOf(body, className)) {
        for (let y = gradient.y; y < gradient.y + gradient.h; y++) {
          for (let x = gradient.x; x < gradient.x + gradient.w; x++) {
            const char = frame.rows[y]?.[x];
            if (char === undefined) {
              throw new Error(`${className}: a layer at ${x},${y} falls outside the bitmap`);
            }
            if (char === TRANSPARENT) {
              throw new Error(`${className}: a layer at ${x},${y} paints a transparent pixel`);
            }
            remember(`${kind}:${char}`, gradient.token, className);
          }
        }
      }
    } else if (className.startsWith('pxl--')) {
      const key = className.slice('pxl--'.length);
      const layer = frames.layers.find((candidate) => candidate.key === key);
      if (layer === undefined) throw new Error(`${className}: no such layer in frames.json`);
      for (const gradient of gradientsOf(body, className)) {
        const rect = layer.rects.find(
          (candidate) =>
            candidate.x === gradient.x &&
            candidate.y === gradient.y &&
            candidate.w === gradient.w &&
            candidate.h === gradient.h,
        );
        if (rect === undefined) {
          throw new Error(
            `${className}: no rect at ${gradient.x},${gradient.y} ${gradient.w}x${gradient.h} in frames.json`,
          );
        }
        remember(`${layer.key}|${rect.c}`, gradient.token, className);
      }
    }
  }

  const unmapped = new Set<string>();
  for (const [setKey, list] of sortedEntries(frames.frames)) {
    for (const frame of list) {
      for (const row of frame.rows) {
        for (const char of row) {
          if (char !== TRANSPARENT && !map.has(`${frameKind(setKey)}:${char}`)) {
            unmapped.add(`${frameKind(setKey)}:${char}`);
          }
        }
      }
    }
  }
  for (const layer of frames.layers) {
    for (const rect of layer.rects) {
      if (!map.has(`${layer.key}|${rect.c}`)) unmapped.add(`${layer.key}|${rect.c}`);
    }
  }
  if (unmapped.size > 0) {
    throw new Error(`sprites.css colours no token for: ${[...unmapped].sort().join(', ')}`);
  }
  return map;
}

function cssBlocks(spritesCss: string): Map<string, string> {
  const blocks = new Map<string, string>();
  for (const match of spritesCss.matchAll(BLOCK)) {
    const [, className, body] = match;
    if (className === undefined || body === undefined) continue;
    blocks.set(className, body);
  }
  return blocks;
}

function rgbOf(hex: string, token: string): [number, number, number] {
  const digits = hex.slice(1);
  const expanded =
    digits.length === 3 || digits.length === 4
      ? [...digits].map((digit) => digit + digit).join('')
      : digits;
  if (expanded.length !== 6 && expanded.length !== 8) {
    throw new Error(`tokens.css gives ${token} the malformed colour ${hex}`);
  }
  const channel = (index: number): number => Number.parseInt(expanded.slice(index, index + 2), 16);
  return [channel(0), channel(2), channel(4)];
}

function newCell(key: string, canvas: Size): Cell {
  return {
    key,
    width: canvas.srcW,
    height: canvas.srcH,
    rgba: new Uint8Array(canvas.srcW * canvas.srcH * 4),
  };
}

function fill(cell: Cell, x: number, y: number, rgb: [number, number, number] | null): void {
  // A rect may overhang its band — the design clips it to the band's box, so we do too.
  if (x < 0 || y < 0 || x >= cell.width || y >= cell.height) return;
  const offset = (y * cell.width + x) * 4;
  const rgba = cell.rgba;
  if (rgb === null) {
    rgba[offset] = 0;
    rgba[offset + 1] = 0;
    rgba[offset + 2] = 0;
    rgba[offset + 3] = 0;
    return;
  }
  rgba[offset] = rgb[0];
  rgba[offset + 1] = rgb[1];
  rgba[offset + 2] = rgb[2];
  rgba[offset + 3] = 255;
}

function rasterise(
  frames: FramesJson,
  codeMap: Map<string, string>,
  tokens: Map<string, string>,
): Cell[] {
  const colourOf = (code: string, token: string): [number, number, number] => {
    const hex = tokens.get(token);
    if (hex === undefined)
      throw new Error(`tokens.css :root has no ${token} (colour code ${code})`);
    return rgbOf(hex, token);
  };
  const cells: Cell[] = [];
  for (const [setKey, list] of sortedEntries(frames.frames)) {
    const kind = frameKind(setKey);
    const canvas = kind === 'mob' ? frames.mobCanvas : frames.heroCanvas;
    for (const frame of [...list].sort((a, b) => byText(a.name, b.name))) {
      const cell = newCell(frame.name, canvas);
      for (let y = 0; y < cell.height; y++) {
        for (let x = 0; x < cell.width; x++) {
          const char = frame.rows[y]?.[x];
          if (char === undefined) throw new Error(`${frame.name}: no pixel at ${x},${y}`);
          if (char === TRANSPARENT) {
            fill(cell, x, y, null);
            continue;
          }
          const code = `${kind}:${char}`;
          const token = codeMap.get(code);
          if (token === undefined)
            throw new Error(`${frame.name}: colour code ${code} has no token`);
          fill(cell, x, y, colourOf(code, token));
        }
      }
      cells.push(cell);
    }
  }
  for (const layer of [...frames.layers].sort((a, b) => byText(a.key, b.key))) {
    const cell = newCell(layer.key, { srcW: layer.srcW, srcH: layer.srcH });
    // Authored order is paint order: the far ridge lays its highlight over earlier rects.
    for (const rect of layer.rects) {
      const code = `${layer.key}|${rect.c}`;
      const token = codeMap.get(code);
      if (token === undefined) throw new Error(`${layer.key}: colour code ${code} has no token`);
      const rgb = colourOf(code, token);
      for (let y = rect.y; y < rect.y + rect.h; y++) {
        for (let x = rect.x; x < rect.x + rect.w; x++) fill(cell, x, y, rgb);
      }
    }
    cells.push(cell);
  }
  return cells.sort((a, b) => byText(a.key, b.key));
}

/**
 * The three keys GameScene asks for by texture key. BootScene drew them with `Graphics` until now, so
 * every rect is one of its `fillRect`/`strokeRect` calls transcribed verbatim at DRAWN (CSS) size: a
 * tileSprite repeats a frame smaller than its box rather than stretching it. They are generator-owned
 * recipes — not `frames.json` frames, not Layers — so `deriveCodeMap` is never asked about their
 * colours, which still all come from `:root` tokens.
 */
function worldRecipes(tokens: Map<string, string>): Cell[] {
  // BootScene's own rail width and rung pitch, transcribed, not read off the design's .ladder block.
  const rail = 4;
  const rungPitch = 12;
  const ink = (x: number, y: number, w: number, h: number): RecipeRect => ({
    x,
    y,
    w,
    h,
    token: '--border-ink',
  });

  const recipes: Recipe[] = [
    {
      key: 'ground-cap',
      width: TILE,
      height: GROUND_CAP_H,
      rects: [
        ink(0, 0, TILE, 2),
        { x: 0, y: 2, w: TILE, h: 4, token: '--world-grass-light' },
        { x: 0, y: 6, w: TILE, h: 4, token: '--world-grass' },
        { x: 0, y: 10, w: TILE, h: 2, token: '--world-grass-dark' },
      ],
    },
    {
      key: 'loam-tile',
      width: TILE,
      height: TILE,
      rects: [
        { x: 0, y: 0, w: TILE, h: TILE, token: '--world-loam' },
        { x: 0, y: 0, w: TILE, h: 4, token: '--world-loam-light' },
        { x: 0, y: 20, w: TILE, h: 12, token: '--world-loam-dark' },
      ],
    },
    {
      key: 'ladder-tile',
      width: TILE,
      height: TILE,
      rects: [
        // BootScene never cleared the Graphics between the loam fill and the ladder, so the rung tile
        // really carries loam behind its rails today; the screen has that, so the recipe must too.
        { x: 0, y: 0, w: TILE, h: TILE, token: '--world-loam' },
        { x: 0, y: 0, w: TILE, h: 4, token: '--world-loam-light' },
        { x: 0, y: 20, w: TILE, h: 12, token: '--world-loam-dark' },
        ink(0, 0, rail, TILE),
        ink(TILE - rail, 0, rail, TILE),
        { x: 0, y: 0, w: TILE, h: rail, token: '--world-ladder-rung' },
        { x: 0, y: rungPitch, w: TILE, h: rail, token: '--world-ladder-rung' },
        { x: 0, y: rungPitch * 2, w: TILE, h: rail, token: '--world-ladder-rung' },
      ],
    },
  ];

  return recipes.map((recipe) => {
    const cell = newCell(recipe.key, { srcW: recipe.width, srcH: recipe.height });
    for (const rect of recipe.rects) {
      const hex = tokens.get(rect.token);
      if (hex === undefined)
        throw new Error(`tokens.css :root has no ${rect.token} (${recipe.key})`);
      const rgb = rgbOf(hex, rect.token);
      for (let y = rect.y; y < rect.y + rect.h; y++) {
        for (let x = rect.x; x < rect.x + rect.w; x++) fill(cell, x, y, rgb);
      }
    }
    return cell;
  });
}

/**
 * ponytail: naive shelf packer — sorted keys, left to right, wrapping at 1024 px. The atlas
 * fits in a few rows today; when it stops fitting, swap in a real bin packer here.
 */
function pack(cells: Cell[]): { width: number; height: number; placed: Placed[] } {
  const placed: Placed[] = [];
  let x = PADDING;
  let y = PADDING;
  let rowHeight = 0;
  let width = PADDING;
  for (const cell of cells) {
    if (x + cell.width + PADDING > SHELF_WIDTH && placed.length > 0) {
      x = PADDING;
      y += rowHeight + PADDING;
      rowHeight = 0;
    }
    placed.push({ ...cell, x, y });
    x += cell.width + PADDING;
    width = Math.max(width, x);
    rowHeight = Math.max(rowHeight, cell.height);
  }
  return { width, height: y + rowHeight + PADDING, placed };
}

function blit(atlas: Uint8Array, width: number, cell: Placed): void {
  const stride = cell.width * 4;
  for (let y = 0; y < cell.height; y++) {
    // The atlas starts transparent, so the 1 px padding needs nothing written to it.
    atlas.set(
      cell.rgba.subarray(y * stride, (y + 1) * stride),
      ((cell.y + y) * width + cell.x) * 4,
    );
  }
}

function writeIfChanged(pathname: string, bytes: Buffer): void {
  if (existsSync(pathname) && readFileSync(pathname).equals(bytes)) return;
  writeFileSync(pathname, bytes);
}

function sha256(...bytes: Buffer[]): string {
  return createHash('sha256').update(Buffer.concat(bytes)).digest('hex');
}

export function bake(outDir: string): void {
  const framesBytes = readFileSync(framesJsonPath);
  const spritesBytes = readFileSync(spritesCssPath);
  const tokensBytes = readFileSync(tokensCssPath);
  const frames = JSON.parse(framesBytes.toString('utf8')) as FramesJson;
  const codeMap = deriveCodeMap(frames, spritesBytes.toString('utf8'));
  const tokens = parseRootTokens(tokensBytes.toString('utf8'));

  const cells = [...rasterise(frames, codeMap, tokens), ...worldRecipes(tokens)];
  if (new Set(cells.map((cell) => cell.key)).size !== cells.length) {
    throw new Error('two atlas cells share a key');
  }
  const { width, height, placed } = pack(cells.sort((a, b) => byText(a.key, b.key)));
  const atlas = new Uint8Array(width * height * 4);
  for (const cell of placed) blit(atlas, width, cell);

  const world = {
    frames: Object.fromEntries(
      [...placed]
        .sort((a, b) => byText(a.key, b.key))
        .map((cell): [string, { frame: { x: number; y: number; w: number; h: number } }] => [
          cell.key,
          { frame: { x: cell.x, y: cell.y, w: cell.width, h: cell.height } },
        ]),
    ),
  };
  // The art contract the client reads at runtime: which frames make each set (IN the order they are
  // authored — order IS cadence, and the atlas's own key order is alphabetical), how long each frame
  // is worn, and how big each body's source-pixel frames draw. Vite serves no design/ file, so this
  // is their home.
  const sets: Record<string, string[]> = {};
  const frameMs: Record<string, number> = {};
  for (const [setKey, list] of sortedEntries(frames.frames)) {
    sets[setKey] = list.map((frame) => frame.name);
    for (const frame of list) frameMs[frame.name] = frame.ms;
  }
  const bands = bandRows(frames.layers);
  const manifest = {
    framesJson: sha256(framesBytes),
    spritesCss: sha256(spritesBytes),
    tokensCss: sha256(tokensBytes),
    generator: sha256(
      readFileSync(path.join(toolsDir, 'generate-assets.ts')),
      readFileSync(path.join(toolsDir, 'png.ts')),
    ),
    sets: Object.fromEntries(sortedEntries(sets)),
    frameMs: Object.fromEntries(sortedEntries(frameMs)),
    heroScale: {
      w: frames.heroCanvas.cssW / frames.heroCanvas.srcW,
      h: frames.heroCanvas.cssH / frames.heroCanvas.srcH,
    },
    mobScale: {
      w: frames.mobCanvas.cssW / frames.mobCanvas.srcW,
      h: frames.mobCanvas.cssH / frames.mobCanvas.srcH,
    },
    // the parallax contract: the four strips in DRAW order with the factor each scrolls at, and the
    // ratio each one's source pixels draw at — derived from the sheet, never typed beside it
    bands,
    bandScale: Object.fromEntries(
      bands.map((band) => [band.key, { w: band.cssW / band.srcW, h: band.cssH / band.srcH }]),
    ),
  };

  mkdirSync(outDir, { recursive: true });
  writeIfChanged(path.join(outDir, 'world.png'), encodePng(width, height, atlas));
  writeIfChanged(
    path.join(outDir, 'world.json'),
    Buffer.from(`${JSON.stringify(world, null, 2)}\n`),
  );
  writeIfChanged(
    path.join(outDir, 'atlas-manifest.json'),
    Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
  );
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  const outDir = defaultOutDir;
  bake(outDir);
  console.log(`assets baked to ${outDir}`);
}
