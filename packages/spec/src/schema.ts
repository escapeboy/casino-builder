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
  /**
   * Ways pays over a grid whose **reel heights are drawn each spin**.
   *
   * The ways count is the product of the drawn heights, so it changes from spin
   * to spin — six reels of two-to-seven give anywhere from 64 to 117,649. The
   * bet does not change with it.
   *
   * The exact method survives this, and that was verified rather than assumed:
   * `expectedWaysWin` already computes each reel's hit-count distribution
   * independently, and `windowCountDistribution` already takes the window
   * height as a parameter. Reels stay independent, so a variable height is one
   * more thing to average over per reel — not a loss of factorisation. This is
   * the difference between Megaways and cluster pays, which really does span
   * columns and really does need ADR-0014's measured method.
   */
  /**
   * Clusters: any orthogonally-connected group of `minCluster` or more matching
   * cells pays, wherever it sits.
   *
   * This is the mechanic that genuinely breaks the exact method, and it is
   * worth stating next to megaways because the two look similar and are not.
   * Megaways varies a reel's *height* — still a per-reel property, so the
   * decomposition survives. A cluster is a region of the **whole grid**, and
   * adjacency crosses columns, so there is no per-column marginal left to
   * convolve. `analyticRtp` refuses it and the return is measured (ADR-0014).
   *
   * The paytable is keyed by **cluster size**, not by reel count, which is why
   * `PAYTABLE_COUNT_EXCEEDS_REELS` does not apply here: a cluster can be larger
   * than the grid is wide.
   */
  z.strictObject({
    kind: z.literal('cluster'),
    betUnits: PositiveInt,
    /** Smallest connected group that pays. */
    minCluster: z.int().min(2).max(30),
  }),
  z.strictObject({
    kind: z.literal('megaways'),
    betUnits: PositiveInt,
    /**
     * Height distribution, shared by every reel. `rows` must not exceed
     * `grid.rows`, which is the maximum rather than the actual height.
     *
     * One entry is allowed. It describes a fixed grid, which is redundant as a
     * design but is the degenerate case the analytic averaging has to reproduce
     * exactly — and a formula that only works for two or more heights would be
     * a different formula.
     */
    heights: z.array(z.strictObject({ rows: z.int().min(1).max(8), weight: PositiveInt })).min(1),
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

/**
 * Cascading wins: winning symbols are removed, the columns drop, and the gaps
 * refill from further up the same strip.
 *
 * Refilling **from the strip** rather than from fresh random draws is the
 * load-bearing choice. A cascade round then consumes exactly the randomness a
 * plain spin does — one stop per reel — so the round stays a function of its
 * seed and pools, replay and the golden corpus need no special case. What it
 * costs is the analytic method: the second cascade's grid depends on the whole
 * first grid, so the per-column factorisation ADR-0009 relies on is gone and
 * the return has to be measured (ADR-0014).
 */
export const CascadeSchema = z.strictObject({
  /** Hard ceiling on cascades in one spin. Bounds the round (constitution #6). */
  maxCascades: z.int().min(1).max(20),
  /**
   * Win multiplier per cascade, indexed from the first cascade. The last entry
   * applies to every cascade beyond it, so a ladder never has to be as long as
   * `maxCascades`.
   */
  multiplierLadder: z.array(PositiveInt).min(1),
});

/**
 * Hold and spin: enough special symbols land, they stick, and everything else
 * respins until the respins run out or the grid fills.
 *
 * Unlike a cascade this **does** consume fresh randomness — every empty cell is
 * redrawn, and each landed symbol takes a value from the ladder. A round is
 * still a function of its seed; it simply reads more of the stream.
 *
 * Its return is measured, not computed, for the same reason a cascade's is: the
 * respin sequence is state-dependent, so there are no independent columns left
 * to factorise over (ADR-0014).
 */
export const HoldAndSpinSchema = z.strictObject({
  /** The symbol that sticks. Must be declared and must not be the free-spins trigger. */
  triggerSymbolId: SymbolId,
  /** How many must land on the base spin to start the feature. */
  minTrigger: z.int().min(1).max(15),
  /** Respins granted, and re-granted in full whenever a new symbol lands. */
  respins: z.int().min(1).max(10),
  /** Value ladder for a landed symbol, as a multiple of the total bet. */
  values: z
    .array(z.strictObject({ multiplierX: z.number().positive(), weight: PositiveInt }))
    .min(1),
});

export const FeaturesSchema = z.strictObject({
  freeSpins: FreeSpinsSchema.optional(),
  cascade: CascadeSchema.optional(),
  holdAndSpin: HoldAndSpinSchema.optional(),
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

/**
 * What every game has, whatever kind it is.
 *
 * Identity, money, art, sound, presentation and markets are properties of a
 * *game*, not of a reel machine. Everything below this line that talks about
 * grids, strips or paylines belongs to one game type and lives in that type's
 * member of the union.
 */
const GameSpecCommon = {
  specVersion: z.literal(SPEC_VERSION),
  id: Slug,
  name: z.string().min(1),
  bet: BetSchema,
  art: ThemeDescriptorSchema,
  sound: z.array(SoundSlotSchema),
  presentation: z.strictObject({
    directors: z.array(Slug).min(1),
  }),
  markets: z.array(MarketProfileSchema).min(1),
};

export const ReelSlotSpecSchema = z.strictObject({
  ...GameSpecCommon,
  gameType: z.literal('reel-slot'),
  grid: z.strictObject({
    rows: z.int().min(1).max(8),
    cols: z.int().min(1).max(8),
  }),
  symbols: z.array(GameSymbolSchema).min(2),
  paytable: z.array(PaytableEntrySchema).min(1),
  payMode: PayModeSchema,
  math: MathSchema,
  features: FeaturesSchema,
});

/* -------------------------------------------------------- instant win */

/** One outcome the card can land on. `multiplierX` of 0 is the losing outcome. */
export const PrizeSchema = z.strictObject({
  id: Slug,
  /** Which symbol appears `matchCount` times when this prize lands. Null when losing. */
  symbolId: SymbolId.nullable(),
  /** Award as a multiple of the total bet. */
  multiplierX: z.number().min(0),
  /** Relative likelihood. Absolute weights are solved for by the RTP config. */
  weight: z.int().min(0),
});

export const InstantWinRtpConfigSchema = z.strictObject({
  id: Slug,
  targetRtpBps: z.int().min(5000).max(9990),
  toleranceBps: z.int().min(1).max(100),
  volatility: z.enum(['low', 'medium', 'high', 'very-high']),
  maxWinCapX: z.int().min(1),
  /**
   * Absolute weights, one per prize id, summing to `weightTotal`.
   *
   * Solved rather than searched: RTP is linear in these, so the losing weight
   * that lands on the target is arithmetic, not a tuning loop.
   */
  weights: z.array(z.strictObject({ prizeId: Slug, weight: z.int().min(0) })).min(2),
  weightTotal: z.int().min(1),
});

export const InstantWinSpecSchema = z.strictObject({
  ...GameSpecCommon,
  gameType: z.literal('instant-win'),
  card: z.strictObject({
    rows: z.int().min(1).max(8),
    cols: z.int().min(1).max(8),
    /** Matching panels needed to pay. */
    matchCount: z.int().min(2).max(8),
  }),
  symbols: z.array(GameSymbolSchema).min(2),
  prizes: z.array(PrizeSchema).min(2),
  math: z.strictObject({
    rtpConfigs: z.array(InstantWinRtpConfigSchema).min(1),
    defaultRtpConfig: Slug,
  }),
});

/* ---------------------------------------------------------------- draw game */

/**
 * The randomness a draw game runs on.
 *
 * This nests *inside* one game type rather than becoming several, and that is
 * a deliberate departure from the one-type-per-member rule (ADR-0013). Keno,
 * a prize wheel, roulette and dice differ in exactly one thing — how their
 * outcome space is enumerated. They share a bet, a paytable keyed by outcome,
 * one revealed step and a closed-form return. Six top-level game types would
 * have duplicated all of that to vary the enumerator alone.
 */
export const DrawSchema = z.discriminatedUnion('kind', [
  /**
   * Draw `draws` from `population`; the player holds `picks` of them. The
   * outcome is the number of picks that came up, so the space is
   * hypergeometric and has `min(picks, draws) + 1` outcomes.
   */
  z.strictObject({
    kind: z.literal('keno'),
    population: z.int().min(2).max(99),
    picks: z.int().min(1).max(20),
    draws: z.int().min(1).max(40),
  }),
  /**
   * A wheel of pockets and a set of bets placed on it.
   *
   * The outcome is *per bet*: each declared bet either comes in or does not, so
   * the space is two outcomes per bet. `pockets` is *which* pockets the bet
   * wins on — one number straight up, the eighteen reds, the twelve of a
   * column.
   *
   * It used to be a count. A count is enough for the maths — any twelve pockets
   * out of thirty-seven carry the same return — and that is exactly why the
   * error survived: the engine satisfied a bet labelled "Column" by shuffling
   * the wheel and taking the first twelve pockets, a different scattered dozen
   * every spin. The certified figure was right and the game was not roulette.
   *
   * Which bet is placed is drawn from `weight`, and on a single-zero wheel that
   * is free: every standard bet carries the identical house edge, so the
   * certified return does not depend on the choice. On a double-zero wheel it
   * is *not* free — the five-number bet is worse than the rest — which is
   * exactly why the bets are enumerated individually rather than assumed
   * equivalent.
   */
  z.strictObject({
    kind: z.literal('roulette'),
    pockets: z.int().min(2).max(64),
    bets: z
      .array(
        z.strictObject({
          id: Slug,
          label: z.string().min(1),
          /** The pockets this bet wins on, as pocket numbers. */
          pockets: z.array(NonNegativeInt).min(1),
          weight: PositiveInt,
          symbolId: SymbolId,
        }),
      )
      .min(1),
  }),
  /**
   * `count` dice of `sides` faces; the outcome is their sum.
   *
   * Enumerated by convolution rather than by rolling, so the distribution is
   * exact for any number of dice.
   */
  z.strictObject({
    kind: z.literal('dice'),
    count: z.int().min(1).max(6),
    sides: z.int().min(2).max(20),
  }),
  /**
   * A card of numbers and a fixed number of calls. The outcome is the
   * **best pattern completed**, where "best" is declaration order — earlier
   * patterns win.
   *
   * Only the cells a pattern uses affect the outcome, so the probabilities
   * depend on pattern *sizes and overlaps*, never on which numbers the card
   * happens to hold. That is what makes the return exactly computable by
   * inclusion–exclusion over pattern subsets rather than by enumerating cards.
   */
  z.strictObject({
    kind: z.literal('bingo'),
    population: z.int().min(4).max(99),
    /** Balls called in one game. */
    calls: z.int().min(1).max(90),
    /** Cells on the card. Patterns index into this. */
    cardSize: z.int().min(2).max(30),
    /**
     * Cells per row, so cell `n` sits at row `n / cardCols`, column
     * `n % cardCols`.
     *
     * The card's *shape* is what a bingo payout is made of — a row, a column, a
     * diagonal, four corners — and it was never stated: `cardSize: 25` does not
     * say 5×5, and cells `[0,4,20,24]` only read as corners once you know the
     * width. The renderer was left inferring it, which meant it drew the
     * caller's board instead of the card and the winning pattern was invisible.
     * A guess from `sqrt` would serve a square card and silently mis-draw a 3×8.
     */
    cardCols: z.int().min(2).max(15),
    /**
     * Patterns in precedence order — the first one completed is the one that
     * pays, so a paytable must be non-increasing down this list.
     *
     * Capped at eight because the enumerator is inclusion–exclusion over
     * subsets: eight patterns is 255 terms, and the next power is where a
     * "just one more pattern" request stops being free.
     */
    patterns: z
      .array(
        z.strictObject({
          id: Slug,
          label: z.string().min(1),
          cells: z.array(NonNegativeInt).min(1),
        }),
      )
      .min(1)
      .max(8),
  }),
  /**
   * Punto banco. A hand is dealt under fixed rules and one of three results
   * lands; each declared bet backs one of them.
   *
   * Three outcomes per bet, not two, because **a tie pushes the player and
   * banker bets** — the stake comes back rather than being lost. Modelling that
   * as a loss would overstate the house edge by nearly a whole percentage
   * point, which is the kind of error an exact method makes look authoritative.
   */
  z.strictObject({
    kind: z.literal('baccarat'),
    decks: z.int().min(1).max(8),
    bets: z
      .array(
        z.strictObject({
          id: Slug,
          label: z.string().min(1),
          /** Which result this bet backs. */
          backs: z.enum(['banker', 'player', 'tie']),
          weight: PositiveInt,
          symbolId: SymbolId,
        }),
      )
      .min(1),
  }),
  /** One weighted segment lands. The outcome *is* the segment. */
  z.strictObject({
    kind: z.literal('wheel'),
    segments: z
      .array(
        z.strictObject({
          id: Slug,
          label: z.string().min(1),
          weight: PositiveInt,
          /** The symbol that renders this segment. Stated, not inferred from the id. */
          symbolId: SymbolId,
        }),
      )
      .min(2),
  }),
]);

/**
 * A draw game's money.
 *
 * The probabilities are fixed by `draw` and cannot be tuned — 37 pockets are
 * 37 pockets. So unlike a reel slot, where the strips are searched, here the
 * **paytable** is the only thing the factory solves, and `payoutStep` records
 * the granularity it was solved onto. A paytable is published to players, so
 * the solved numbers have to be ones a player would recognise.
 */
export const DrawGameRtpConfigSchema = z.strictObject({
  id: Slug,
  targetRtpBps: z.int().min(5000).max(9990),
  toleranceBps: z.int().min(1).max(100),
  volatility: z.enum(['low', 'medium', 'high', 'very-high']),
  maxWinCapX: z.int().min(1),
  payoutStep: z.number().positive(),
  /** One entry per enumerated outcome id. Zero is a losing outcome. */
  payouts: z.array(z.strictObject({ outcomeId: Slug, multiplierX: z.number().min(0) })).min(1),
});

export const DrawGameSpecSchema = z.strictObject({
  ...GameSpecCommon,
  gameType: z.literal('draw-game'),
  draw: DrawSchema,
  /**
   * Art-bearing symbols. A wheel needs one per segment; keno draws numbers and
   * needs none, so this may be empty. Which is required for which draw kind is
   * a semantic rule, not a schema shape — the schema cannot see across the
   * `draw` discriminator to this field.
   */
  symbols: z.array(GameSymbolSchema),
  math: z.strictObject({
    rtpConfigs: z.array(DrawGameRtpConfigSchema).min(1),
    defaultRtpConfig: Slug,
  }),
});

/**
 * A game spec, discriminated by `gameType`.
 *
 * A union rather than a widened object: a reel slot without `grid` must not
 * parse, and a scratch card must not have to carry reel fields it has no
 * meaning for. Field paths inside the reel-slot member are unchanged from the
 * single-type schema that preceded it, so nothing downstream had to move.
 */
export const GameSpecSchema = z.discriminatedUnion('gameType', [
  ReelSlotSpecSchema,
  InstantWinSpecSchema,
  DrawGameSpecSchema,
]);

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
export type ReelSlotSpec = z.infer<typeof ReelSlotSpecSchema>;
export type InstantWinSpec = z.infer<typeof InstantWinSpecSchema>;
export type Prize = z.infer<typeof PrizeSchema>;
export type InstantWinRtpConfig = z.infer<typeof InstantWinRtpConfigSchema>;
export type DrawGameSpec = z.infer<typeof DrawGameSpecSchema>;
export type DrawGameRtpConfig = z.infer<typeof DrawGameRtpConfigSchema>;
export type Draw = z.infer<typeof DrawSchema>;
export type DrawKind = Draw['kind'];

/** Shape before defaults are applied — what an author actually writes. */
export type GameSpecInput = z.input<typeof GameSpecSchema>;
