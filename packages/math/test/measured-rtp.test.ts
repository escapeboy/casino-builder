import { describe, expect, it } from 'vitest';
import { createAccumulator } from '../src/metrics';
import {
  measuredRtp,
  meetsTolerance,
  roundsRequiredForTolerance,
  type CertifiedRtp,
} from '../src/measured-rtp';

describe('the sample size a tolerance demands', () => {
  /**
   * Reproduces ADR-0006's table. Those figures are the reason the whole exact
   * method exists, so an implementation that quietly disagreed with them would
   * be undermining the argument it is built on.
   */
  it('reproduces the figures ADR-0006 measured', () => {
    const sigma = 9.99 / 1.96; // classic-5x3's volatility index, as that ADR states it

    // At 10^8 rounds, ±5 bps is about one standard error.
    const oneSigmaBps = (sigma / Math.sqrt(1e8)) * 10000;
    expect(oneSigmaBps).toBeGreaterThan(4.9);
    expect(oneSigmaBps).toBeLessThan(5.2);

    // So a 3σ claim at that tolerance needs a little under a billion rounds.
    const needed = roundsRequiredForTolerance(sigma, 5, 3);
    expect(needed).toBeGreaterThan(8e8);
    expect(needed).toBeLessThan(1e9);
  });

  it('needs four times the rounds for half the tolerance', () => {
    const sigma = 5;
    expect(
      roundsRequiredForTolerance(sigma, 5) / roundsRequiredForTolerance(sigma, 10),
    ).toBeCloseTo(4, 6);
  });

  it('is unsatisfiable at zero tolerance rather than zero rounds', () => {
    expect(roundsRequiredForTolerance(5, 0)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('what a tolerance means for each kind of figure', () => {
  const exact = (rtpBps: number): CertifiedRtp => ({ basis: 'exact', rtpBps });
  const measured = (rtpBps: number, standardErrorBps: number): CertifiedRtp => ({
    basis: 'measured',
    rtpBps,
    standardErrorBps,
    confidenceSigmas: 3,
    intervalBps: [rtpBps - 3 * standardErrorBps, rtpBps + 3 * standardErrorBps],
    rounds: 1_000_000,
    seed: 'test',
    roundsRequiredForTolerance: 0,
  });

  it('accepts an exact figure on the tolerance boundary', () => {
    expect(meetsTolerance(exact(9605), 9600, 5)).toBe(true);
    expect(meetsTolerance(exact(9606), 9600, 5)).toBe(false);
  });

  /**
   * The whole point of ADR-0014, as a test.
   *
   * This figure is dead on target — a point-estimate check would pass it
   * without hesitation. Its interval is four times wider than the tolerance,
   * so the measurement cannot actually tell whether the game complies. Passing
   * it would be passing on a coin flip.
   */
  it('rejects a measured figure whose interval is wider than the tolerance, even dead on target', () => {
    const onTarget = measured(9600, 7);
    expect(Math.abs(onTarget.rtpBps - 9600)).toBe(0);
    expect(meetsTolerance(onTarget, 9600, 5)).toBe(false);
  });

  it('accepts a measured figure whose whole interval sits inside the band', () => {
    // 1 bps off target with a 3 bps half-width: 1 + 3 = 4 <= 5.
    expect(meetsTolerance(measured(9601, 1), 9600, 5)).toBe(true);
    // 3 bps off with the same half-width: 3 + 3 = 6 > 5.
    expect(meetsTolerance(measured(9603, 1), 9600, 5)).toBe(false);
  });

  it('is strictly harder to satisfy than the exact test at the same numbers', () => {
    // Same point estimate, same band. The measured form must never pass where
    // the exact form fails, and must sometimes fail where the exact form passes
    // — otherwise the distinction buys nothing.
    for (const rtpBps of [9596, 9598, 9600, 9602, 9604]) {
      if (!meetsTolerance(exact(rtpBps), 9600, 5)) {
        expect(meetsTolerance(measured(rtpBps, 0.5), 9600, 5)).toBe(false);
      }
    }
    expect(meetsTolerance(exact(9604), 9600, 5)).toBe(true);
    expect(meetsTolerance(measured(9604, 0.5), 9600, 5)).toBe(false);
  });
});

describe('measuring a return from an accumulator', () => {
  /** A hand-built accumulator: every round bets 100 and wins exactly 96. */
  const flat = (rounds: number): ReturnType<typeof createAccumulator> => {
    const acc = createAccumulator();
    acc.rounds = BigInt(rounds);
    acc.totalBet = BigInt(rounds) * 100n;
    acc.totalWin = BigInt(rounds) * 96n;
    acc.sumWinSq = BigInt(rounds) * 96n * 96n;
    acc.hits = BigInt(rounds);
    acc.maxWin = 96;
    acc.histogram[0] = rounds;
    return acc;
  };

  it('reports a zero-width interval for a game with no variance', () => {
    // Every round pays the same, so the estimate carries no uncertainty and the
    // interval collapses. A implementation that always widened by a constant
    // would fail here.
    const certified = measuredRtp({
      accumulator: flat(10_000),
      totalBetMinor: 100,
      seed: 'flat',
      toleranceBps: 5,
    });
    if (certified.basis !== 'measured') throw new Error('expected a measured figure');

    expect(certified.rtpBps).toBeCloseTo(9600, 6);
    expect(certified.standardErrorBps).toBeCloseTo(0, 9);
    expect(certified.intervalBps[0]).toBeCloseTo(9600, 6);
    expect(certified.intervalBps[1]).toBeCloseTo(9600, 6);
    expect(meetsTolerance(certified, 9600, 5)).toBe(true);
  });

  it('carries the seed and the rounds into the certified figure', () => {
    const certified = measuredRtp({
      accumulator: flat(500),
      totalBetMinor: 100,
      seed: 'named-seed',
      toleranceBps: 5,
    });
    if (certified.basis !== 'measured') throw new Error('expected a measured figure');
    expect(certified.seed).toBe('named-seed');
    expect(certified.rounds).toBe(500);
    expect(certified.confidenceSigmas).toBe(3);
  });
});
