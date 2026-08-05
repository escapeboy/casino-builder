import { z } from 'zod';
import {
  CountKeyedPayouts,
  HexColor,
  MarketId,
  NonNegativeInt,
  PositiveInt,
  Slug,
  SpinCount,
  SymbolId,
} from './primitives';

export const SPEC_VERSION = '1.0.0' as const;

/* ------------------------------------------------------------------ symbols */

export const SymbolKindSchema = z.enum(['regular', 'wild', 'scatter']);
export const SymbolTierSchema = z.enum(['low', 'high', 'special']);

export const GameSymbolSchema = z.strictObject({
  id: SymbolId,
  name: z.string().min(1),
  kind: SymbolKindSchema,
  /** Drives the stub generator's shape grammar (S7) and nothing in the math. */
  tier: SymbolTierSchema,
  /** Must resolve to an `art.assetSlots[].id`. */
  assetSlot: Slug,
  /** Wilds only: which symbols this stands in for. Empty/absent = all regulars. */
  substitutesFor: z.array(SymbolId).optional(),
});

/* ----------------------------------------------------------------- paytable */

export const PaytableEntrySchema = z.strictObject({
  symbolId: SymbolId,
  /**
   * Coin multipliers keyed by symbol count. `paysOn` decides what they multiply:
   * `line` -> the per-unit bet, `total` -> the whole bet (scatter convention).
   * Integers only — money never touches a float (constitution #8).
   */
  payouts: CountKeyedPayouts,
  paysOn: z.enum(['line', 'total']).default('line'),
});

/* -------------------------------------------------------------- pay pattern */

export const PaylineSchema = z.strictObject({
  id: z.string().regex(/^L\d{1,3}$/, 'must be a payline id like "L1"'),
  /** `positions[col]` = row index on that reel. Length must equal `grid.cols`. */
  positions: z.array(NonNegativeInt).min(1),
});

export const PayModeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('lines'),
    lines: z.array(PaylineSchema).min(1),
  }),
  z.strictObject({
    kind: z.literal('ways'),
    /** Bet units charged for the ways pattern, e.g. 25 for a 243-ways game. */
    betUnits: PositiveInt,
  }),
]);

/* ---------------------------------------------------------------- math/RTP */

export const ReelStripSchema = z.array(SymbolId).min(3);

export const RtpConfigSchema = z.strictObject({
  id: Slug,
  /**
   * Target return expressed in basis points of 1% — 9650 = 96.50%. Integer so
   * the tuner's tolerance check (`+/- 5 bps` = `+/- 0.05%`) is exact rather than
   * a float comparison.
   */
  targetRtpBps: z.int().min(5000).max(9990),
  toleranceBps: z.int().min(1).max(100).default(5),
  volatility: z.enum(['low', 'medium', 'high', 'very-high']),
  /** Round win ceiling, as a multiple of the total bet. */
  maxWinCapX: PositiveInt,
  /** One strip per reel; length must equal `grid.cols`. */
  baseStrips: z.array(ReelStripSchema).min(1),
  freeSpinStrips: z.array(ReelStripSchema).min(1).optional(),
});

export const MathSchema = z.strictObject({
  rtpConfigs: z.array(RtpConfigSchema).min(1),
  defaultRtpConfig: Slug,
});

/* ---------------------------------------------------------------- features */

export const FreeSpinsSchema = z.strictObject({
  triggerSymbolId: SymbolId,
  /** scatter count -> spins awarded, e.g. `{ "3": 10, "4": 15, "5": 20 }`. */
  awards: CountKeyedPayouts,
  /** Applied to every win inside the feature. */
  winMultiplier: PositiveInt,
  useStripSet: z.enum(['base', 'freeSpin']).default('freeSpin'),
  retrigger: z.strictObject({
    enabled: z.boolean(),
    minCount: PositiveInt,
    awards: CountKeyedPayouts,
    /** Hard ceiling on spins in one feature; bounds the round (constitution #6). */
    maxTotalSpins: PositiveInt,
  }),
});

export const FeaturesSchema = z.strictObject({
  freeSpins: FreeSpinsSchema.optional(),
});

/* --------------------------------------------------------------------- art */

