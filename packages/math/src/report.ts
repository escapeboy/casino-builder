import { z } from 'zod';
import { ROUND_SCENARIO_CONTRACT_VERSION, compileGame } from '@slotforge/engine-core';
import { getRtpConfig, type ReelSlotSpec } from '@slotforge/spec';
import type { AnalyticTuneResult } from './analytic/tuner';
import { hashSpec } from './hash';
import type { Accumulator } from './metrics';
import { rtpBpsOf, summarize } from './metrics';
import { SHARD_COUNT } from './simulate';

export const RTP_REPORT_VERSION = 'rtp-report/2.0.0' as const;

const WinBucketSchema = z.strictObject({
  label: z.string(),
  count: z.int().min(0),
  share: z.number().min(0).max(1),
});

const MetricsSchema = z.strictObject({
  rounds: z.int().min(1),
  totalBetMinor: z.string().regex(/^\d+$/),
  totalWinMinor: z.string().regex(/^\d+$/),
  rtpBps: z.number(),
  hitRate: z.number().min(0).max(1),
  featureFrequency: z.number().positive().nullable(),
  featureSpinsPerTrigger: z.number().min(0).nullable(),
  maxWinX: z.number().min(0),
  cappedRounds: z.int().min(0),
  volatilityIndex: z.number().min(0),
  winDistribution: z.array(WinBucketSchema).min(1),
});

