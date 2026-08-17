import {
  compileDraw,
  createRng,
  enumerateDraw,
  playDraw,
  seedFromString,
  ROUND_SCENARIO_CONTRACT_VERSION,
} from '@slotforge/engine-core';
import {
  drawOutcomeIds,
  getDrawGameRtpConfig,
  payoutMap,
  totalBetMinor,
  type DrawGameSpec,
} from '@slotforge/spec';
import { hashSpec } from './hash';
import { bucketFor, createAccumulator, rtpBpsOf, summarize, type Accumulator } from './metrics';
import { exactRtp, type OutcomeSpaceRtp } from './outcome-space';
import { RtpReportSchema, RTP_REPORT_VERSION, type RtpReport } from './report';

/**
 * Exact RTP for a draw game.
 *
 * Nothing is estimated and nothing is searched. The draw fixes the
 * probabilities and the config fixes the payouts, so the return is one pass
 * over the enumerated space. Where a reel slot needs the whole analytic
 * decomposition of ADR-0009 to reach a figure of this kind, here it falls out
 * of the definition of the game.
 */
export function drawGameRtp(spec: DrawGameSpec, rtpConfigId: string): OutcomeSpaceRtp {
  const config = getDrawGameRtpConfig(spec, rtpConfigId);
  const space = enumerateDraw(spec.draw, payoutMap(config));
  return exactRtp(space, {
    totalBetMinor: totalBetMinor(spec),
    targetRtpBps: config.targetRtpBps,
    toleranceBps: config.toleranceBps,
  });
}

/**
 * Plays draws and accumulates them, single-threaded.
 *
 * One draw is one weighted selection and one shuffle, so millions run in
 * seconds on one core. The shard machinery exists to make a 10^8-round *spin*
 * sweep tractable; importing it here would buy nothing but a second thing to
 * keep deterministic.
 */
export function simulateDraws(
  spec: DrawGameSpec,
  rtpConfigId: string,
  seedLabel: string,
  rounds: number,
): Accumulator {
  const game = compileDraw(spec, rtpConfigId);
  const rng = createRng(seedFromString(seedLabel));
  const acc = createAccumulator();

  for (let i = 0; i < rounds; i++) {
    const scenario = playDraw(game, rng, {
      roundId: `x${String(i)}`,
      provenance: { mode: 'live-rng', seed: 'simulated' },
    });
    const win = scenario.totals.win;
    acc.rounds += 1n;
    acc.totalBet += BigInt(game.totalBet);
    acc.totalWin += BigInt(win);
    acc.sumWinSq += BigInt(win) * BigInt(win);
    if (win > 0) acc.hits += 1n;
    if (win > acc.maxWin) acc.maxWin = win;
    const bucket = bucketFor(win, game.totalBet);
    acc.histogram[bucket] = (acc.histogram[bucket] ?? 0) + 1;
  }

  return acc;
}

export interface DrawGameReportInput {
  readonly spec: DrawGameSpec;
  readonly rtpConfigId: string;
  readonly crossCheckSeed: string;
  readonly crossCheckRounds: number;
  readonly sigmaLimit?: number;
}

/**
 * The compliance artefact for a draw game.
 *
 * Same two-source shape as the other reports: an exact figure, and an
 * independent measurement whose only job is to contradict it. The exact figure
 * is the cheapest of the three to reach, and that is precisely why the
 * cross-check matters here — a presenter that displayed a different number of
 * matches than the outcome it was paid for would leave the closed form
 * untouched and show up only as disagreement in this table.
 */
export function buildDrawGameReport(input: DrawGameReportInput): RtpReport {
  const { spec, rtpConfigId } = input;
  const config = getDrawGameRtpConfig(spec, rtpConfigId);
  const analytic = drawGameRtp(spec, rtpConfigId);
  const game = compileDraw(spec, rtpConfigId);

  const acc = simulateDraws(spec, rtpConfigId, input.crossCheckSeed, input.crossCheckRounds);
  const metrics = summarize(acc, game.totalBet);
  const simulated = rtpBpsOf(acc);
  const rounds = Number(acc.rounds);
  const standardError =
    rounds > 1
      ? (metrics.volatilityIndex / 1.96 / Math.sqrt(rounds)) * 10000
      : Number.POSITIVE_INFINITY;
  const delta = analytic.rtpBps - simulated;
  const sigmas =
    Number.isFinite(standardError) && standardError > 0 ? Math.abs(delta) / standardError : 0;
  const limit = input.sigmaLimit ?? 4;

  return RtpReportSchema.parse({
    reportVersion: RTP_REPORT_VERSION,
    roundScenarioContract: ROUND_SCENARIO_CONTRACT_VERSION,
    game: { id: spec.id, name: spec.name, specHash: hashSpec(spec) },
    rtpConfig: {
      gameType: 'draw-game',
      id: config.id,
      targetRtpBps: config.targetRtpBps,
      toleranceBps: config.toleranceBps,
      volatility: config.volatility,
      maxWinCapX: config.maxWinCapX,
      drawKind: spec.draw.kind,
      outcomeCount: drawOutcomeIds(spec.draw).length,
      payoutStep: config.payoutStep,
    },
    analytic: {
      method: 'exact-enumeration',
      basis: 'exact',
      rtpBps: analytic.rtpBps,
      deltaBps: analytic.deltaBps,
      inTolerance: analytic.inTolerance,
      expectedWinMinor: analytic.expectedWinMinor,
      totalBetMinor: analytic.totalBetMinor,
      hitRate: analytic.hitRate,
      topPrizeX: analytic.topPrizeX,
      topPrizeOneIn: analytic.topPrizeOneIn,
      outcomeCount: analytic.outcomeCount,
      /** No payout may exceed the cap, so nothing is excluded from the figure. */
      excludesMaxWinCap: false,
    },
    crossCheck: {
      rounds,
      seed: input.crossCheckSeed,
      simulatedRtpBps: simulated,
      deltaBps: delta,
      standardErrorBps: standardError,
      sigmas,
      agrees: sigmas <= limit,
      metrics,
      seedPolicy: {
        generator: 'xoshiro256**',
        shardCount: 1,
        shardSeedDerivation: 'single stream: one draw is one selection, so no sharding is needed',
        workerCountAffectsResult: false,
      },
    },
  });
}
