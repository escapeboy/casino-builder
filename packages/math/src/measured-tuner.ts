import { getRtpConfig, type PaytableEntry, type ReelSlotSpec } from '@slotforge/spec';
import { rtpBpsOf } from './metrics';
import { simulate } from './worker/pool';

export interface MeasuredTuneResult {
  readonly ok: boolean;
  readonly spec: ReelSlotSpec;
  readonly rtpConfigId: string;
  /** The paytable scale that was applied. 1 means the brief was already right. */
  readonly scale: number;
  /** Measured return on the *tuning* seed. Not the certified figure. */
  readonly tuningRtpBps: number;
  readonly targetBps: number;
  readonly iterations: number;
  readonly tuningSeed: string;
}

/**
 * Tunes a measured slot — cascading or hold-and-spin — by scaling its payouts.
 *
 * Neither mechanic can be decomposed, so the exact tuner of ADR-0009 refuses
 * both and this takes their place. Three things about it are deliberate:
 *
 * **It scales the payouts, not the strips.** The exact tuner moves single strip
 * cells because it can evaluate a move in microseconds. Here every evaluation
 * costs a simulation, so a search over a *one-dimensional*, monotone parameter
 * is worth far more than a finer one over a space this expensive to probe.
 *
 * **Paytable coins are integers, so the reachable returns are a lattice**, and
 * the lattice is set by the *scaled* coins, not the declared ones. Declaring
 * ten times larger payouts does not help: the solved scale simply comes out ten
 * times smaller and the final coins land in the same place. What changes them
 * is the shape of the game — how often it pays and over how many lines — since
 * a coin value is fixed by `RTP · lines / probability`. When the tuner
 * converges and still misses, that is the lever, and reshaping the brief is the
 * fix rather than a longer search.
 *
 * **It fits a fixed seed, and says so.** ADR-0006 is explicit that a figure
 * verified on its own tuning seed is meaningless, and ADR-0014 decision 4
 * carries that forward: what this returns is a *tuned spec*, never a certified
 * return. `tuningRtpBps` is named to make reusing it uncomfortable. The
 * certification happens in `buildMeasuredReport`, on a different seed.
 *
 * The over-fitting risk this creates is real — a scale that happens to suit one
 * sample — and the independent verification seed is the only thing that catches
 * it. That is why the two are never allowed to be the same value.
 */
export async function tuneMeasured(input: {
  readonly spec: ReelSlotSpec;
  readonly rtpConfigId: string;
  readonly tuningSeed: string;
  readonly roundsPerProbe: number;
  readonly maxIterations?: number;
}): Promise<MeasuredTuneResult> {
  const { spec, rtpConfigId, tuningSeed, roundsPerProbe } = input;
  const config = getRtpConfig(spec, rtpConfigId);
  const target = config.targetRtpBps;
  const maxIterations = input.maxIterations ?? 12;

  const measure = async (candidate: ReelSlotSpec): Promise<number> => {
    const acc = await simulate(candidate, rtpConfigId, tuningSeed, roundsPerProbe);
    return rtpBpsOf(acc);
  };

  const at = async (
    scale: number,
  ): Promise<{ spec: ReelSlotSpec; rtpBps: number; scale: number }> => {
    const scaled = withScaledPayouts(spec, scale);
    return { spec: scaled, rtpBps: await measure(scaled), scale };
  };

  // A fixed-point step, not a bisection. Return is very nearly proportional to
  // the scale, so `k · target / measured` lands close on the first correction
  // and converges in two or three probes. Bisecting the same range takes eleven
  // and still stops at the bracket width — which is how the first version of
  // this tuner ran its whole budget and left a 55 bps miss it then reported as
  // converged.
  const goodEnough = config.toleranceBps / 4;

  let iterations = 0;
  let best = await at(1);
  iterations++;

  while (iterations < maxIterations && Math.abs(best.rtpBps - target) > goodEnough) {
    const previous = best.rtpBps > 0 ? best.rtpBps : target;
    // Clamped so a wild probe cannot throw the search off the map; the
    // relationship is monotone, so a bounded step always moves the right way.
    const scale = Math.min(4, Math.max(0.001, best.scale * (target / previous)));
    if (Math.abs(scale - best.scale) < 1e-6) break;

    const probe = await at(scale);
    iterations++;
    if (Math.abs(probe.rtpBps - target) < Math.abs(best.rtpBps - target)) best = probe;
    else break; // no longer improving: the payout lattice is the limit, not the search
  }

  return {
    // Within tolerance *on the tuning seed*. Whether it certifies is a separate
    // question, asked on a separate sample, and this flag must never be read as
    // an answer to it.
    ok: Math.abs(best.rtpBps - target) <= config.toleranceBps,
    spec: best.spec,
    rtpConfigId,
    // The scale that produced the spec being returned. Carried on the probe
    // rather than recomputed, because the two drifted apart in the bisection
    // this replaced and the build log then described a spec nobody was shipping.
    scale: best.scale,
    tuningRtpBps: best.rtpBps,
    targetBps: target,
    iterations,
    tuningSeed,
  };
}

/**
 * The same spec with **everything that pays** multiplied by `scale`.
 *
 * "Everything" is load-bearing rather than thorough. A hold-and-spin game pays
 * from its value ladder, not from the paytable, so a tuner that scaled only the
 * paytable would run its full search and move the return almost not at all —
 * converging confidently on a scale that does nothing. Any future paying
 * surface has to be added here at the same time it is added to the engine.
 *
 * Paytable coins are rounded to integers because money never touches a float
 * (constitution #8) and floored at one, so scaling down cannot silently delete
 * a payout the designer wrote. Ladder multipliers are already fractional by
 * declaration, so they scale directly.
 */
export function withScaledPayouts(spec: ReelSlotSpec, scale: number): ReelSlotSpec {
  const paytable: PaytableEntry[] = spec.paytable.map((entry) => {
    const payouts: Record<string, number> = {};
    for (const [count, coins] of Object.entries(entry.payouts)) {
      payouts[count] = Math.max(1, Math.round(coins * scale));
    }
    return { ...entry, payouts };
  });

  const hold = spec.features.holdAndSpin;
  const features = hold
    ? {
        ...spec.features,
        holdAndSpin: {
          ...hold,
          // Not rounded. The schema declares these as real numbers, and
          // rounding them to two places made *them* the coarse lattice: at a
          // scale near 0.16 a hundredth is six per cent of the smallest rung,
          // and the tuner stalled against that rather than against anything
          // real. Paytable coins are integers because coins are; these are not.
          values: hold.values.map((v) => ({ ...v, multiplierX: v.multiplierX * scale })),
        },
      }
    : spec.features;

  return { ...spec, paytable, features };
}
