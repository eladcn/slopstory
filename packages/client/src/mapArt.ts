/**
 * The map's paint, derived: where each parallax strip sits, how deep it draws, and whether this browser
 * can draw it at all. The only place map paint is derived, so every rule is assertable without an engine —
 * no Phaser, no `document`, no colour. The factors themselves live in the generator's `BANDS` table and
 * reach here through the committed manifest's band rows.
 */
import { MAIN_WORLD } from '@slopstory/shared';

/** `CONST.WEBGL` / `CONST.CANVAS` (phaser `src/const.js`): what `config.renderType` resolves to at boot. */
export const WEBGL_RENDERER = 2;
export const CANVAS_RENDERER = 1;

/** One band row of the committed manifest: the design's strip geometry and the factor it scrolls at. */
export interface Band {
  key: string;
  scrollFactor: number;
  srcW: number;
  srcH: number;
  cssW: number;
  cssH: number;
}

/** The member shape a `SpriteGPULayer` takes — the layer has no scroll factor of its own, so each member carries one. */
export interface BandMember {
  x: number;
  y: number;
  frame: string;
  scrollFactorX: number;
  scrollFactorY: number;
  scaleX: number;
  scaleY: number;
  originX: 0;
  originY: 0.5;
}

/**
 * Back → fore. The three ridges sit BEHIND the bodies (which are created at depth 0) and the grass
 * between the bodies and the name tags (which are `setDepth(1)`).
 */
export const BAND_DRAW_ORDER = [
  { key: 'pxl-far', depth: -3 },
  { key: 'pxl-mid', depth: -2 },
  { key: 'pxl-near', depth: -1 },
  { key: 'pxl-fore', depth: 0.5 },
] as const;

/** The one draw depth a band key answers for; a band the table does not know stops the build rather than draws at 0. */
export function bandDepth(key: string): number {
  const row = BAND_DRAW_ORDER.find((candidate) => candidate.key === key);
  if (row === undefined) throw new Error(`mapArt: no draw depth for the band ${key}`);
  return row.depth;
}

/** The Canvas question, asked once, with the number handed in so the rule needs no engine to answer it. */
export function isWebGL(renderType: number): boolean {
  return renderType === WEBGL_RENDERER;
}

/** The seating: the member y that lays the strip's bottom edge on the ground surface (`originY` is 0.5). */
export function bandBottomY(band: Band, groundY: number): number {
  return groundY - band.cssH / 2;
}

/**
 * The strips of one band, laid side by side from the world's left edge far enough right that the camera
 * never runs past the last one: the whole screen at the near end plus the far end's scrolled travel, then
 * rounded up, which is what leaves the overdraw a hand-typed count would not.
 */
export function bandMembers(band: Band, world: { width: number }, viewportW: number): BandMember[] {
  if (!Number.isFinite(band.scrollFactor) || band.cssW <= 0) return [];
  const travel = viewportW + (world.width - viewportW) * band.scrollFactor;
  const count = Math.ceil(travel / band.cssW);
  if (!Number.isFinite(count) || count <= 0) return [];
  const y = bandBottomY(band, MAIN_WORLD.platforms[0]!.y);
  const scaleX = band.cssW / band.srcW;
  const scaleY = band.cssH / band.srcH;
  return Array.from({ length: count }, (_unused, i) => ({
    x: i * band.cssW,
    y,
    frame: band.key,
    scrollFactorX: band.scrollFactor,
    scrollFactorY: 0,
    scaleX,
    scaleY,
    originX: 0,
    originY: 0.5,
  }));
}
