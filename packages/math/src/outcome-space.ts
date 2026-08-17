/**
 * Analysis of an enumerated outcome space: its exact return, and the paytable
 * that lands a target one.
 *
 * The space itself is built in `@slotforge/engine-core`, because the engine has
 * to sample from it to play a round. What lives here is everything the engine
 * does *not* need: the certified figure and the solver that produced the
 * paytable behind it.
 */
import { PAYOUT_SCALE, makeOutcomeSpace, type OutcomeSpace } from '@slotforge/engine-core';

export interface OutcomeSpaceRtp {
  readonly method: 'exact-enumeration';
  readonly rtpBps: number;
  readonly deltaBps: number;
  readonly inTolerance: boolean;
  readonly expectedWinMinor: number;
  readonly totalBetMinor: number;
  /** Probability of any paying outcome. */
  readonly hitRate: number;
  readonly topPrizeX: number;
  readonly topPrizeOneIn: number;
  /** Number of distinct outcomes the space enumerates. */
  readonly outcomeCount: number;
}

/**
 * Exact RTP over an enumerated space: `Σ p·multiplier`, in one pass.
 *
 * The expectation is accumulated entirely in `bigint`, so nothing is lost while
 * summing. The single division at the end is a double, which carries a relative
 * error near 1e-16 — about 1e-12 bps on a 9600 bps return, and therefore not a
 * number anyone needs to reason about against a tolerance measured in whole
 * basis points.
 */
export function exactRtp(
  space: OutcomeSpace,
  options: {
    readonly totalBetMinor: number;
    readonly targetRtpBps: number;
    readonly toleranceBps: number;
  },
): OutcomeSpaceRtp {
  let scaledExpectation = 0n;
  let hitWays = 0n;
  let topX = 0;
  let topWays = 0n;

  for (const outcome of space.outcomes) {
    const scaled = BigInt(Math.round(outcome.multiplierX * PAYOUT_SCALE));
    scaledExpectation += outcome.ways * scaled;
    if (outcome.multiplierX > 0) hitWays += outcome.ways;
    if (outcome.multiplierX > topX) {
      topX = outcome.multiplierX;
      topWays = outcome.ways;
    } else if (outcome.multiplierX === topX && topX > 0) {
      topWays += outcome.ways;
    }
  }

  const total = Number(space.totalWays);
  const rtp = Number(scaledExpectation) / PAYOUT_SCALE / total;
  const rtpBps = rtp * 10000;
  const deltaBps = rtpBps - options.targetRtpBps;

  return {
    method: 'exact-enumeration',
    rtpBps,
    deltaBps,
    inTolerance: Math.abs(deltaBps) <= options.toleranceBps,
    expectedWinMinor: rtp * options.totalBetMinor,
    totalBetMinor: options.totalBetMinor,
    hitRate: Number(hitWays) / total,
    topPrizeX: topX,
    topPrizeOneIn: topWays > 0n ? total / Number(topWays) : Number.POSITIVE_INFINITY,
    outcomeCount: space.outcomes.length,
  };
}

/** Probability of a single outcome, as a double. Convenience for reporting. */
export function probabilityOf(space: OutcomeSpace, outcomeId: string): number {
  const outcome = space.outcomes.find((o) => o.id === outcomeId);
  if (!outcome) throw new Error(`no outcome "${outcomeId}" in this space`);
  return Number(outcome.ways) / Number(space.totalWays);
}

export interface PaytableSolveInput {
  /** The space, with `multiplierX` read as the *relative shape* of the paytable. */
  readonly space: OutcomeSpace;
  readonly targetRtpBps: number;
  /**
   * Payout granularity. Paytables are published to players, so the solved
   * multipliers must be numbers a player would recognise — `2`, `12.5` — not
   * `11.83274`. Every solved multiplier is an integer number of these steps.
   */
  readonly step: number;
  /** Bound on the repair loop. Default 10000. */
  readonly maxIterations?: number;
}

export interface PaytableSolution {
  /** The real factor the shape was scaled by before rounding. */
  readonly scale: number;
  readonly multipliers: readonly { readonly id: string; readonly multiplierX: number }[];
  readonly rtpBps: number;
  readonly deltaBps: number;
  readonly iterations: number;
  /**
   * The smallest RTP change any single step can make, in bps.
   *
   * This is the resolution floor of the whole exercise: no paytable on this
   * space can be tuned finer than one step on its rarest paying outcome. A
   * tolerance below this figure is unsatisfiable by construction, and stating
   * it here is what lets a caller say so instead of looping forever.
   */
  readonly resolutionBps: number;
}