export const AssetSlotSchema = z.strictObject({
  id: Slug,
  kind: z.enum(['symbol', 'background', 'frame', 'ui']),
  width: PositiveInt,
  height: PositiveInt,
});

export const ThemeDescriptorSchema = z.strictObject({
  themeId: Slug,
  description: z.string().min(10),
  palette: z.strictObject({
    background: HexColor,
    primary: HexColor,
    secondary: HexColor,
    accent: HexColor,
    text: HexColor,
  }),
  shapeGrammar: z.strictObject({
    low: z.enum(['ornamented-glyph', 'gemstone', 'card-pip']),
    high: z.enum(['themed-motif', 'character-portrait', 'artifact']),
  }),
  assetSlots: z.array(AssetSlotSchema).min(1),
});

/* ------------------------------------------------------------------- sound */

export const SoundSlotSchema = z.strictObject({
  id: Slug,
  kind: z.enum(['sfx', 'music']),
  required: z.boolean().default(false),
});

/* ----------------------------------------------------------------- markets */

export const OutcomeModeSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('live-rng') }),
  z.strictObject({ mode: z.literal('pool'), poolSize: z.int().min(1000) }),
]);

export const MarketProfileSchema = z.strictObject({
  id: MarketId,
  outcome: OutcomeModeSchema,
  /** Key into `math.rtpConfigs[].id`. */
  rtpConfig: z.string(),
  presentation: z.strictObject({
    director: Slug,
    maxWinCapDisplay: PositiveInt.optional(),
  }),
  compliance: z.strictObject({
    simSpins: SpinCount,
    reportFormat: z.enum(['json', 'pdf-data']),
  }),
});

/* --------------------------------------------------------------- game spec */

export const BetSchema = z.strictObject({
  /** Informational: how many decimal digits the display currency has. */
  currencyMinorDigits: z.int().min(0).max(4).default(2),
  /**
   * Bet per pay unit, in minor units. Total bet =
   * `betPerUnit * lines.length` (lines) or `betPerUnit * betUnits` (ways).
   */
  betPerUnit: PositiveInt,
});

export const GameSpecSchema = z.strictObject({
  specVersion: z.literal(SPEC_VERSION),
  id: Slug,
  name: z.string().min(1),
  grid: z.strictObject({
    rows: z.int().min(1).max(8),
    cols: z.int().min(1).max(8),
  }),
  bet: BetSchema,
  symbols: z.array(GameSymbolSchema).min(2),
  paytable: z.array(PaytableEntrySchema).min(1),
  payMode: PayModeSchema,
  math: MathSchema,
  features: FeaturesSchema,
  art: ThemeDescriptorSchema,
  sound: z.array(SoundSlotSchema),
  presentation: z.strictObject({
    directors: z.array(Slug).min(1),
  }),
  markets: z.array(MarketProfileSchema).min(1),
});

/* ------------------------------------------------------------------- types */

export type GameSymbol = z.infer<typeof GameSymbolSchema>;
export type SymbolKind = z.infer<typeof SymbolKindSchema>;
export type SymbolTier = z.infer<typeof SymbolTierSchema>;
export type PaytableEntry = z.infer<typeof PaytableEntrySchema>;
export type Payline = z.infer<typeof PaylineSchema>;
export type PayMode = z.infer<typeof PayModeSchema>;
export type ReelStrip = z.infer<typeof ReelStripSchema>;
export type RtpConfig = z.infer<typeof RtpConfigSchema>;
export type FreeSpinsFeature = z.infer<typeof FreeSpinsSchema>;
export type Features = z.infer<typeof FeaturesSchema>;
export type AssetSlot = z.infer<typeof AssetSlotSchema>;
export type ThemeDescriptor = z.infer<typeof ThemeDescriptorSchema>;
export type SoundSlot = z.infer<typeof SoundSlotSchema>;
export type OutcomeMode = z.infer<typeof OutcomeModeSchema>;
export type MarketProfile = z.infer<typeof MarketProfileSchema>;
export type Bet = z.infer<typeof BetSchema>;
export type GameSpec = z.infer<typeof GameSpecSchema>;

/** Shape before defaults are applied — what an author actually writes. */
export type GameSpecInput = z.input<typeof GameSpecSchema>;
