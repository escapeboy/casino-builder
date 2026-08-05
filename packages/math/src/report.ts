import { z } from 'zod';
import { ROUND_SCENARIO_CONTRACT_VERSION, compileGame } from '@slotforge/engine-core';
import { getRtpConfig, type GameSpec } from '@slotforge/spec';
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

  rtpConfig: z.strictObject({
    id: z.string().min(1),
    targetRtpBps: z.int(),
    toleranceBps: z.int(),
    volatility: z.string(),
    maxWinCapX: z.int().min(1),
    stripLengths: z.array(z.int().min(1)).min(1),
    freeSpinStripLengths: z.array(z.int().min(1)).nullable(),
  }),

  /**
   * The certified figure. Computed, not sampled — so it carries no error bar
   * and no seed policy, which is the whole point of it replacing a measurement.
   */
  analytic: z.strictObject({
    method: z.literal('exact-decomposition'),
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
  const spec: GameSpec = result.spec;
  const config = getRtpConfig(spec, result.rtpConfigId);
  const game = compileGame(spec, result.rtpConfigId);

  const acc = input.crossCheckAccumulator;
  const metrics = summarize(acc, game.totalBet);
  const simulated = rtpBpsOf(acc);
  const rounds = Number(acc.rounds);
  const standardError =
    rounds > 1 ? (metrics.volatilityIndex / 1.96 / Math.sqrt(rounds)) * 10000 : Number.POSITIVE_INFINITY;
  const delta = result.analyticRtpBps - simulated;
  const sigmas = Number.isFinite(standardError) && standardError > 0 ? Math.abs(delta) / standardError : 0;
  const limit = input.sigmaLimit ?? 4;

  const analyticDelta = result.analyticRtpBps - config.targetRtpBps;

  return RtpReportSchema.parse({
    reportVersion: RTP_REPORT_VERSION,
    roundScenarioContract: ROUND_SCENARIO_CONTRACT_VERSION,
    game: { id: spec.id, name: spec.name, specHash: hashSpec(spec) },
    rtpConfig: {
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
