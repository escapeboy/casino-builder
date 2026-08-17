/**
 * A finite outcome space with exactly known probabilities.
 *
 * This is the shared machinery behind every game whose randomness is *stated*
 * rather than emergent: keno, roulette, dice, a prize wheel. In all of them the
 * probability of each outcome falls out of combinatorics the game itself fixes
 * — 37 pockets, C(80,20) draws, 6^n dice faces — and the design surface is the
 * **paytable**, not the distribution.
 *
 * That is the mirror image of a reel slot, where the strips are the design
 * surface and the payout distribution is an emergent property to be decomposed
 * (ADR-0009). It is also why these games are *cheaper* than a slot rather than
 * harder: there is nothing to search for, only a sum to take and a paytable to
 * solve.
 */

/**
 * One outcome, weighted by how many elementary events produce it.
 *
 * `ways` is a count rather than a probability, and a `bigint` rather than a
 * number, because a combinatorial space overflows exact double integers long
 * before it becomes an unreasonable game: keno's C(80,20) is about 3.5e18 and
 * 2^53 is about 9.0e15. Summing float probabilities would also leave the total
 * a hair off 1, and then every RTP would carry that error with no way to tell
 * it from a real one.
 */
export interface WeightedOutcome {
  readonly id: string;
  readonly ways: bigint;
  /** Payout as a multiple of the total bet. Zero for a losing outcome. */
  readonly multiplierX: number;
}

export interface OutcomeSpace {
  readonly outcomes: readonly WeightedOutcome[];
  readonly totalWays: bigint;
}

/**
 * Multipliers are accumulated as integers scaled by this factor.
 *
 * Fixing the granularity keeps an expectation over this space an exact integer
 * sum, so the only inexact operation is the single division at the end. A
 * multiplier finer than 1e-6 of a bet is not representable — that is 0.01 bps
 * of RTP at a 1x payout, four orders of magnitude below the tightest tolerance
 * any brief has used.
 */
export const PAYOUT_SCALE = 1_000_000;

/**
 * Builds an outcome space, checking the thing that cannot be checked later.
 *
 * `totalWays` is passed in rather than summed, and then verified against the
 * sum. An enumerator that drops an outcome would otherwise produce a perfectly
 * well-formed space whose probabilities silently renormalise over what is left
 * — an RTP that is exactly right about the wrong game. Making the enumerator
 * state its own denominator turns that into a loud failure.
 */
export function makeOutcomeSpace(
  outcomes: readonly WeightedOutcome[],
  totalWays: bigint,
): OutcomeSpace {
  if (outcomes.length === 0) throw new Error('an outcome space needs at least one outcome');
  if (totalWays <= 0n) throw new Error(`totalWays must be positive, got ${String(totalWays)}`);

  let sum = 0n;
  const seen = new Set<string>();
  for (const outcome of outcomes) {
    if (outcome.ways < 0n) {
      throw new Error(`outcome "${outcome.id}" has negative ways ${String(outcome.ways)}`);
    }
    if (seen.has(outcome.id)) throw new Error(`duplicate outcome id "${outcome.id}"`);
    seen.add(outcome.id);
    sum += outcome.ways;
  }

  if (sum !== totalWays) {
    throw new Error(
      `outcomes account for ${String(sum)} of ${String(totalWays)} ways: ` +
        `${String(totalWays - sum)} unaccounted for`,
    );
  }

  return { outcomes, totalWays };
}

/* -------------------------------------------------------------- combinatorics */

const binomialCache = new Map<string, bigint>();

/** `C(n, k)` in exact integers. Memoised: enumerators call it in tight loops. */
export function binomial(n: number, k: number): bigint {
  if (k < 0 || k > n || n < 0) return 0n;
  const key = `${String(n)}:${String(k)}`;
  const cached = binomialCache.get(key);
  if (cached !== undefined) return cached;

  // Multiply-then-divide in the order that keeps every intermediate an integer:
  // C(n, i) is always whole, so dividing at each step never truncates.
  const upper = Math.min(k, n - k);
  let result = 1n;
  for (let i = 0; i < upper; i++) {
    result = (result * BigInt(n - i)) / BigInt(i + 1);
  }
  binomialCache.set(key, result);
  return result;
}

/**
 * The hypergeometric ways table: drawing `draws` from `population`, how many
 * ways yield exactly `h` of the `picked` marked items, for every reachable `h`.
 *
 * This is keno's whole probability model. Returned as counts over `C(population,
 * draws)` rather than as probabilities, so the caller can hand it straight to
 * `makeOutcomeSpace` and have the denominator checked.
 */
export function hypergeometricWays(
  population: number,
  picked: number,
  draws: number,
): { readonly ways: readonly bigint[]; readonly totalWays: bigint } {
  if (picked > population || draws > population) {
    throw new Error(
      `cannot pick ${String(picked)} and draw ${String(draws)} from a population of ${String(population)}`,
    );
  }

  const maxHits = Math.min(picked, draws);
  const ways: bigint[] = [];
  for (let hits = 0; hits <= maxHits; hits++) {
    ways.push(binomial(picked, hits) * binomial(population - picked, draws - hits));
  }
  return { ways, totalWays: binomial(population, draws) };
}
