import {
  compileCard,
  createRng,
  playCard,
  seedFromString,
  ROUND_SCENARIO_CONTRACT_VERSION,
} from '@slotforge/engine-core';
import { getInstantWinRtpConfig, type InstantWinSpec } from '@slotforge/spec';
import { hashSpec } from './hash';
import { instantWinRtp } from './instant-win-rtp';
import { bucketFor, createAccumulator, rtpBpsOf, summarize, type Accumulator } from './metrics';
import { RtpReportSchema, RTP_REPORT_VERSION, type RtpReport } from './report';

/**
 * Plays cards and accumulates them, single-threaded.
 *
 * No worker pool. A card is one draw and one array fill, so millions run in
 * seconds on one core — the shard machinery the slot simulator needs exists to
 * make a 10^8-round spin sweep tractable, and importing it here would buy
 * nothing but a second thing to keep deterministic.
 */
export function simulateCards(
  spec: InstantWinSpec,
  rtpConfigId: string,
  seedLabel: string,
  rounds: number,
): Accumulator {
  const game = compileCard(spec, rtpConfigId);
  const rng = createRng(seedFromString(seedLabel));
  const acc = createAccumulator();

  for (let i = 0; i < rounds; i++) {
    const scenario = playCard(game, rng, {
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

export interface InstantWinReportInput {
  readonly spec: InstantWinSpec;
  readonly rtpConfigId: string;
  readonly crossCheckSeed: string;
  readonly crossCheckRounds: number;
  readonly sigmaLimit?: number;
}

/**
 * The compliance artefact for a scratch card.
 *
 * Same two-source shape as the slot report: an exact figure, and an independent
 * measurement whose only job is to contradict it. The exact figure here is
 * cheaper to reach — it is the prize weights summed — but it is not more
 * trustworthy for being cheap, and a filler bug that paid the wrong card would
 * show up as disagreement here and nowhere else.
 */
export function buildInstantWinReport(input: InstantWinReportInput): RtpReport {
  const { spec, rtpConfigId } = input;
  const config = getInstantWinRtpConfig(spec, rtpConfigId);
  const analytic = instantWinRtp(spec, rtpConfigId);
  const game = compileCard(spec, rtpConfigId);

  const acc = simulateCards(spec, rtpConfigId, input.crossCheckSeed, input.crossCheckRounds);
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
      gameType: 'instant-win',
      id: config.id,
      targetRtpBps: config.targetRtpBps,
      toleranceBps: config.toleranceBps,
      volatility: config.volatility,
      maxWinCapX: config.maxWinCapX,
      weightTotal: config.weightTotal,
      prizeCount: spec.prizes.length,
    },
    analytic: {
      method: 'exact-weights',
      basis: 'exact',
      rtpBps: analytic.rtpBps,
      deltaBps: analytic.deltaBps,
      inTolerance: analytic.inTolerance,
      expectedWinMinor: analytic.expectedWinMinor,
      totalBetMinor: analytic.totalBetMinor,
      hitRate: analytic.hitRate,
      topPrizeX: analytic.topPrizeX,
      topPrizeOneIn: analytic.topPrizeOneIn,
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
        shardSeedDerivation: 'single stream: one card is one draw, so no sharding is needed',
        workerCountAffectsResult: false,
      },
    },
  });
}
