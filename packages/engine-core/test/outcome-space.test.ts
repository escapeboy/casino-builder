import { describe, expect, it } from 'vitest';
import {
  binomial,
  hypergeometricWays,
  makeOutcomeSpace,
  type WeightedOutcome,
} from '../src/outcome-space';

describe('combinatorics', () => {
  it('computes C(80,20) exactly, past what a double can hold', () => {
    // The number keno actually needs. It is 3.5e18 — two and a half orders of
    // magnitude past 2^53, so a float implementation would be quietly wrong
    // here rather than obviously wrong.
    expect(binomial(80, 20)).toBe(3535316142212174320n);
    expect(Number(binomial(80, 20)) > Number.MAX_SAFE_INTEGER).toBe(true);
  });

  it('agrees with Pascal identity across a range', () => {
    for (let n = 1; n <= 40; n++) {
      for (let k = 1; k < n; k++) {
        expect(binomial(n, k)).toBe(binomial(n - 1, k - 1) + binomial(n - 1, k));
      }
    }
  });

  it('returns zero outside the triangle', () => {
    expect(binomial(5, 6)).toBe(0n);
    expect(binomial(5, -1)).toBe(0n);
  });

  it('partitions the draw space exactly', () => {
    const { ways, totalWays } = hypergeometricWays(80, 20, 20);
    expect(ways.reduce((a, b) => a + b, 0n)).toBe(totalWays);
    expect(totalWays).toBe(binomial(80, 20));
    expect(ways.length).toBe(21);
  });
});

describe('outcome space construction', () => {
  const outcomes: WeightedOutcome[] = [
    { id: 'lose', ways: 36n, multiplierX: 0 },
    { id: 'win', ways: 1n, multiplierX: 36 },
  ];

  it('accepts a space that accounts for every way', () => {
    expect(makeOutcomeSpace(outcomes, 37n).totalWays).toBe(37n);
  });

  /**
   * The failure this check exists for: an enumerator that drops an outcome
   * still produces a well-formed space, and its RTP is then exactly right
   * about a game nobody is shipping. Requiring the denominator to be stated
   * separately is what turns a silent renormalisation into a throw.
   */
  it('rejects a space with an unaccounted outcome', () => {
    expect(() => makeOutcomeSpace(outcomes, 38n)).toThrow(/1 unaccounted/);
  });

  it('rejects duplicate ids', () => {
    expect(() => makeOutcomeSpace([outcomes[0]!, outcomes[0]!], 72n)).toThrow(
      /duplicate outcome id/,
    );
  });
});
