/**
 * Streaming accumulators for a simulation run.
 *
 * Everything that grows without bound is a `bigint` (constitution #8): at 10^8
 * rounds the sum of squared wins reaches ~10^19, comfortably past the 2^53 where
 * a double stops being able to count. Bucket counts stay `number` — they are
 * bounded by the round count, which is not.
 */

/** Upper bounds, as multiples of the total bet. Bucket 0 is exactly zero. */
export const WIN_BUCKET_BOUNDS: readonly number[] = [
  0,
  0.5,
  1,
  2,
  3,
  5,
  10,
  20,
  50,
  100,
  250,
  500,
  1000,
  Number.POSITIVE_INFINITY,
];

export const WIN_BUCKET_LABELS: readonly string[] = [
  '0',
  '(0, 0.5x]',
  '(0.5x, 1x]',
  '(1x, 2x]',
  '(2x, 3x]',
  '(3x, 5x]',
  '(5x, 10x]',
  '(10x, 20x]',
  '(20x, 50x]',
  '(50x, 100x]',
  '(100x, 250x]',
  '(250x, 500x]',
  '(500x, 1000x]',
  '(1000x, inf)',
];

export interface Accumulator {
  rounds: bigint;
  totalBet: bigint;
  totalWin: bigint;
  /** Sum of win^2 in minor units squared — the variance input. */
  sumWinSq: bigint;
  hits: bigint;
  featureRounds: bigint;
  featureSpins: bigint;
  cappedRounds: bigint;
  /** Largest single-round win seen, in minor units. */
  maxWin: number;
  histogram: number[];
}

export function createAccumulator(): Accumulator {
  return {
    rounds: 0n,
    totalBet: 0n,
    totalWin: 0n,
    sumWinSq: 0n,
    hits: 0n,
    featureRounds: 0n,
    featureSpins: 0n,
    cappedRounds: 0n,
    maxWin: 0,
    histogram: new Array<number>(WIN_BUCKET_LABELS.length).fill(0),
  };
}

export function bucketFor(win: number, bet: number): number {
  if (win <= 0) return 0;
  const multiple = win / bet;
  for (let i = 1; i < WIN_BUCKET_BOUNDS.length; i++) {
    if (multiple <= (WIN_BUCKET_BOUNDS[i] ?? Number.POSITIVE_INFINITY)) return i;
  }
  return WIN_BUCKET_BOUNDS.length - 1;
}

/** Merges `source` into `target`. Associative and commutative, so shard order cannot matter. */
export function mergeAccumulators(target: Accumulator, source: Accumulator): Accumulator {
  target.rounds += source.rounds;
  target.totalBet += source.totalBet;
  target.totalWin += source.totalWin;
  target.sumWinSq += source.sumWinSq;
  target.hits += source.hits;
  target.featureRounds += source.featureRounds;
  target.featureSpins += source.featureSpins;
  target.cappedRounds += source.cappedRounds;
  target.maxWin = Math.max(target.maxWin, source.maxWin);
  for (let i = 0; i < target.histogram.length; i++) {
    target.histogram[i] = (target.histogram[i] ?? 0) + (source.histogram[i] ?? 0);
  }
  return target;
}

export interface WinBucket {
  readonly label: string;
  readonly count: number;
  readonly share: number;
}

export interface SimulationMetrics {
  readonly rounds: number;
  readonly totalBetMinor: string;
  readonly totalWinMinor: string;
  /** Return to player in basis points of 1% (9650 = 96.50%). Fractional. */
  readonly rtpBps: number;
  readonly hitRate: number;
  /** `1 in N` rounds trigger the feature. `null` when the game has no feature. */
  readonly featureFrequency: number | null;
  readonly featureSpinsPerTrigger: number | null;
  /** Largest single-round win as a multiple of the total bet. */
  readonly maxWinX: number;
  readonly cappedRounds: number;
  /**
   * 1.96 x the per-round standard deviation of return, in bet units — the
   * half-width of a 95% interval for one round's return. Higher = swingier.
   */
  readonly volatilityIndex: number;
  readonly winDistribution: readonly WinBucket[];
}

/**
 * Exact tolerance check, done entirely in integers.
 *
 * `|win/bet - target/10000| <= tolerance/10000` rearranged to
 * `|win*10000 - target*bet| <= tolerance*bet`, so the pass/fail path never
 * touches a float (ADR-0003).
 */
