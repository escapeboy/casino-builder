import { z } from 'zod';
import { ROUND_SCENARIO_CONTRACT_VERSION } from '@slotforge/engine-core';
import { getRtpConfig, type GameSpec } from '@slotforge/spec';
import { hashSpec } from './hash';
import type { SimulationMetrics } from './metrics';
import { SHARD_COUNT } from './simulate';
import type { TuneResult, TunerIteration } from './tuner';

export const RTP_REPORT_VERSION = 'rtp-report/1.0.0' as const;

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

const IterationSchema = z.strictObject({
  iteration: z.int().min(1),
  phase: z.enum(['bracket', 'bisect', 'probe', 'refine', 'climb', 'verify']),
  tilt: z.number(),
  spins: z.int().min(1),
  seed: z.string().min(1),
  rtpBps: z.number(),
  targetBps: z.number(),
  deltaBps: z.number(),
  standardErrorBps: z.number(),
  stripDelta: z.string(),
  accepted: z.boolean(),
});

export const RtpReportSchema = z.strictObject({
  reportVersion: z.literal(RTP_REPORT_VERSION),
  roundScenarioContract: z.string().min(1),

  game: z.strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
    /** SHA-256 of the canonical spec *as reported* — i.e. the tuned spec. */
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

  /** Everything needed to reproduce the numbers below, byte for byte. */
  seedPolicy: z.strictObject({
    generator: z.literal('xoshiro256**'),
    seedFormat: z.literal('64 lowercase hex characters (256-bit state)'),
    shardCount: z.int().min(1),
    shardSeedDerivation: z.string().min(1),
    tuningSeed: z.string().min(1),
    verificationSeed: z.string().min(1),
    /** Results are independent of thread count; shards are fixed. */
    workerCountAffectsResult: z.literal(false),
  }),

  verification: z.strictObject({
    rounds: z.int().min(1),
    metrics: MetricsSchema,
    measuredRtpBps: z.number(),
    deltaBps: z.number(),
    standardErrorBps: z.number(),
    /** How many standard errors the tolerance band is worth (ADR-0006). */
    toleranceInSigmas: z.number(),
    inTolerance: z.boolean(),
  }),

  tuning: z.strictObject({
    converged: z.boolean(),
    reason: z.string().min(1),
    measurements: z.int().min(1),
    iterationSpins: z.int().min(1),
    iterations: z.array(IterationSchema).min(1),
  }),
});

export type RtpReport = z.infer<typeof RtpReportSchema>;

export interface BuildReportInput {
  readonly result: TuneResult;
  readonly iterationSpins: number;
  readonly tuningSeed: string;
  readonly verificationSeed: string;
}

function standardErrorBps(metrics: SimulationMetrics): number {
  if (metrics.rounds <= 1) return Number.POSITIVE_INFINITY;
  return (metrics.volatilityIndex / 1.96 / Math.sqrt(metrics.rounds)) * 10000;
}

/**
 * Builds the compliance artefact for one tuned RTP config.
 *
 * The report states its own statistical strength: `standardErrorBps` and
 * `toleranceInSigmas` are included so a reader can see whether "within
 * tolerance" is a measurement or a coin flip (ADR-0006). A report that hides
 * its own error bar is the thing this stage exists to prevent.
 */
export function buildRtpReport(input: BuildReportInput): RtpReport {
  const { result } = input;
  const spec: GameSpec = result.spec;
  const config = getRtpConfig(spec, result.rtpConfigId);
  const metrics = result.verification;
  const stderr = standardErrorBps(metrics);

  const report: RtpReport = {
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
    seedPolicy: {
      generator: 'xoshiro256**',
      seedFormat: '64 lowercase hex characters (256-bit state)',
      shardCount: SHARD_COUNT,
      shardSeedDerivation: 'seedFromString(`${baseSeed}#${shardIndex}`)',
      tuningSeed: input.tuningSeed,
      verificationSeed: input.verificationSeed,
      workerCountAffectsResult: false,
    },
    verification: {
      rounds: metrics.rounds,
      metrics: { ...metrics, winDistribution: [...metrics.winDistribution] },
      measuredRtpBps: result.verifiedRtpBps,
      deltaBps: result.verifiedRtpBps - config.targetRtpBps,
      standardErrorBps: stderr,
      toleranceInSigmas: Number.isFinite(stderr) && stderr > 0 ? config.toleranceBps / stderr : 0,
      inTolerance: result.ok,
    },
    tuning: {
      converged: result.ok,
      reason: result.reason,
      measurements: result.iterations.length,
      iterationSpins: input.iterationSpins,
      iterations: result.iterations as TunerIteration[],
    },
  };

  // Fail loudly here rather than shipping a malformed compliance artefact.
  return RtpReportSchema.parse(report);
}
