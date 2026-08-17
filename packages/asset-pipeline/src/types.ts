import { z } from 'zod';
import type { AssetSlot, GameSpec, ThemeDescriptor } from '@slotforge/spec';

/** A generated asset, before any post-processing. Always SVG at this stage. */
export interface GeneratedAsset {
  readonly slotId: string;
  readonly kind: AssetSlot['kind'];
  readonly svg: string;
  /** What the generator was asked for — carried into the manifest for audit. */
  readonly prompt: string;
}

export interface GenerateRequest {
  readonly spec: GameSpec;
  readonly theme: ThemeDescriptor;
}

/**
 * Where art comes from.
 *
 * `StubGenerator` (procedural SVG) is the CI implementation and the only one a
 * gate ever runs. `RunPodAdapter` sits behind a config flag and is excluded from
 * gates entirely (constitution #7: the only network-touching component).
 */
export interface AssetGenerator {
  readonly id: string;
  readonly requiresNetwork: boolean;
  generate(request: GenerateRequest): Promise<GeneratedAsset[]>;
}

/* ------------------------------------------------------------- processed */

export interface RasterAsset {
  readonly slotId: string;
  readonly kind: AssetSlot['kind'];
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Bounding box of non-transparent pixels, after trimming. */
  readonly trimmed: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  /** Fraction of the canvas covered by pixels above the alpha threshold. */
  readonly occupancy: number;
  readonly hasAlpha: boolean;
}

/* -------------------------------------------------------------- scoring */

export interface AssetScore {
  readonly slotId: string;
  readonly score: number;
  readonly notes: string;
}

/**
 * Aesthetic judgement, deliberately stubbed.
 *
 * A real implementation is a VLM call — network, cost, and non-determinism, all
 * three of which are things gates must not have. `ThresholdScorer` passes
 * everything through and says so; see ADR-0010 for why a stub that admits it is
 * a stub beats a heuristic pretending to be taste.
 */
export interface AssetScorer {
  readonly id: string;
  readonly isRealJudgement: boolean;
  score(assets: readonly RasterAsset[]): Promise<AssetScore[]>;
}

/* -------------------------------------------------------------- manifest */

export const PackSlotSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum(['symbol', 'background', 'frame', 'ui']),
  file: z.string().min(1),
  width: z.int().min(1),
  height: z.int().min(1),
  /** Position within the spritesheet, when packed. */
  frame: z
    .strictObject({
      sheet: z.string().min(1),
      x: z.int().min(0),
      y: z.int().min(0),
      w: z.int().min(1),
      h: z.int().min(1),
    })
    .nullable(),
  occupancy: z.number().min(0).max(1),
  bytes: z.int().min(1),
});

export const AssetPackManifestSchema = z.strictObject({
  packVersion: z.literal('slotforge-pack/1'),
  gameId: z.string().min(1),
  themeId: z.string().min(1),
  generator: z.string().min(1),
  generatorRequiresNetwork: z.boolean(),
  scorer: z.string().min(1),
  scorerIsRealJudgement: z.boolean(),
  /** SHA-256 over the canonical manifest body plus every file's bytes. */
  packHash: z.string().regex(/^[0-9a-f]{64}$/),
  sheets: z.array(
    z.strictObject({
      file: z.string().min(1),
      width: z.int().min(1),
      height: z.int().min(1),
      used: z.number().min(0).max(1),
    }),
  ),
  slots: z.array(PackSlotSchema).min(1),
});

export type AssetPackManifest = z.infer<typeof AssetPackManifestSchema>;
export type PackSlot = z.infer<typeof PackSlotSchema>;
