import { describe, expect, it } from 'vitest';
import { hypergeometricWays, makeOutcomeSpace } from '@slotforge/engine-core';
import { applyPaytable, exactRtp, probabilityOf, solvePaytable } from '../src/outcome-space';

describe('exact RTP', () => {
  it('computes European roulette to the textbook figure', () => {
    // A straight-up number on 37 pockets returns 36x the stake: 36/37.
    const space = makeOutcomeSpace(
      [
        { id: 'lose', ways: 36n, multiplierX: 0 },
        { id: 'straight', ways: 1n, multiplierX: 36 },
      ],
      37n,
    );
    const rtp = exactRtp(space, { totalBetMinor: 100, targetRtpBps: 9730, toleranceBps: 5 });

    expect(rtp.rtpBps).toBeCloseTo((36 / 37) * 10000, 9);
    expect(rtp.hitRate).toBeCloseTo(1 / 37, 12);
    expect(rtp.topPrizeX).toBe(36);
    expect(rtp.topPrizeOneIn).toBeCloseTo(37, 9);
    expect(rtp.inTolerance).toBe(true);
  });

  it('stays exact when the ways exceed double integers', () => {
    // A keno-shaped space: every probability denominator is 3.5e18, so any
    // implementation that converted ways to numbers before summing would drift.
    const { ways, totalWays } = hypergeometricWays(80, 20, 20);
    const space = makeOutcomeSpace(
      ways.map((w, hits) => ({
        id: `h${String(hits)}`,
        ways: w,
        multiplierX: hits >= 15 ? 1000 : 0,
      })),
      totalWays,
    );

    const rtp = exactRtp(space, { totalBetMinor: 100, targetRtpBps: 0, toleranceBps: 0 });

    // Cross-checked against the probability computed independently per bucket.
    const expected =
      ways.slice(15).reduce((sum, w) => sum + (Number(w) / Number(totalWays)) * 1000, 0) * 10000;
    expect(rtp.rtpBps).toBeCloseTo(expected, 6);
  });

  it('counts every way at the top prize, not just the first', () => {
    const space = makeOutcomeSpace(
      [
        { id: 'a', ways: 1n, multiplierX: 50 },
        { id: 'b', ways: 3n, multiplierX: 50 },
        { id: 'lose', ways: 96n, multiplierX: 0 },
      ],
      100n,
    );
    expect(
      exactRtp(space, { totalBetMinor: 100, targetRtpBps: 2000, toleranceBps: 1 }).topPrizeOneIn,
    ).toBeCloseTo(25, 9);
  });

  it('reports the probability of a named outcome', () => {
    const space = makeOutcomeSpace(
      [
        { id: 'lose', ways: 36n, multiplierX: 0 },
        { id: 'straight', ways: 1n, multiplierX: 36 },
      ],
      37n,
    );
    expect(probabilityOf(space, 'straight')).toBeCloseTo(1 / 37, 12);
    expect(() => probabilityOf(space, 'nope')).toThrow(/no outcome/);
  });
});

describe('paytable solving', () => {
  /** A keno 10-spot: pick 10 of 80, draw 20, pay from 5 hits up. */
  const kenoSpace = (): ReturnType<typeof makeOutcomeSpace> => {
    const { ways, totalWays } = hypergeometricWays(80, 10, 20);
    const shape = [0, 0, 0, 0, 0, 2, 10, 50, 500, 5000, 20000];
    return makeOutcomeSpace(
      ways.map((w, hits) => ({
        id: `hit-${String(hits)}`,
        ways: w,
        multiplierX: shape[hits] ?? 0,
      })),
      totalWays,
    );
  };

  it('lands a real paytable inside a five-basis-point tolerance', () => {
    const solved = solvePaytable({ space: kenoSpace(), targetRtpBps: 9200, step: 1 });

    expect(Math.abs(solved.deltaBps)).toBeLessThanOrEqual(5);
    expect(solved.multipliers.every((m) => Number.isInteger(m.multiplierX))).toBe(true);
  });

  it('keeps every paying outcome paying', () => {
    // Scaling down hard is where a small multiplier would round to zero and
    // silently delete a prize the brief asked for.
    const solved = solvePaytable({ space: kenoSpace(), targetRtpBps: 1000, step: 1 });
    const paid = new Map(solved.multipliers.map((m) => [m.id, m.multiplierX]));
    for (const hits of [5, 6, 7, 8, 9, 10]) {
      expect(paid.get(`hit-${String(hits)}`)).toBeGreaterThan(0);
    }
  });

  /**
   * The resolution floor is a claim, so it is tested as one.
   *
   * The rarest paying outcome here is 10 hits, about 1 in 8.9 million, which
   * puts the floor at roughly 0.0011 bps — four thousand times finer than the
   * tightest tolerance any brief has asked for. The assertion is therefore the
   * strong one: the solver lands *within one step of the rarest outcome*, not
   * merely inside a tolerance. Weakening this to `max(floor, 5)` would let the
   * solver silently regress by three orders of magnitude and still pass.
   */
  it('lands within the resolution floor it reports, across a range of targets', () => {
    for (const targetRtpBps of [9200, 9500, 8800, 8000, 1000]) {
      const solved = solvePaytable({ space: kenoSpace(), targetRtpBps, step: 1 });
      expect(solved.resolutionBps).toBeGreaterThan(0);
      expect(
        Math.abs(solved.deltaBps),
        `target ${String(targetRtpBps)} missed by more than one step of the rarest outcome`,
      ).toBeLessThanOrEqual(solved.resolutionBps);
    }
  });

  it('solves onto a lattice the solved RTP actually sits on', () => {
    const space = kenoSpace();
    const solved = solvePaytable({ space, targetRtpBps: 9200, step: 1 });
    const applied = applyPaytable(space, solved.multipliers);
    const rtp = exactRtp(applied, {
      totalBetMinor: 100,
      targetRtpBps: 9200,
      toleranceBps: 5,
    });

    // The solver's own arithmetic and the independent exact evaluation must
    // agree: if they did not, the tuned paytable and the certified figure
    // would be describing different games.
    expect(rtp.rtpBps).toBeCloseTo(solved.rtpBps, 6);
    expect(rtp.inTolerance).toBe(true);
  });

  it('refuses a shape that pays nothing', () => {
    const space = makeOutcomeSpace([{ id: 'lose', ways: 1n, multiplierX: 0 }], 1n);
    expect(() => solvePaytable({ space, targetRtpBps: 9500, step: 1 })).toThrow(/pays nothing/);
  });

  it('honours a fractional step', () => {
    const solved = solvePaytable({ space: kenoSpace(), targetRtpBps: 9200, step: 0.5 });
    for (const m of solved.multipliers) {
      expect(Number.isInteger(m.multiplierX * 2)).toBe(true);
    }
  });
});