/**
 * Solves a paytable onto a target return.
 *
 * A brief states the *shape* of the paytable — that five hits pay ten times
 * what three hits pay — and this finds the scale that lands the declared RTP.
 * Two stages, because the first alone is not enough:
 *
 * 1. **Scale.** RTP is linear in the multipliers, so the exact factor is
 *    `target / current`. If payouts could be real numbers this would be the
 *    whole answer.
 * 2. **Repair.** They cannot: a published paytable pays in recognisable steps.
 *    Rounding to the step moves the return off target by an amount nobody
 *    controls, so a bounded greedy pass nudges individual entries by one step
 *    each, always taking the move that most reduces the miss.
 *
 * The greedy pass is not an approximation of something better. Each move
 * changes RTP by exactly `step · p · 10000` bps, so the reachable returns form
 * a lattice and the search is over which lattice point is nearest — it stops
 * when no single step improves, which for a lattice this fine is at or within
 * one step of the optimum.
 */
export function solvePaytable(input: PaytableSolveInput): PaytableSolution {
  const { space, targetRtpBps, step } = input;
  if (step <= 0) throw new Error(`paytable step must be positive, got ${String(step)}`);

  const total = Number(space.totalWays);
  const paying = space.outcomes.filter((o) => o.multiplierX > 0);
  if (paying.length === 0) throw new Error('the paytable shape pays nothing at all');

  const shapeRtpBps =
    space.outcomes.reduce((sum, o) => sum + (Number(o.ways) / total) * o.multiplierX, 0) * 10000;
  const scale = targetRtpBps / shapeRtpBps;

  // Every paying outcome keeps at least one step: scaling a small multiplier to
  // zero would silently delete a prize the brief asked for, turning a paytable
  // the designer wrote into one they did not.
  const current = new Map<string, number>();
  for (const outcome of paying) {
    const steps = Math.max(1, Math.round((outcome.multiplierX * scale) / step));
    current.set(outcome.id, steps);
  }

  const probability = new Map<string, number>();
  for (const outcome of paying) probability.set(outcome.id, Number(outcome.ways) / total);

  const rtpBpsNow = (): number => {
    let sum = 0;
    for (const [id, steps] of current) sum += (probability.get(id) ?? 0) * steps * step;
    return sum * 10000;
  };

  const maxIterations = input.maxIterations ?? 10000;
  let iterations = 0;
  let delta = rtpBpsNow() - targetRtpBps;

  while (Math.abs(delta) > 0 && iterations < maxIterations) {
    let best: { id: string; direction: 1 | -1; delta: number } | null = null;

    for (const outcome of paying) {
      const steps = current.get(outcome.id);
      const p = probability.get(outcome.id);
      if (steps === undefined || p === undefined) continue;
      const move = p * step * 10000;

      for (const direction of [1, -1] as const) {
        if (direction === -1 && steps <= 1) continue;
        const candidate = delta + direction * move;
        if (Math.abs(candidate) < Math.abs(best?.delta ?? delta)) {
          best = { id: outcome.id, direction, delta: candidate };
        }
      }
    }

    if (!best) break;
    current.set(best.id, (current.get(best.id) ?? 1) + best.direction);
    delta = best.delta;
    iterations++;
  }

  const multipliers = space.outcomes.map((outcome) => ({
    id: outcome.id,
    multiplierX: (current.get(outcome.id) ?? 0) * step,
  }));

  const rarest = Math.min(...paying.map((o) => Number(o.ways) / total));

  return {
    scale,
    multipliers,
    rtpBps: rtpBpsNow(),
    deltaBps: delta,
    iterations,
    resolutionBps: rarest * step * 10000,
  };
}

/** Re-labels a space with solved multipliers, keeping the ways untouched. */
export function applyPaytable(
  space: OutcomeSpace,
  multipliers: readonly { readonly id: string; readonly multiplierX: number }[],
): OutcomeSpace {
  const byId = new Map(multipliers.map((m) => [m.id, m.multiplierX]));
  return makeOutcomeSpace(
    space.outcomes.map((outcome) => ({
      ...outcome,
      multiplierX: byId.get(outcome.id) ?? outcome.multiplierX,
    })),
    space.totalWays,
  );
}