export function withinTolerance(
  totalWin: bigint,
  totalBet: bigint,
  targetBps: number,
  toleranceBps: number,
): boolean {
  if (totalBet === 0n) return false;
  const delta = totalWin * 10000n - BigInt(targetBps) * totalBet;
  const bound = BigInt(toleranceBps) * totalBet;
  return delta <= bound && -delta <= bound;
}

export const MIN_VERIFY_SPINS = 100_000_000;
export const MAX_VERIFY_SPINS = 1_000_000_000;

/**
 * How many rounds are needed for `± toleranceBps` to be a real claim rather
 * than a restatement of the sampling noise (ADR-0006).
 *
 * `σ_mean = σ / √N`, so requiring `sigmas × σ_mean ≤ tolerance` gives
 * `N ≥ (sigmas × σ / tolerance)²`. At volatility index 10, ±0.05% needs ~9×10⁸
 * rounds to be a 3σ statement; at 10⁸ it is a 0.98σ statement — i.e. noise.
 */
export function requiredSpinsFor(
  volatilityIndex: number,
  toleranceBps: number,
  sigmas = 3,
): number {
  const sigma = volatilityIndex / 1.96;
  const tolerance = toleranceBps / 10000;
  if (sigma <= 0 || tolerance <= 0) return MIN_VERIFY_SPINS;
  const required = Math.pow((sigmas * sigma) / tolerance, 2);
  return Math.min(MAX_VERIFY_SPINS, Math.max(MIN_VERIFY_SPINS, Math.ceil(required)));
}

/** Measured RTP in basis points. Fractional — for reporting, never for the gate. */
export function rtpBpsOf(acc: Accumulator): number {
  if (acc.totalBet === 0n) return 0;
  // Scale by 10^6 in bigint first so the double sees a small, precise number.
  return Number((acc.totalWin * 1000000n) / acc.totalBet) / 100;
}

/**
 * The same return, without the 0.01 bps grain `rtpBpsOf` truncates to.
 *
 * That grain is irrelevant to a *reported* figure — it is a thousand times
 * finer than any error bar — but it is not irrelevant to the **difference**
 * between two figures. Two independent eight-million-round samples of a
 * cascading game agreed to 0.004 bps, and through `rtpBpsOf` that difference
 * truncated away to exactly zero: a compliance document reporting `deltaBps: 0`
 * and `sigmas: 0` reads as a check that does nothing, when what actually
 * happened was agreement far tighter than the grain could express.
 *
 * Both totals sit well below 2^53 even for a 10^9-round sweep, so converting
 * each side separately is exact and the division is correctly rounded.
 */
export function rtpBpsPreciseOf(acc: Accumulator): number {
  if (acc.totalBet === 0n) return 0;
  return (Number(acc.totalWin) / Number(acc.totalBet)) * 10000;
}

export function summarize(acc: Accumulator, totalBetPerRound: number): SimulationMetrics {
  const rounds = Number(acc.rounds);
  const n = acc.rounds;

  let volatilityIndex = 0;
  if (n > 1n) {
    // variance = (n*sum(w^2) - sum(w)^2) / n^2, then converted to bet units.
    const numerator = n * acc.sumWinSq - acc.totalWin * acc.totalWin;
    const denominator = n * n;
    const varianceMinorSq = Number(numerator) / Number(denominator);
    const varianceBetUnits = varianceMinorSq / (totalBetPerRound * totalBetPerRound);
    volatilityIndex = 1.96 * Math.sqrt(Math.max(0, varianceBetUnits));
  }

  const featureRounds = Number(acc.featureRounds);

  return {
    rounds,
    totalBetMinor: acc.totalBet.toString(),
    totalWinMinor: acc.totalWin.toString(),
    rtpBps: rtpBpsOf(acc),
    hitRate: rounds === 0 ? 0 : Number(acc.hits) / rounds,
    featureFrequency: featureRounds === 0 ? null : rounds / featureRounds,
    featureSpinsPerTrigger: featureRounds === 0 ? null : Number(acc.featureSpins) / featureRounds,
    maxWinX: acc.maxWin / totalBetPerRound,
    cappedRounds: Number(acc.cappedRounds),
    volatilityIndex,
    winDistribution: acc.histogram.map((count, i) => ({
      label: WIN_BUCKET_LABELS[i] ?? '?',
      count,
      share: rounds === 0 ? 0 : count / rounds,
    })),
  };
}
