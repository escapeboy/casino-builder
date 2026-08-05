import { z } from 'zod';
import { HexColor, MarketProfileSchema, PositiveInt, Slug, SymbolId } from '@slotforge/spec';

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
export const BriefSchema = z.strictObject({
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
  art: z.strictObject({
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
  }),
  markets: z.array(MarketProfileSchema).min(1),
});

export type Brief = z.infer<typeof BriefSchema>;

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
  const result = BriefSchema.safeParse(parsed);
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
