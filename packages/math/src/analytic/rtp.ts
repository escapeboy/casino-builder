import { compileGame, type CompiledGame } from '@slotforge/engine-core';
import { getRtpConfig, type ReelSlotSpec } from '@slotforge/spec';
import { gridCountDistribution } from './distributions';
import { expectedPatternWin } from './lines';

export interface AnalyticRtp {
  /** Expected return in basis points of 1%. Exact, given the caveat below. */
  readonly rtpBps: number;
  readonly expectedWinMinor: number;
  readonly totalBetMinor: number;

  readonly baseSpin: {
    readonly patternWin: number;
    readonly totalPayWin: number;
  };
  readonly feature: {
    readonly triggerProbability: number;
    readonly expectedSpins: number;
    readonly expectedWinPerSpin: number;
    readonly expectedWin: number;
  } | null;

  /**
   * Always true. The max-win cap needs the full win distribution, not its mean,
   * so it is the one term that does not decompose. The simulator is the
   * cross-check that its contribution is negligible — on `classic-5x3` the cap
   * fired 0 times in 946M rounds.
   */
  readonly capExcluded: true;
}

/** Expected total-bet pays (scatters) for one spin on the given strips. */
function expectedTotalPayWin(g: CompiledGame, strips: readonly Int16Array[]): number {
  let expected = 0;
  const stride = g.payoutStride;

  for (const symbol of g.totalPaySymbols) {
    const dist = gridCountDistribution(g, strips, symbol);
    for (let count = 0; count < dist.length; count++) {
      const p = dist[count] ?? 0;
      if (p === 0) continue;
      // Mirrors `evaluateTotalPays`: clamp to the reel count, then take the best
      // award at or below it.
      const clamped = Math.min(count, g.cols);
      let coins = 0;
      for (let c = clamped; c >= 0; c--) {
        const value = g.payouts[symbol * stride + c] ?? 0;
        if (value > 0) {
          coins = value;
          break;
        }
      }
      expected += p * coins * g.totalBet;
    }
  }
  return expected;
}

/**
 * Expected number of free spins played, including retriggers.
 *
 * A finite chain over `(remaining, awarded)`, bounded by `maxTotalSpins`:
 *
 *   f(0, a) = 0
 *   f(r, a) = 1 + Σ_k q_k · f(r − 1 + g, a + g),   g = min(award_k, maxTotal − a)
 *
 * Solved by iterating `remaining` upwards, since `f(r, ·)` only ever depends on
 * states with strictly fewer remaining spins (`g ≤ maxTotal − a`, and awarding
 * `g` raises `awarded` by the same amount, so the pair strictly decreases in
 * `maxTotal − awarded + remaining`... which is why the table is filled in order
 * of that quantity).
 */
function expectedFeatureSpins(
  g: CompiledGame,
  triggerDist: Float64Array,
  initialAward: number,
): number {
  const feature = g.feature;
  if (!feature || initialAward <= 0) return 0;

  const maxTotal = feature.maxTotalSpins;
  const grantFor = (count: number): number => {
    if (!feature.retriggerEnabled || count < feature.retriggerMinCount) return 0;
    const clamped = Math.min(count, g.cols);
    for (let c = clamped; c >= 0; c--) {
      const award = feature.retriggerAwards[c] ?? 0;
      if (award > 0) return award;
    }
    return 0;
  };

  // f[awarded][remaining]
  const f: Float64Array[] = Array.from(
    { length: maxTotal + 1 },
    () => new Float64Array(maxTotal + 2),
  );

  // Fill by increasing "budget" = remaining + (maxTotal - awarded): every
  // transition strictly decreases it, so this ordering is well-founded.
  for (let budget = 0; budget <= 2 * maxTotal + 1; budget++) {
    for (let awarded = 0; awarded <= maxTotal; awarded++) {
      const remaining = budget - (maxTotal - awarded);
      if (remaining < 1 || remaining > maxTotal + 1) continue;

      let value = 1;
      for (let count = 0; count < triggerDist.length; count++) {
        const q = triggerDist[count] ?? 0;
        if (q === 0) continue;
        const granted = Math.min(grantFor(count), maxTotal - awarded);
        const nextRemaining = remaining - 1 + granted;
        const nextAwarded = awarded + granted;
        if (nextRemaining <= 0) continue;
        value += q * (f[nextAwarded]?.[Math.min(nextRemaining, maxTotal + 1)] ?? 0);
      }
      const row = f[awarded];
      if (row) row[remaining] = value;
    }
  }

  return f[Math.min(initialAward, maxTotal)]?.[Math.min(initialAward, maxTotal + 1)] ?? 0;
}

