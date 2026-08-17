import { getInstantWinRtpConfig, totalBetMinor, type InstantWinSpec } from '@slotforge/spec';

export interface InstantWinRtp {
  readonly method: 'exact-weights';
  readonly rtpBps: number;
  readonly deltaBps: number;
  readonly inTolerance: boolean;
  readonly expectedWinMinor: number;
  readonly totalBetMinor: number;
  /** Probability of any paying outcome. */
  readonly hitRate: number;
  readonly topPrizeX: number;
  readonly topPrizeOneIn: number;
  /** Always false: no prize can exceed the cap, so the cap never clips a card. */
  readonly excludesMaxWinCap: boolean;
}

/**
 * Exact RTP for a scratch card.
 *
 * There is nothing to estimate and nothing to tune. The payout distribution is
 * the weight table, so the return is `Σ p·multiplier` — one pass over the
 * prizes, in closed form. A reel slot needs the whole analytic decomposition of
 * ADR-0009 to reach the same kind of answer, because there the distribution is
 * an emergent property of the strips rather than something the spec states.
 *
 * A consequence worth stating: the tuner does not apply here. Hitting a target
 * return is solving one linear equation for the losing weight, not searching.
 */
export function instantWinRtp(spec: InstantWinSpec, rtpConfigId: string): InstantWinRtp {
  const config = getInstantWinRtpConfig(spec, rtpConfigId);
  const bet = totalBetMinor(spec);
  const byId = new Map(spec.prizes.map((p) => [p.id, p]));

  let expected = 0;
  let hitWeight = 0;
  let topX = 0;
  let topWeight = 0;

  for (const { prizeId, weight } of config.weights) {
    const prize = byId.get(prizeId);
    if (!prize) throw new Error(`config "${config.id}" weights unknown prize "${prizeId}"`);
    expected += weight * prize.multiplierX;
    if (prize.multiplierX > 0) hitWeight += weight;
    if (prize.multiplierX > topX) {
      topX = prize.multiplierX;
      topWeight = weight;
    }
  }

  const rtp = expected / config.weightTotal;
  const rtpBps = rtp * 10000;
  const deltaBps = rtpBps - config.targetRtpBps;

  return {
    method: 'exact-weights',
    rtpBps,
    deltaBps,
    inTolerance: Math.abs(deltaBps) <= config.toleranceBps,
    expectedWinMinor: rtp * bet,
    totalBetMinor: bet,
    hitRate: hitWeight / config.weightTotal,
    topPrizeX: topX,
    topPrizeOneIn: topWeight > 0 ? config.weightTotal / topWeight : Number.POSITIVE_INFINITY,
    excludesMaxWinCap: false,
  };
}

/**
 * The losing weight that lands a config exactly on its target return.
 *
 * Solving rather than searching: with the paying weights fixed, RTP is linear
 * in the total, so `weightTotal = Σ(w·m) / target` and the remainder is the
 * losing weight. Rounding to an integer leaves at most a fraction of a basis
 * point, which `instantWinRtp` then reports honestly rather than assuming.
 */
export function solveLosingWeight(
  paying: readonly { readonly weight: number; readonly multiplierX: number }[],
  targetRtpBps: number,
): { readonly weightTotal: number; readonly losingWeight: number } {
  const payingWeight = paying.reduce((n, p) => n + p.weight, 0);
  const expected = paying.reduce((n, p) => n + p.weight * p.multiplierX, 0);
  const weightTotal = Math.round((expected * 10000) / targetRtpBps);
  return { weightTotal, losingWeight: weightTotal - payingWeight };
}
