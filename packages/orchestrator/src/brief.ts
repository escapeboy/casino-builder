import { z } from 'zod';
import {
  CascadeSchema,
  DrawSchema,
  HexColor,
  HoldAndSpinSchema,
  MarketProfileSchema,
  PositiveInt,
  Slug,
  SymbolId,
} from '@slotforge/spec';

/**
 * A brief is a **document** with a machine-readable block.
 *
 * The prose around the block is for people; the fenced ```json block is what the
 * factory reads. There is deliberately no natural-language understanding here:
 * a model turning prose into a spec is non-deterministic and needs the network,
 * and neither belongs inside a gate (constitution #7). An LLM authoring step
 * sits *in front of* this, producing the block — the same boundary the RunPod
 * asset adapter lives behind.
 */
const BriefArtSchema = z.strictObject({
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
});

export const ReelSlotBriefSchema = z.strictObject({
  gameType: z.literal('reel-slot'),
  id: Slug,
  name: z.string().min(1),
  grid: z.strictObject({
    rows: z.int().min(1).max(8),
    cols: z.int().min(1).max(8),
  }),
  /** Number of paylines to generate, or `ways` for a ways game. */
  payMode: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('lines'), lines: z.int().min(1).max(100) }),
    z.strictObject({ kind: z.literal('ways'), betUnits: PositiveInt }),
    z.strictObject({
      kind: z.literal('cluster'),
      betUnits: PositiveInt,
      minCluster: z.int().min(2).max(30),
    }),
    z.strictObject({
      kind: z.literal('megaways'),
      betUnits: PositiveInt,
      heights: z.array(z.strictObject({ rows: z.int().min(1).max(8), weight: PositiveInt })).min(1),
    }),
  ]),
  bet: z.strictObject({ betPerUnit: PositiveInt }),
  math: z.strictObject({
    rtpConfigId: Slug,
    targetRtpBps: z.int().min(5000).max(9990),
    toleranceBps: z.int().min(1).max(100).default(5),
    volatility: z.enum(['low', 'medium', 'high', 'very-high']),
    maxWinCapX: PositiveInt,
    stripLength: z.int().min(60).max(2000).default(500),
  }),
  symbols: z
    .array(
      z.strictObject({
        id: SymbolId,
        name: z.string().min(1),
        kind: z.enum(['regular', 'wild', 'scatter']),
        tier: z.enum(['low', 'high', 'special']),
        /** Coin multipliers by count. Omit for a wild that only substitutes. */
        payouts: z.record(z.string(), PositiveInt).optional(),
        paysOn: z.enum(['line', 'total']).default('line'),
        /** Relative frequency weight. Higher = more common before tuning. */
        weight: z.number().positive().default(1),
        /** Reels this symbol may appear on. Omit for all. */
        reels: z.array(z.int().min(0)).optional(),
      }),
    )
    .min(2),
  feature: z
    .strictObject({
      triggerSymbolId: SymbolId,
      awards: z.record(z.string(), PositiveInt),
      winMultiplier: PositiveInt,
      retrigger: z.strictObject({
        enabled: z.boolean(),
        minCount: PositiveInt,
        awards: z.record(z.string(), PositiveInt),
        maxTotalSpins: PositiveInt,
      }),
    })
    .optional(),
  /**
   * Cascading wins. Present means the game cascades — and means its return is
   * measured rather than computed (ADR-0014), which the author cannot choose
   * around.
   */
  cascade: CascadeSchema.optional(),
  /**
   * Hold and spin. Like `cascade`, present means the return is measured rather
   * than computed (ADR-0014) — not a choice the author makes separately.
   */
  holdAndSpin: HoldAndSpinSchema.optional(),
  art: BriefArtSchema,
  markets: z.array(MarketProfileSchema).min(1),
});

/**
 * A scratch-card brief.
 *
 * Prizes carry *relative* weights; the author solves for the losing weight that
 * lands the declared return, so a brief states what it wants to pay rather than
 * arithmetic it would have to keep consistent by hand.
 */