export const RtpReportSchema = z.strictObject({
  reportVersion: z.literal(RTP_REPORT_VERSION),
  roundScenarioContract: z.string().min(1),

  game: z.strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
    specHash: z.string().regex(/^[0-9a-f]{64}$/),
  }),

  /**
   * Discriminated by game type. The four fields a regulator reads first — id,
   * target, tolerance, cap — sit at the same path for every game, so a reader
   * of this report does not need to know what kind of game produced it. What
   * differs is the shape of the thing that was configured: a slot has strips,
   * a scratch card has weights.
   */
  rtpConfig: z.discriminatedUnion('gameType', [
    z.strictObject({
      gameType: z.literal('reel-slot'),
      id: z.string().min(1),
      targetRtpBps: z.int(),
      toleranceBps: z.int(),
      volatility: z.string(),
      maxWinCapX: z.int().min(1),
      stripLengths: z.array(z.int().min(1)).min(1),
      freeSpinStripLengths: z.array(z.int().min(1)).nullable(),
    }),
    z.strictObject({
      gameType: z.literal('instant-win'),
      id: z.string().min(1),
      targetRtpBps: z.int(),
      toleranceBps: z.int(),
      volatility: z.string(),
      maxWinCapX: z.int().min(1),
      weightTotal: z.int().min(1),
      prizeCount: z.int().min(1),
    }),
    z.strictObject({
      gameType: z.literal('draw-game'),
      id: z.string().min(1),
      targetRtpBps: z.int(),
      toleranceBps: z.int(),
      volatility: z.string(),
      maxWinCapX: z.int().min(1),
      /** Which enumerator produced the probabilities behind the figure. */
      drawKind: z.string().min(1),
      outcomeCount: z.int().min(1),
      /** The granularity the published paytable was solved onto. */
      payoutStep: z.number().positive(),
    }),
  ]),

  /**
   * The certified figure. Computed, not sampled — so it carries no error bar
   * and no seed policy, which is the whole point of it replacing a measurement.
   */
  analytic: z.discriminatedUnion('method', [
    z.strictObject({
      method: z.literal('exact-decomposition'),
      /**
       * Whether this figure was computed or measured (ADR-0014).
       *
       * Redundant with `method` and required anyway. A reader that does not
       * switch on the discriminator must still be unable to mistake a sampled
       * number for an exact one, because the two sit in the same `rtpBps`
       * field in a document a regulator reads.
       */
      basis: z.literal('exact'),
      rtpBps: z.number(),
      deltaBps: z.number(),
      inTolerance: z.boolean(),
      expectedWinMinor: z.number(),
      totalBetMinor: z.number(),
      components: z.strictObject({
        basePattern: z.number(),
        baseTotalPay: z.number(),
        feature: z.number(),
      }),
      feature: z
        .strictObject({
          triggerProbability: z.number(),
          triggerOneIn: z.number(),
          expectedSpinsPerTrigger: z.number(),
          expectedWinPerSpin: z.number(),
        })
        .nullable(),
      /** The max-win cap does not decompose; stated, never silently omitted. */
      excludesMaxWinCap: z.literal(true),
      evaluations: z.int().min(1),
    }),
    /**
     * A scratch card states its own payout distribution, so the return is a
     * sum over the prize weights rather than a decomposition of anything.
     * No components and no feature block: there is nothing underneath it.
     */
    z.strictObject({
      method: z.literal('exact-weights'),
      basis: z.literal('exact'),
      rtpBps: z.number(),
      deltaBps: z.number(),
      inTolerance: z.boolean(),
      expectedWinMinor: z.number(),
      totalBetMinor: z.number(),
      hitRate: z.number(),
      topPrizeX: z.number(),
      topPrizeOneIn: z.number(),
      /** No prize can exceed the cap, so nothing is excluded from the figure. */
      excludesMaxWinCap: z.literal(false),
    }),
    /**
     * A draw game's probabilities are fixed by combinatorics the game itself
     * declares, so the return is a sum over an enumerated space. Like the
     * scratch card there is nothing underneath to decompose — but unlike it,
     * the distribution was not chosen by anyone, which is why `outcomeCount`
     * is stated: it is how a reader checks the enumeration was complete.
     */
    z.strictObject({
      method: z.literal('exact-enumeration'),
      basis: z.literal('exact'),
      rtpBps: z.number(),
      deltaBps: z.number(),
      inTolerance: z.boolean(),
      expectedWinMinor: z.number(),
      totalBetMinor: z.number(),
      hitRate: z.number(),
      topPrizeX: z.number(),
      topPrizeOneIn: z.number(),
      outcomeCount: z.int().min(1),
      excludesMaxWinCap: z.literal(false),
    }),
    /**
     * A return that could only be measured (ADR-0014).
     *
     * Used by mechanics that lose the factorisation an exact method needs:
     * cascades and respins carry state between sub-spins, cluster pays spans
     * columns. The error bar is mandatory, and `inTolerance` here means
     * something stricter than it does above — **the whole interval** sits
     * inside the tolerance band, not just the point estimate. A point-estimate
     * test would pass whenever the noise happened to land the right way.
     */
    z.strictObject({
      method: z.literal('measured-simulation'),
      basis: z.literal('measured'),
      rtpBps: z.number(),
      deltaBps: z.number(),
      inTolerance: z.boolean(),
      expectedWinMinor: z.number(),
      totalBetMinor: z.number(),
      /** 1σ of the estimate, in basis points. */
      standardErrorBps: z.number().min(0),
      confidenceSigmas: z.number().positive(),
      /** `rtpBps ± confidenceSigmas · standardErrorBps`. */
      intervalBps: z.tuple([z.number(), z.number()]),
      rounds: z.int().min(1),
      seed: z.string().min(1),
      /**
       * Rounds the tolerance would have needed at this volatility, per
       * ADR-0006. Stated even when it exceeds `rounds`, because a tolerance
       * that was widened to fit the budget must never look like one that was
       * met.
       */
      roundsRequiredForTolerance: z.number().min(0),
      /** Capping is inside a measured figure, unlike the decomposed one. */
      excludesMaxWinCap: z.literal(false),
    }),
  ]),

  /**
   * Independent confirmation that the analytic model still describes the engine.
   * Never the search signal — the tuner never sees these numbers.
   */
  crossCheck: z.strictObject({
    rounds: z.int().min(1),
    seed: z.string().min(1),
    simulatedRtpBps: z.number(),
    deltaBps: z.number(),
    standardErrorBps: z.number(),
    sigmas: z.number(),
    agrees: z.boolean(),
    metrics: MetricsSchema,
    seedPolicy: z.strictObject({
      generator: z.literal('xoshiro256**'),
      shardCount: z.int().min(1),
      shardSeedDerivation: z.string().min(1),
      workerCountAffectsResult: z.literal(false),
    }),
  }),
});

