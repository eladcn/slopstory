// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAIN_WORLD, VIEWPORT_W } from '@slopstory/shared';
import {
  BAND_DRAW_ORDER,
  CANVAS_RENDERER,
  WEBGL_RENDERER,
  bandBottomY,
  bandDepth,
  bandMembers,
  isWebGL,
  type Band,
} from '../src/mapArt';
import { BANDS } from '../tools/generate-assets';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const readme = readFileSync(path.join(repoRoot, 'design/world/README.md'), 'utf8');
const spritesCss = readFileSync(path.join(repoRoot, 'design/world/sprites.css'), 'utf8');
const manifest = JSON.parse(
  readFileSync(path.join(repoRoot, 'packages/client/public/assets/atlas-manifest.json'), 'utf8'),
) as { bands: Band[] };
const design = JSON.parse(
  readFileSync(path.join(repoRoot, 'design/world/frames.json'), 'utf8'),
) as { layers: { key: string; srcW: number; srcH: number }[] };

/** The ground the bands seat on: the world's one solid slab, whose top edge IS the surface. */
const GROUND_SURFACE_Y = MAIN_WORLD.platforms[0]!.y;

/** §4's own row: `` | `pxl-far` | **0.15** | `` — the sheet is the factor's only authority. */
function sheetFactor(key: string): number {
  const row = new RegExp('\\|\\s*`' + key + '`\\s*\\|\\s*\\*\\*([\\d.]+)\\*\\*\\s*\\|').exec(
    readme,
  );
  if (row?.[1] === undefined) throw new Error(`design/world/README.md names no factor for ${key}`);
  return Number(row[1]);
}

/** The CSS size the design paints that strip at, read off its own `.pxl--<key>` block. */
function sheetCssSize(key: string): { cssW: number; cssH: number } {
  const body = new RegExp(`\\.pxl--${key}\\s*\\{([^}]*)\\}`).exec(spritesCss)?.[1];
  if (body === undefined) throw new Error(`sprites.css has no .pxl--${key} block`);
  const cssW = /width:\s*([\d.]+)px/.exec(body)?.[1];
  const cssH = /height:\s*([\d.]+)px/.exec(body)?.[1];
  if (cssW === undefined || cssH === undefined) {
    throw new Error(`.pxl--${key} declares no CSS width and height`);
  }
  return { cssW: Number(cssW), cssH: Number(cssH) };
}

function layerOf(key: string): { key: string; srcW: number; srcH: number } {
  const layer = design.layers.find((candidate) => candidate.key === key);
  if (layer === undefined) throw new Error(`frames.json has no ${key} layer`);
  return layer;
}

/** How far right the camera ever looks at this band's rate — the span its strips have to cover. */
const spanOf = (band: Band): number =>
  VIEWPORT_W + (MAIN_WORLD.width - VIEWPORT_W) * band.scrollFactor;