export const InstantWinBriefSchema = z.strictObject({
  gameType: z.literal('instant-win'),
  id: Slug,
  name: z.string().min(1),
  card: z.strictObject({
    rows: z.int().min(1).max(8),
    cols: z.int().min(1).max(8),
    matchCount: z.int().min(2).max(8),
  }),
  bet: z.strictObject({ betPerUnit: PositiveInt }),
  math: z.strictObject({
    rtpConfigId: Slug,
    targetRtpBps: z.int().min(5000).max(9990),
    toleranceBps: z.int().min(1).max(100).default(5),
    volatility: z.enum(['low', 'medium', 'high', 'very-high']),
    maxWinCapX: PositiveInt,
  }),
  symbols: z
    .array(
      z.strictObject({
        id: SymbolId,
        name: z.string().min(1),
        tier: z.enum(['low', 'high']),
      }),
    )
    .min(2),
  prizes: z
    .array(
      z.strictObject({
        id: Slug,
        symbolId: SymbolId,
        multiplierX: PositiveInt,
        weight: PositiveInt,
      }),
    )
    .min(1),
  art: BriefArtSchema,
  markets: z.array(MarketProfileSchema).min(1),
});

/**
 * A draw-game brief.
 *
 * The probabilities are not up for negotiation — the `draw` block fixes them —
 * so what a brief supplies is the *shape* of the paytable: that ten hits pay
 * about four times what nine hits pay. The factory scales that shape onto the
 * declared return and rounds it to `payoutStep`, which is why a brief never has
 * to carry a number it would then have to keep consistent by hand.
 */
export const DrawGameBriefSchema = z.strictObject({
  gameType: z.literal('draw-game'),
  id: Slug,
  name: z.string().min(1),
  draw: DrawSchema,
  bet: z.strictObject({ betPerUnit: PositiveInt }),
  math: z.strictObject({
    rtpConfigId: Slug,
    targetRtpBps: z.int().min(5000).max(9990),
    toleranceBps: z.int().min(1).max(100).default(5),
    volatility: z.enum(['low', 'medium', 'high', 'very-high']),
    maxWinCapX: PositiveInt,
    /** Granularity the solved paytable is rounded onto. */
    payoutStep: z.number().positive().default(1),
    /**
     * Whether the factory scales the payout shape onto the target, or takes it
     * as published and merely checks where it lands.
     *
     * `fixed` exists because some games' payouts are not a free variable.
     * Roulette pays 35 to 1 by convention and its return falls out of the
     * number of pockets; there is nothing to tune, and a solver pointed at it
     * would either produce a table no player would recognise or refuse
     * outright — one step on a 1-in-37 outcome moves the return by 270 basis
     * points, far past any tolerance worth declaring.
     */
    payoutMode: z.enum(['solved', 'fixed']).default('solved'),
  }),
  symbols: z
    .array(
      z.strictObject({
        id: SymbolId,
        name: z.string().min(1),
        tier: z.enum(['low', 'high']),
      }),
    )
    .min(1),
  /** Relative payout shape, keyed by enumerated outcome id. Omitted = pays nothing. */
  payoutShape: z.array(z.strictObject({ outcomeId: Slug, relative: z.number().positive() })).min(1),
  art: BriefArtSchema,
  markets: z.array(MarketProfileSchema).min(1),
});

export const BriefSchema = z.discriminatedUnion('gameType', [
  ReelSlotBriefSchema,
  InstantWinBriefSchema,
  DrawGameBriefSchema,
]);

export type Brief = z.infer<typeof BriefSchema>;
export type ReelSlotBrief = z.infer<typeof ReelSlotBriefSchema>;
export type InstantWinBrief = z.infer<typeof InstantWinBriefSchema>;
export type DrawGameBrief = z.infer<typeof DrawGameBriefSchema>;

export class BriefParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BriefParseError';
  }
}

/**
 * Extracts the machine-readable block from a brief document.
 *
 * Accepts a bare `.json` brief too, so the orchestrator can be driven from a
 * generated spec block without wrapping it in prose.
 */
export function parseBrief(source: string): Brief {
  const trimmed = source.trim();
  const raw = trimmed.startsWith('{') ? trimmed : extractFencedJson(trimmed);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new BriefParseError(`the brief's json block did not parse: ${String(error)}`);
  }
  // A brief written before a second game type existed has no `gameType`, and a
  // discriminated union needs its discriminator present — so the default is
  // applied here rather than in the schema, where Zod cannot reach it.
  const tagged =
    parsed && typeof parsed === 'object' && !('gameType' in parsed)
      ? { gameType: 'reel-slot', ...parsed }
      : parsed;

  const result = BriefSchema.safeParse(tagged);
  if (!result.success) {
    throw new BriefParseError(
      `the brief is not a valid brief:\n` +
        result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'),
    );
  }
  return result.data;
}

function extractFencedJson(source: string): string {
  const match = /```json\s*\n([\s\S]*?)\n```/.exec(source);
  if (!match?.[1]) {
    throw new BriefParseError(
      'no ```json block found. A brief is a document with one fenced json block ' +
        'holding the machine-readable definition.',
    );
  }
  return match[1];
}