export type RtpReport = z.infer<typeof RtpReportSchema>;

export interface BuildReportInput {
  readonly result: AnalyticTuneResult;
  readonly crossCheckAccumulator: Accumulator;
  readonly crossCheckSeed: string;
  /** Agreement threshold in standard errors. Default 4. */
  readonly sigmaLimit?: number;
}

/**
 * Builds the compliance artefact for one tuned RTP config.
 *
 * Structure follows the two-source design: an **exact** figure, and an
 * independent measurement whose only job is to contradict it if the model is
 * wrong. The report states the sigma distance between them, so a reader can see
 * that the agreement was checked rather than assumed.
 */
export function buildRtpReport(input: BuildReportInput): RtpReport {
  const { result } = input;
  const spec: ReelSlotSpec = result.spec;
  const config = getRtpConfig(spec, result.rtpConfigId);
  const game = compileGame(spec, result.rtpConfigId);

  const acc = input.crossCheckAccumulator;
  const metrics = summarize(acc, game.totalBet);
  const simulated = rtpBpsOf(acc);
  const rounds = Number(acc.rounds);
  const standardError =
    rounds > 1
      ? (metrics.volatilityIndex / 1.96 / Math.sqrt(rounds)) * 10000
      : Number.POSITIVE_INFINITY;
  const delta = result.analyticRtpBps - simulated;
  const sigmas =
    Number.isFinite(standardError) && standardError > 0 ? Math.abs(delta) / standardError : 0;
  const limit = input.sigmaLimit ?? 4;

  const analyticDelta = result.analyticRtpBps - config.targetRtpBps;

  return RtpReportSchema.parse({
    reportVersion: RTP_REPORT_VERSION,
    roundScenarioContract: ROUND_SCENARIO_CONTRACT_VERSION,
    game: { id: spec.id, name: spec.name, specHash: hashSpec(spec) },
    rtpConfig: {
      gameType: 'reel-slot',
      id: config.id,
      targetRtpBps: config.targetRtpBps,
      toleranceBps: config.toleranceBps,
      volatility: config.volatility,
      maxWinCapX: config.maxWinCapX,
      stripLengths: config.baseStrips.map((s) => s.length),
      freeSpinStripLengths: config.freeSpinStrips?.map((s) => s.length) ?? null,
    },
    analytic: {
      method: 'exact-decomposition',
      basis: 'exact',
      rtpBps: result.analyticRtpBps,
      deltaBps: analyticDelta,
      inTolerance: Math.abs(analyticDelta) <= config.toleranceBps,
      expectedWinMinor: result.analytic.expectedWinMinor,
      totalBetMinor: result.analytic.totalBetMinor,
      components: {
        basePattern: result.analytic.baseSpin.patternWin,
        baseTotalPay: result.analytic.baseSpin.totalPayWin,
        feature: result.analytic.feature?.expectedWin ?? 0,
      },
      feature: result.analytic.feature
        ? {
            triggerProbability: result.analytic.feature.triggerProbability,
            triggerOneIn: 1 / result.analytic.feature.triggerProbability,
            expectedSpinsPerTrigger:
              result.analytic.feature.expectedSpins / result.analytic.feature.triggerProbability,
            expectedWinPerSpin: result.analytic.feature.expectedWinPerSpin,
          }
        : null,
      excludesMaxWinCap: true,
      evaluations: result.iterations.length,
    },
    crossCheck: {
      rounds,
      seed: input.crossCheckSeed,
      simulatedRtpBps: simulated,
      deltaBps: delta,
      standardErrorBps: standardError,
      sigmas,
      agrees: sigmas <= limit,
      metrics: { ...metrics, winDistribution: [...metrics.winDistribution] },
      seedPolicy: {
        generator: 'xoshiro256**',
        shardCount: SHARD_COUNT,
        shardSeedDerivation: 'seedFromString(`${baseSeed}#${shardIndex}`)',
        workerCountAffectsResult: false,
      },
    },
  });
}
