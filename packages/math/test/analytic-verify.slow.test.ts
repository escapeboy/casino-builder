import { describe, expect, it } from 'vitest';
import { compileGame } from '@slotforge/engine-core';
import { parseGameSpec, type GameSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import { analyticRtp } from '../src/analytic/rtp';
import { rtpBpsOf, summarize } from '../src/metrics';
import { simulate } from '../src/worker/pool';

const CLASSIC: GameSpec = parseGameSpec(classicJson);
const CONFIG = 'standard-9650';

/**
 * The decisive check: if the analytic model is exact, the gap to a very large
 * simulation must sit inside that simulation's own error bar. A model with a
 * systematic bias would pass at 4M rounds (where the error bar is wide) and fail
 * here — which is precisely why the fast suite is not sufficient on its own.
 */
describe('S3 gate — analytic RTP is exact', () => {
  it('agrees with a high-precision simulation on an independent seed', async () => {
    const game = compileGame(CLASSIC, CONFIG);
    const analytic = analyticRtp(game);

    const rounds = 500_000_000;
    const acc = await simulate(CLASSIC, CONFIG, 'analytic-exactness', rounds);
    const simulated = rtpBpsOf(acc);
    const metrics = summarize(acc, game.totalBet);
    const standardError = (metrics.volatilityIndex / 1.96 / Math.sqrt(rounds)) * 10000;
    const delta = analytic.rtpBps - simulated;

    // eslint-disable-next-line no-console
    console.log(
      `analytic ${(analytic.rtpBps / 100).toFixed(4)}% vs simulated ${(simulated / 100).toFixed(4)}% ` +
        `over ${(rounds / 1e6).toFixed(0)}M rounds — delta ${delta.toFixed(2)} bps ` +
        `(1 sigma = ${standardError.toFixed(2)} bps, i.e. ${(Math.abs(delta) / standardError).toFixed(2)} sigma)`,
    );

    expect(
      Math.abs(delta),
      `analytic and simulated RTP differ by ${(Math.abs(delta) / standardError).toFixed(2)} sigma — ` +
        'at this sample size that indicates a systematic error in the analytic model, not sampling noise',
    ).toBeLessThanOrEqual(3 * standardError);

    // The cap is the one term the analytic model omits; it must still be
    // negligible, or the omission stops being harmless.
    expect(
      metrics.cappedRounds,
      `${String(metrics.cappedRounds)} rounds hit the win cap — the analytic model excludes capping, ` +
        'so its RTP would now be an overestimate',
    ).toBe(0);
  }, 1_800_000);
});
