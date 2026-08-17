import { Resvg } from '@resvg/resvg-js';
import type { AssetSlot } from '@slotforge/spec';
import type { GeneratedAsset, RasterAsset } from './types';

/** Pixels at or below this alpha are treated as empty. */
export const ALPHA_FLOOR = 8;

export class RasterError extends Error {
  readonly slotId: string;
  constructor(slotId: string, message: string) {
    super(`asset "${slotId}": ${message}`);
    this.name = 'RasterError';
    this.slotId = slotId;
  }
}

export interface RasterizeOptions {
  /** Longest edge of the output, in pixels. Slot dimensions are the default. */
  readonly targetWidth?: number;
}

/**
 * Rasterises one generated asset and measures it.
 *
 * `trim` here is a *measurement*, not a mutation: the packer needs the tight
 * bounds, but cropping the bitmap would change how the sprite aligns on the
 * reel. Symbols are authored to a common box on purpose.
 */
export function rasterize(
  asset: GeneratedAsset,
  slot: AssetSlot,
  options: RasterizeOptions = {},
): RasterAsset {
  const width = options.targetWidth ?? slot.width;

  let resvg: Resvg;
  try {
    resvg = new Resvg(asset.svg, { fitTo: { mode: 'width', value: width } });
  } catch (error) {
    throw new RasterError(asset.slotId, `SVG did not parse: ${String(error)}`);
  }

  const rendered = resvg.render();
  const pixels = rendered.pixels;
  const w = rendered.width;
  const h = rendered.height;
  if (w < 1 || h < 1) throw new RasterError(asset.slotId, 'rendered to an empty bitmap');

  let left = w;
  let top = h;
  let right = -1;
  let bottom = -1;
  let opaque = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const alpha = pixels[(y * w + x) * 4 + 3] ?? 0;
      if (alpha <= ALPHA_FLOOR) continue;
      opaque++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }

  if (right < 0) throw new RasterError(asset.slotId, 'rendered fully transparent');

  const hasAlpha = opaque < w * h;

  return {
    slotId: asset.slotId,
    kind: asset.kind,
    png: rendered.asPng(),
    width: w,
    height: h,
    trimmed: { left, top, right, bottom },
    occupancy: opaque / (w * h),
    hasAlpha,
  };
}

/**
 * Re-renders an asset's raw pixels at a chosen width.
 *
 * The legibility check needs pixels at the size a player actually sees a symbol
 * (120px), not at the authoring size — a mark that reads at 256px can dissolve
 * at 120.
 */
export function pixelsAt(
  svg: string,
  width: number,
): { pixels: Uint8Array; width: number; height: number } {
  const rendered = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render();
  return { pixels: rendered.pixels, width: rendered.width, height: rendered.height };
}