/**
 * Exact RTP for a compiled game.
 *
 * Pure: no seeds, no sampling, no iteration count. The same spec always yields
 * the same number, which is the entire point — it replaces a sampler, so it must
 * not smuggle one in.
 */
export function analyticRtp(g: CompiledGame): AnalyticRtp {
  // The decomposition rests on reels being independent columns, and on a round
  // being a fixed number of independent spins. Both mechanics below break one
  // of those, so every figure past this point would be a confident, exact
  // answer about a game nobody is shipping. Refusing is the only safe
  // behaviour: a silently wrong RTP in a compliance package is worse than a
  // build that will not start (ADR-0014).
  if (g.cascade) {
    throw new Error(
      `"${g.spec.id}" cascades, so its return cannot be decomposed: the second grid depends on ` +
        'the whole first one. Use the measured method (ADR-0014) instead.',
    );
  }
  if (g.payMode === 'cluster') {
    throw new Error(
      `"${g.spec.id}" pays clusters, so its return cannot be decomposed: a cluster is a connected ` +
        'region of the whole grid and adjacency crosses columns. Use the measured method (ADR-0014).',
    );
  }
  if (g.holdAndSpin) {
    throw new Error(
      `"${g.spec.id}" holds and spins, so its return cannot be decomposed: locked cells carry ` +
        'state across respins. Use the measured method (ADR-0014) instead.',
    );
  }

  const basePattern = expectedPatternWin(g, g.baseStrips);
  const baseTotalPay = expectedTotalPayWin(g, g.baseStrips);
  let expectedWin = basePattern + baseTotalPay;

  let featureSummary: AnalyticRtp['feature'] = null;
  const feature = g.feature;

  if (feature) {
    const baseTrigger = gridCountDistribution(g, g.baseStrips, feature.triggerSymbol);
    const featureTrigger = gridCountDistribution(g, g.featureStrips, feature.triggerSymbol);

    // One free spin, on the feature strips, with the multiplier applied.
    const perSpin =
      (expectedPatternWin(g, g.featureStrips) + expectedTotalPayWin(g, g.featureStrips)) *
      feature.winMultiplier;

    // Wald's identity: the number of spins is a stopping time (whether the
    // feature continues after spin i depends only on spins 1..i) and the spins
    // are i.i.d., so E[sum] = E[N]·E[win] exactly — even though the spin count
    // and the per-spin win are correlated through the scatter count.
    let triggerProbability = 0;
    let expectedSpins = 0;
    for (let count = 0; count < baseTrigger.length; count++) {
      const p = baseTrigger[count] ?? 0;
      if (p === 0 || count < feature.minTrigger) continue;
      const clamped = Math.min(count, g.cols);
      let award = 0;
      for (let c = clamped; c >= 0; c--) {
        const value = feature.awards[c] ?? 0;
        if (value > 0) {
          award = value;
          break;
        }
      }
      if (award <= 0) continue;
      triggerProbability += p;
      expectedSpins +=
        p * expectedFeatureSpins(g, featureTrigger, Math.min(award, feature.maxTotalSpins));
    }

    const featureWin = expectedSpins * perSpin;
    expectedWin += featureWin;
    featureSummary = {
      triggerProbability,
      expectedSpins,
      expectedWinPerSpin: perSpin,
      expectedWin: featureWin,
    };
  }

  return {
    rtpBps: (expectedWin / g.totalBet) * 10000,
    expectedWinMinor: expectedWin,
    totalBetMinor: g.totalBet,
    baseSpin: { patternWin: basePattern, totalPayWin: baseTotalPay },
    feature: featureSummary,
    capExcluded: true,
  };
}

/** Convenience wrapper that compiles the spec for you. */
export function analyticRtpForSpec(spec: ReelSlotSpec, rtpConfigId: string): AnalyticRtp {
  getRtpConfig(spec, rtpConfigId); // fail fast with a good message
  return analyticRtp(compileGame(spec, rtpConfigId));
}