describe('the parallax bands', () => {
  it("reads each band's factor off design/world/README.md's own table", () => {
    expect(BANDS.map((band) => band.key)).toEqual(['pxl-far', 'pxl-mid', 'pxl-near', 'pxl-fore']);
    expect(manifest.bands.map((band) => band.key)).toEqual(BANDS.map((band) => band.key));
    for (const row of BANDS) {
      const factor = sheetFactor(row.key);
      expect(row.scrollFactor, `the generator's factor for ${row.key}`).toBe(factor);
      const shipped = manifest.bands.find((band) => band.key === row.key);
      expect(shipped, `the manifest ships no ${row.key}`).toBeDefined();
      expect(shipped?.scrollFactor, `the manifest's factor for ${row.key}`).toBe(factor);
    }
  });

  it('lays every band out with a whole strip of overdraw past the visible edge at the far end', () => {
    for (const band of manifest.bands) {
      const members = bandMembers(band, MAIN_WORLD, VIEWPORT_W);
      const span = spanOf(band);
      expect(members.length, `${band.key} does not cover the camera's whole travel`).toBe(
        Math.ceil(span / band.cssW),
      );
      members.forEach((member, i) => {
        expect(member.x, `${band.key} member ${i} is not butted against the last`).toBe(
          i * band.cssW,
        );
      });
      const last = members[members.length - 1];
      expect(last, `${band.key} laid out no member at all`).toBeDefined();
      expect(
        last!.x + band.cssW,
        `${band.key} leaves no overdraw past the far end`,
      ).toBeGreaterThanOrEqual(span);
      // dropping the last strip must leave the far end bare — the proof the count was derived, not typed
      expect(last!.x, `${band.key} carries a strip more than the travel needs`).toBeLessThan(span);
    }
  });

  it('ships four bands whose member counts come out far 3, mid 4, near 5, fore 15', () => {
    expect(manifest.bands.length).toBe(4);
    const counts = Object.fromEntries(
      manifest.bands.map((band) => [band.key, bandMembers(band, MAIN_WORLD, VIEWPORT_W).length]),
    );
    expect(counts).toEqual({ 'pxl-far': 3, 'pxl-mid': 4, 'pxl-near': 5, 'pxl-fore': 15 });
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    expect(total).toBe(27);
    expect(total).toBeLessThanOrEqual(32);
  });

  it('seats every band on the ground surface and scrolls no member vertically at all', () => {
    for (const band of manifest.bands) {
      const members = bandMembers(band, MAIN_WORLD, VIEWPORT_W);
      expect(members.length, `${band.key} laid out nothing to seat`).toBeGreaterThan(0);
      for (const member of members) {
        expect(
          member.scrollFactorX,
          `${band.key} member at x=${member.x} ignores its band's factor`,
        ).toBe(band.scrollFactor);
        expect(member.scrollFactorY, `${band.key} member at x=${member.x} scrolls vertically`).toBe(
          0,
        );
        expect(
          member.y + band.cssH / 2,
          `${band.key} member at x=${member.x} does not sit its bottom edge on the ground`,
        ).toBe(GROUND_SURFACE_Y);
      }
      expect(
        bandBottomY(band, GROUND_SURFACE_Y),
        `${band.key} seats its centre somewhere other than the ground`,
      ).toBe(GROUND_SURFACE_Y - band.cssH / 2);
    }
  });

  it("scales every member off the design sheet's own source and CSS pixels", () => {
    for (const band of manifest.bands) {
      const layer = layerOf(band.key);
      const css = sheetCssSize(band.key);
      expect(
        { cssW: band.cssW, cssH: band.cssH },
        `${band.key} is not the sheet's CSS size`,
      ).toEqual(css);
      const member = bandMembers(band, MAIN_WORLD, VIEWPORT_W)[0];
      expect(member, `${band.key} laid out no member`).toBeDefined();
      expect(member!.scaleX, `${band.key} scaleX`).toBe(css.cssW / layer.srcW);
      expect(member!.scaleY, `${band.key} scaleY`).toBe(css.cssH / layer.srcH);
      expect(member!.frame, `${band.key} draws some other frame`).toBe(band.key);
      expect({ originX: member!.originX, originY: member!.originY }, `${band.key} origin`).toEqual({
        originX: 0,
        originY: 0.5,
      });
    }
  });

  it('orders the bands back to fore, behind the bodies and under the name tags', () => {
    const keys = BAND_DRAW_ORDER.map((row) => row.key);
    expect(keys).toEqual(['pxl-far', 'pxl-mid', 'pxl-near', 'pxl-fore']);
    // the manifest hands the scene the same order, so one table decides the paint order
    expect(manifest.bands.map((band) => band.key)).toEqual(keys);
    const depths = keys.map(bandDepth);
    depths.slice(1).forEach((depth, i) => {
      expect(depth, `${keys[i + 1]} does not draw in front of ${keys[i]}`).toBeGreaterThan(
        depths[i]!,
      );
    });
    for (const key of keys.slice(0, 3)) {
      expect(bandDepth(key), `${key} must sit behind the bodies, which draw at 0`).toBeLessThan(0);
    }
    const fore = bandDepth('pxl-fore');
    expect(fore, 'the grass must sit in front of the bodies').toBeGreaterThan(0);
    expect(fore, 'the grass must stay under the name tags, which draw at 1').toBeLessThan(1);
  });

  it('asks the Canvas question once and answers it for WebGL, Canvas and neither', () => {
    // Phaser resolves config.renderType to CONST.WEBGL / CONST.CANVAS (phaser src/const.js) before a scene boots
    expect({ webgl: WEBGL_RENDERER, canvas: CANVAS_RENDERER }).toEqual({ webgl: 2, canvas: 1 });
    expect(isWebGL(WEBGL_RENDERER), 'WebGL answered Canvas').toBe(true);
    expect(isWebGL(CANVAS_RENDERER), 'Canvas answered WebGL').toBe(false);
    expect(isWebGL(0), 'an unresolved render type is not WebGL').toBe(false);
    expect(isWebGL(WEBGL_RENDERER + CANVAS_RENDERER), 'neither renderer is not WebGL').toBe(false);
  });

  it('draws no member at all for a factor that is not a number or a span that is not there', () => {
    const far = manifest.bands.find((band) => band.key === 'pxl-far')!;
    const absurd: [string, number][] = [
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
      ['negative', -1],
      ['absurdly negative', -1e9],
    ];
    for (const [what, scrollFactor] of absurd) {
      expect(
        bandMembers({ ...far, scrollFactor }, MAIN_WORLD, VIEWPORT_W),
        `a ${what} factor laid members out`,
      ).toEqual([]);
    }
    expect(bandMembers(far, { width: 0 }, 0), 'no world and no viewport laid members out').toEqual(
      [],
    );
  });
});
