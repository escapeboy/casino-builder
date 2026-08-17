import { ROUND_SCENARIO_CONTRACT_VERSION, compileGame } from '@slotforge/engine-core';
import { getRtpConfig, type ReelSlotSpec } from '@slotforge/spec';
import { hashSpec } from './hash';
import { measuredRtp, type CertifiedRtp } from './measured-rtp';
import { rtpBpsOf, rtpBpsPreciseOf, summarize } from './metrics';
import { RtpReportSchema, RTP_REPORT_VERSION, type RtpReport } from './report';
import { SHARD_COUNT } from './simulate';
import { simulate } from './worker/pool';

/**
 * The certified return for a cascading slot.
 *
 * There is no exact method available here — see the throw in `analyticRtp` and
 * ADR-0014 — so this measures, and returns an interval rather than a point.
 *
 * The seed is a parameter with no default on purpose. ADR-0006 is explicit that
 * a figure verified on its own tuning seed is meaningless, and a default would
 * be the easiest possible way for the two to quietly become the same.
 */
export async function measuredSlotRtp(
  spec: ReelSlotSpec,
  rtpConfigId: string,
  seed: string,
  rounds: number,
): Promise<CertifiedRtp> {
  const config = getRtpConfig(spec, rtpConfigId);
  const game = compileGame(spec, rtpConfigId);
  const accumulator = await simulate(spec, rtpConfigId, seed, rounds);

  return measuredRtp({
    accumulator,
    totalBetMinor: game.totalBet,
    seed,
    toleranceBps: config.toleranceBps,
  });
}

export interface MeasuredReportInput {
  readonly spec: ReelSlotSpec;
  readonly rtpConfigId: string;
  /** The seed the figure is certified on. Must differ from any tuning seed. */
  readonly certifySeed: string;
  readonly certifyRounds: number;
  /** A second, independent sample. Its only job is to contradict the first. */
  readonly crossCheckSeed: string;
  readonly crossCheckRounds: number;
  readonly sigmaLimit?: number;
}

/**
 * The compliance artefact for a cascading slot.
 *
 * Keeps the two-source shape every other report has, but both sources are
 * measurements — so the second one is doing something subtly different from its
 * counterpart elsewhere. In the exact reports the cross-check asks "does the
 * model still describe the engine". Here there is no model, so it asks "is this
 * figure stable across seeds", which is the question ADR-0006 showed a single
 * sample cannot answer: two runs on identical strips differed by more than the
 * whole tolerance band.
 */
export async function buildMeasuredReport(input: MeasuredReportInput): Promise<RtpReport> {
  const { spec, rtpConfigId } = input;
  const config = getRtpConfig(spec, rtpConfigId);
  const game = compileGame(spec, rtpConfigId);

  // One simulation, read twice: `measuredRtp` for the reported figure and its
  // interval, and the precise value for the comparison below. Running it again
  // for the second reading would double the most expensive step in the build.
  const certifyAcc = await simulate(spec, rtpConfigId, input.certifySeed, input.certifyRounds);
  const certified = measuredRtp({
    accumulator: certifyAcc,
    totalBetMinor: game.totalBet,
    seed: input.certifySeed,
    toleranceBps: config.toleranceBps,
  });
  if (certified.basis !== 'measured') throw new Error('expected a measured figure');
  const certifiedPrecise = rtpBpsPreciseOf(certifyAcc);

  const crossAcc = await simulate(spec, rtpConfigId, input.crossCheckSeed, input.crossCheckRounds);
  const metrics = summarize(crossAcc, game.totalBet);
  const simulated = rtpBpsOf(crossAcc);
  const crossRounds = Number(crossAcc.rounds);
  const crossStandardError =
    crossRounds > 1
      ? (metrics.volatilityIndex / 1.96 / Math.sqrt(crossRounds)) * 10000
      : Number.POSITIVE_INFINITY;

  // Both sides carry noise, so the distance between them is measured against
  // their *combined* error rather than either one alone. Using only the
  // cross-check's error would overstate the disagreement whenever the certified
  // sample was the smaller of the two.
  const combinedError = Math.hypot(certified.standardErrorBps, crossStandardError);
  // At full precision, so two samples that agree to a thousandth of a basis
  // point report that rather than reporting an exact zero they did not achieve.
  const delta = certifiedPrecise - rtpBpsPreciseOf(crossAcc);
  const sigmas =
    combinedError > 0 && Number.isFinite(combinedError) ? Math.abs(delta) / combinedError : 0;
  const limit = input.sigmaLimit ?? 4;

  const deltaBps = certified.rtpBps - config.targetRtpBps;
  const halfWidth = certified.confidenceSigmas * certified.standardErrorBps;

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
      method: 'measured-simulation',
      basis: 'measured',
      rtpBps: certified.rtpBps,
      deltaBps,
      // The whole interval, not the point. See `meetsTolerance`.
      inTolerance: Math.abs(deltaBps) + halfWidth <= config.toleranceBps,
      expectedWinMinor: (certified.rtpBps / 10000) * game.totalBet,
      totalBetMinor: game.totalBet,
      standardErrorBps: certified.standardErrorBps,
      confidenceSigmas: certified.confidenceSigmas,
      intervalBps: [certified.intervalBps[0], certified.intervalBps[1]],
      rounds: certified.rounds,
      seed: certified.seed,
      roundsRequiredForTolerance: certified.roundsRequiredForTolerance,
      excludesMaxWinCap: false,
    },
    crossCheck: {
      rounds: crossRounds,
      seed: input.crossCheckSeed,
      simulatedRtpBps: simulated,
      deltaBps: delta,
      standardErrorBps: crossStandardError,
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
