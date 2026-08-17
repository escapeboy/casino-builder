import type { AssetSlot } from '@slotforge/spec';
import { ALPHA_FLOOR, pixelsAt } from './raster';
import type { GeneratedAsset, RasterAsset } from './types';

export interface AssetIssue {
  readonly code: string;
  readonly slotId: string;
  readonly message: string;
  readonly expected: string;
  readonly actual: string;
}

/** The size a player actually sees a symbol at on a 1280x720 stage. */
export const LEGIBILITY_WIDTH = 120;

export interface ValidatorConfig {
  /** A symbol covering less than this fraction of its tile reads as empty. */
  readonly minOccupancy: number;
  /** A symbol covering more than this has no breathing room against its neighbours. */
  readonly maxOccupancy: number;
  /** Minimum RMS luminance contrast at {@link LEGIBILITY_WIDTH}. */
  readonly minContrast: number;
  /** Symbols must leave this much clear margin, as a fraction of the tile. */
  readonly minMargin: number;
}

export const DEFAULT_VALIDATOR_CONFIG: ValidatorConfig = {
  minOccupancy: 0.2,
  maxOccupancy: 0.98,
  minContrast: 0.1,
  minMargin: 0.01,
};

function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/**
 * Machine checks on a finished asset.
 *
 * These are the properties a broken generator actually violates — a symbol that
 * renders empty, one that bleeds past its tile, one with no alpha where alpha
 * was required, one that turns to mush at the size it is played at. None of
 * them is a judgement about whether the art is *good*; that is `AssetScorer`'s
 * job, and it is honestly stubbed (ADR-0010).
 */
export function validateAsset(
  asset: RasterAsset,
  slot: AssetSlot,
  source: GeneratedAsset,
  config: ValidatorConfig = DEFAULT_VALIDATOR_CONFIG,
): AssetIssue[] {
  const issues: AssetIssue[] = [];
  const fail = (code: string, message: string, expected: string, actual: string): void => {
    issues.push({ code, slotId: asset.slotId, message, expected, actual });
  };

  /* ------------------------------------------------------- dimensions */

  if (asset.width !== slot.width || asset.height !== slot.height) {
    fail(
      'ASSET_DIMENSIONS',
      'rasterised size does not match the slot the spec declares',
      `${String(slot.width)}x${String(slot.height)}`,
      `${String(asset.width)}x${String(asset.height)}`,
    );
  }

  /* ------------------------------------------------------------ alpha */

  // Symbols sit on top of a reel; without transparency they render as tiles
  // with visible square edges. Backgrounds are the opposite — a transparent
  // background would show the page through the game.
  if (asset.kind === 'symbol' && !asset.hasAlpha) {
    fail(
      'ASSET_NO_ALPHA',
      'a symbol must have transparent pixels around it',
      'some transparency',
      'fully opaque',
    );
  }
  if (asset.kind === 'background' && asset.occupancy < 0.999) {
    fail(
      'ASSET_BACKGROUND_TRANSPARENT',
      'a background must cover its whole canvas',
      'fully opaque',
      `${(asset.occupancy * 100).toFixed(1)}% covered`,
    );
  }

  /* -------------------------------------------------------- occupancy */

  if (asset.kind === 'symbol') {
    if (asset.occupancy < config.minOccupancy) {
      fail(
        'ASSET_TOO_SPARSE',
        'the symbol barely marks its tile and will read as empty',
        `>= ${(config.minOccupancy * 100).toFixed(0)}% coverage`,
        `${(asset.occupancy * 100).toFixed(1)}%`,
      );
    }
    if (asset.occupancy > config.maxOccupancy) {
      fail(
        'ASSET_TOO_DENSE',
        'the symbol fills its tile edge to edge with no separation from its neighbours',
        `<= ${(config.maxOccupancy * 100).toFixed(0)}% coverage`,
        `${(asset.occupancy * 100).toFixed(1)}%`,
      );
    }

    // Content touching the very edge means the art is clipped, or about to be.
    const margin = Math.round(Math.min(asset.width, asset.height) * config.minMargin);
    const { left, top, right, bottom } = asset.trimmed;
    if (
      left < margin ||
      top < margin ||
      right >= asset.width - margin ||
      bottom >= asset.height - margin
    ) {
      fail(
        'ASSET_CLIPPED',
        'artwork reaches the tile edge — it is clipped or has no margin',
        `>= ${String(margin)}px clear on every side`,
        `bounds l=${String(left)} t=${String(top)} r=${String(right)} b=${String(bottom)} in ${String(asset.width)}x${String(asset.height)}`,
      );
    }
  }

  /* ------------------------------------------------------- legibility */

  if (asset.kind === 'symbol') {
    const small = pixelsAt(source.svg, LEGIBILITY_WIDTH);
    let sum = 0;
    let count = 0;
    const values: number[] = [];
    for (let i = 0; i < small.pixels.length; i += 4) {
      const alpha = small.pixels[i + 3] ?? 0;
      if (alpha <= ALPHA_FLOOR) continue;
      const l = luminance(small.pixels[i] ?? 0, small.pixels[i + 1] ?? 0, small.pixels[i + 2] ?? 0);
      values.push(l);
      sum += l;
      count++;
    }

    if (count === 0) {
      fail(
        'ASSET_ILLEGIBLE',
        `the symbol disappears entirely at ${String(LEGIBILITY_WIDTH)}px`,
        'visible content',
        'nothing rendered',
      );
    } else {
      const mean = sum / count;
      const variance = values.reduce((acc, l) => acc + (l - mean) ** 2, 0) / count;
      const contrast = Math.sqrt(variance);
      if (contrast < config.minContrast) {
        fail(
          'ASSET_LOW_CONTRAST',
          `the symbol is a flat blob at ${String(LEGIBILITY_WIDTH)}px — nothing distinguishes it from its neighbours`,
          `RMS luminance contrast >= ${config.minContrast.toFixed(2)}`,
          contrast.toFixed(3),
        );
      }
    }
  }

  return issues;
}

export function formatIssues(issues: readonly AssetIssue[]): string {
  return issues
    .map(
      (i) =>
        `  ${i.code}  ${i.slotId}: ${i.message}\n      expected: ${i.expected}\n      actual:   ${i.actual}`,
    )
    .join('\n');
}

/**
 * Pass-through aesthetic scoring.
 *
 * Deliberately not a heuristic dressed up as taste: a number invented by a
 * formula would look like judgement in a compliance package while meaning
 * nothing. This reports a fixed score and declares `isRealJudgement: false`, and
 * the manifest carries that flag so a reader knows the art was never actually
 * assessed. See ADR-0010.
 */
export class ThresholdScorer {
  readonly id = 'threshold-passthrough';
  readonly isRealJudgement = false;

  score(assets: readonly RasterAsset[]) {
    return Promise.resolve(
      assets.map((asset) => ({
        slotId: asset.slotId,
        score: 1,
        notes: 'no aesthetic judgement was made; VLM scoring is post-v1 (ADR-0010)',
      })),
    );
  }
}
