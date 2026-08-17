import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canonicalJson, type AssetSlot, type GameSpec } from '@slotforge/spec';
import { packIntoSmallestSheet, type PackResult } from './packer';
import { rasterize } from './raster';
import { StubGenerator } from './stub-generator';
import {
  DEFAULT_VALIDATOR_CONFIG,
  ThresholdScorer,
  formatIssues,
  validateAsset,
  type AssetIssue,
  type ValidatorConfig,
} from './validators';
import {
  AssetPackManifestSchema,
  type AssetGenerator,
  type AssetPackManifest,
  type AssetScorer,
  type PackSlot,
  type RasterAsset,
} from './types';

export class AssetPipelineError extends Error {
  readonly issues: readonly AssetIssue[];
  constructor(issues: readonly AssetIssue[]) {
    super(`asset pipeline rejected ${String(issues.length)} asset(s):\n${formatIssues(issues)}`);
    this.name = 'AssetPipelineError';
    this.issues = issues;
  }
}

export interface BuildPackOptions {
  readonly spec: GameSpec;
  readonly outDir: string;
  readonly generator?: AssetGenerator;
  readonly scorer?: AssetScorer;
  readonly validatorConfig?: ValidatorConfig;
  /** Also emit a spritesheet alongside the individual files. Default true. */
  readonly packSheet?: boolean;
}

export interface BuildPackResult {
  readonly manifest: AssetPackManifest;
  readonly outDir: string;
  readonly issues: readonly AssetIssue[];
  readonly pack: PackResult | null;
}

/**
 * Generate → rasterise → validate → pack → manifest.
 *
 * Validation failures are collected across *every* asset before throwing: a
 * theme that breaks five symbols should report five, not the first one, because
 * the S8 self-healing loop repairs from the report.
 */
export async function buildAssetPack(options: BuildPackOptions): Promise<BuildPackResult> {
  const { spec } = options;
  const generator = options.generator ?? new StubGenerator();
  const scorer: AssetScorer = options.scorer ?? new ThresholdScorer();
  const config = options.validatorConfig ?? DEFAULT_VALIDATOR_CONFIG;
  const outDir = resolve(options.outDir);

  const slots = new Map<string, AssetSlot>(spec.art.assetSlots.map((s) => [s.id, s]));
  const generated = await generator.generate({ spec, theme: spec.art });

  const declared = new Set(slots.keys());
  const produced = new Set(generated.map((a) => a.slotId));
  const missing = [...declared].filter((id) => !produced.has(id));
  if (missing.length > 0) {
    throw new AssetPipelineError(
      missing.map((id) => ({
        code: 'ASSET_MISSING',
        slotId: id,
        message: 'the spec declares this slot but the generator produced nothing for it',
        expected: 'one asset per declared slot',
        actual: 'absent',
      })),
    );
  }

  /* ------------------------------------------- rasterise and validate */

  const rasters: RasterAsset[] = [];
  const issues: AssetIssue[] = [];

  for (const asset of generated) {
    const slot = slots.get(asset.slotId);
    if (!slot) {
      issues.push({
        code: 'ASSET_UNDECLARED',
        slotId: asset.slotId,
        message: 'the generator produced an asset for a slot the spec does not declare',
        expected: 'a declared slot id',
        actual: asset.slotId,
      });
      continue;
    }
    // A raster failure is collected like any other issue: the point of the loop
    // is to report every broken asset, and throwing here would hide the rest.
    let raster;
    try {
      raster = rasterize(asset, slot);
    } catch (error) {
      issues.push({
        code: 'ASSET_ILLEGIBLE',
        slotId: asset.slotId,
        message: error instanceof Error ? error.message : String(error),
        expected: 'an asset that rasterises to visible pixels',
        actual: 'nothing rendered',
      });
      continue;
    }
    rasters.push(raster);
    issues.push(...validateAsset(raster, slot, asset, config));
  }

  if (issues.length > 0) throw new AssetPipelineError(issues);

  await scorer.score(rasters);

  /* -------------------------------------------------------- pack sheet */

  const symbolRasters = rasters.filter((r) => r.kind === 'symbol');
  const pack =
    options.packSheet === false || symbolRasters.length === 0
      ? null
      : packIntoSmallestSheet(
          symbolRasters.map((r) => ({ id: r.slotId, width: r.width, height: r.height })),
        );

  if (options.packSheet !== false && symbolRasters.length > 0 && !pack) {
    throw new AssetPipelineError([
      {
        code: 'ASSET_SHEET_OVERFLOW',
        slotId: '<sheet>',
        message: 'the symbol set does not fit in the largest allowed spritesheet',
        expected: 'all symbols packed into <= 4096x4096',
        actual: `${String(symbolRasters.length)} symbols`,
      },
    ]);
  }

  /* ------------------------------------------------------------ write */

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const frameOf = (slotId: string): PackSlot['frame'] => {
    const placed = pack?.placed.find((p) => p.id === slotId);
    if (!placed) return null;
    return {
      sheet: 'symbols.sheet.json',
      x: placed.x,
      y: placed.y,
      w: placed.width,
      h: placed.height,
    };
  };

  const packSlots: PackSlot[] = rasters
    .map((raster): PackSlot => {
      const file = `${raster.slotId}.png`;
      writeFileSync(join(outDir, file), raster.png);
      return {
        id: raster.slotId,
        kind: raster.kind,
        file,
        width: raster.width,
        height: raster.height,
        frame: frameOf(raster.slotId),
        occupancy: raster.occupancy,
        bytes: raster.png.length,
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));

  // The sheet is emitted as a *layout*, not a composited bitmap: the shell loads
  // individual PNGs today, and a composited atlas that nothing reads would be a
  // second source of truth to keep in sync. The layout is what the packer
  // actually proves, and a renderer can consume it when one needs to.
  if (pack) {
    writeFileSync(
      join(outDir, 'symbols.sheet.json'),
      `${JSON.stringify({ width: pack.width, height: pack.height, used: pack.used, frames: pack.placed }, null, 2)}\n`,
    );
  }

  const body = {
    packVersion: 'slotforge-pack/1' as const,
    gameId: spec.id,
    themeId: spec.art.themeId,
    generator: generator.id,
    generatorRequiresNetwork: generator.requiresNetwork,
    scorer: scorer.id,
    scorerIsRealJudgement: scorer.isRealJudgement,
    sheets: pack
      ? [{ file: 'symbols.sheet.json', width: pack.width, height: pack.height, used: pack.used }]
      : [],
    slots: packSlots,
  };

  // The hash covers the manifest body *and* every file's bytes, so a repacked
  // pack with identical metadata but different pixels gets a different hash.
  const hasher = createHash('sha256').update(canonicalJson(body));
  for (const raster of [...rasters].sort((a, b) => (a.slotId < b.slotId ? -1 : 1))) {
    hasher.update(raster.png);
  }
  const manifest = AssetPackManifestSchema.parse({ ...body, packHash: hasher.digest('hex') });

  writeFileSync(join(outDir, 'pack.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return { manifest, outDir, issues: [], pack };
}
