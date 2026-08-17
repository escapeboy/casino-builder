import { rtpBpsOf, summarize, type Accumulator } from './metrics';

/**
 * The two shapes a certified return can take (ADR-0014).
 *
 * An exact figure is a point. A measured one is an interval, and the difference
 * has to survive being passed around: `analyticRtpBpsFor` used to return a bare
 * number, which is a signature that silently drops an error bar. Everything
 * that decides whether a build passes takes this instead.
 */
export type CertifiedRtp =
  | { readonly basis: 'exact'; readonly rtpBps: number }
  | {
      readonly basis: 'measured';
      readonly rtpBps: number;
      readonly standardErrorBps: number;
      readonly confidenceSigmas: number;
      readonly intervalBps: readonly [number, number];
      readonly rounds: number;
      readonly seed: string;
      readonly roundsRequiredForTolerance: number;
    };

/** Default width of the stated interval, in standard errors. */
export const DEFAULT_CONFIDENCE_SIGMAS = 3;

/**
 * Reads the certified figure back out of a finished report.
 *
 * The market gate uses this rather than recomputing, so the number it checks is
 * *the number in the compliance package* — byte for byte, error bar included.
 * Recomputing would leave room for the gate and the artefact to disagree, which
 * is the one thing a gate over a compliance document must not allow.
 */
export function certifiedFromReport(analytic: {
  readonly rtpBps: number;
  readonly basis: 'exact' | 'measured';
  readonly standardErrorBps?: number;
  readonly confidenceSigmas?: number;
  readonly intervalBps?: readonly [number, number];
  readonly rounds?: number;
  readonly seed?: string;
  readonly roundsRequiredForTolerance?: number;
}): CertifiedRtp {
  if (analytic.basis === 'exact') return { basis: 'exact', rtpBps: analytic.rtpBps };
  return {
    basis: 'measured',
    rtpBps: analytic.rtpBps,
    standardErrorBps: analytic.standardErrorBps ?? Number.POSITIVE_INFINITY,
    confidenceSigmas: analytic.confidenceSigmas ?? DEFAULT_CONFIDENCE_SIGMAS,
    intervalBps: analytic.intervalBps ?? [analytic.rtpBps, analytic.rtpBps],
    rounds: analytic.rounds ?? 0,
    seed: analytic.seed ?? '',
    roundsRequiredForTolerance: analytic.roundsRequiredForTolerance ?? 0,
  };
}

/**
 * Whether a certified return satisfies its tolerance.
 *
 * The two branches are deliberately different tests, not one test with a fudge
 * factor:
 *
 * - **exact** — the point is inside the band. There is no other question to ask.
 * - **measured** — the *whole interval* is inside the band. A game whose
 *   measurement is too noisy to prove compliance fails rather than passing on a
 *   coin flip, which is the only defensible default for a certification
 *   artefact. ADR-0006 measured what the alternative costs: at 10⁸ spins the
 *   tolerance *is* one standard error, and two runs on identical strips differ
 *   by more than the whole band.
 */
export function meetsTolerance(
  certified: CertifiedRtp,
  targetRtpBps: number,
  toleranceBps: number,
): boolean {
  const miss = Math.abs(certified.rtpBps - targetRtpBps);
  if (certified.basis === 'exact') return miss <= toleranceBps;
  return miss + certified.confidenceSigmas * certified.standardErrorBps <= toleranceBps;
}

/**
 * Rounds needed for `toleranceBps` to be a `sigmas`-σ claim (ADR-0006).
 *
 *   rounds = (sigmas · σ / (tolerance / 10000))²
 *
 * where σ is the per-round standard deviation in bet units. Reproduced rather
 * than re-derived: ADR-0009 escaped this formula's *remedy* by computing
 * exactly, but the arithmetic was never wrong, and a game type that cannot
 * compute exactly is back inside it.
 */
export function roundsRequiredForTolerance(
  perRoundSigma: number,
  toleranceBps: number,
  sigmas: number = DEFAULT_CONFIDENCE_SIGMAS,
): number {
  if (toleranceBps <= 0) return Number.POSITIVE_INFINITY;
  return ((sigmas * perRoundSigma) / (toleranceBps / 10000)) ** 2;
}

/**
 * Turns a simulation accumulator into a certified measured return.
 *
 * The standard error is derived from the volatility index the metrics already
 * carry, on the same `VI / 1.96` convention ADR-0006 uses, so the figure here
 * and the figure in that ADR's table mean the same thing.
 */
export function measuredRtp(input: {
  readonly accumulator: Accumulator;
  readonly totalBetMinor: number;
  readonly seed: string;
  readonly toleranceBps: number;
  readonly confidenceSigmas?: number;
}): CertifiedRtp {
  const { accumulator, totalBetMinor, seed, toleranceBps } = input;
  const sigmas = input.confidenceSigmas ?? DEFAULT_CONFIDENCE_SIGMAS;

  const metrics = summarize(accumulator, totalBetMinor);
  const rounds = Number(accumulator.rounds);
  const rtpBps = rtpBpsOf(accumulator);

  const perRoundSigma = metrics.volatilityIndex / 1.96;
  const standardErrorBps =
    rounds > 1 ? (perRoundSigma / Math.sqrt(rounds)) * 10000 : Number.POSITIVE_INFINITY;
  const halfWidth = sigmas * standardErrorBps;

  return {
    basis: 'measured',
    rtpBps,
    standardErrorBps,
    confidenceSigmas: sigmas,
    intervalBps: [rtpBps - halfWidth, rtpBps + halfWidth],
    rounds,
    seed,
    roundsRequiredForTolerance: roundsRequiredForTolerance(perRoundSigma, toleranceBps, sigmas),
  };
}
