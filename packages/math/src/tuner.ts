import { getRtpConfig, type GameSpec, type PaytableEntry } from '@slotforge/spec';
import { compileGame } from '@slotforge/engine-core';
import {
  requiredSpinsFor,
  rtpBpsOf,
  summarize,
  withinTolerance,
  type Accumulator,
  type SimulationMetrics,
} from './metrics';
import {
  applyTilt,
  buildTiltModel,
  countsOf,
  describeStripDelta,
  stripsFrom,
  withStripArrays,
  type TiltModel,
} from './strips';
import { simulate } from './worker/pool';

export type SimulateFn = (
  spec: GameSpec,
  rtpConfigId: string,
  seed: string,
  rounds: number,
) => Promise<Accumulator>;

export type TunerPhase = 'bracket' | 'bisect' | 'probe' | 'refine' | 'climb' | 'verify';

/**
 * One entry in the compliance trail: what changed, and what it did to RTP.
 * Every measurement produces one — including rejected ones, because "we tried
 * this and it was worse" is exactly the evidence an auditor is looking for.
 */
export interface TunerIteration {
  readonly iteration: number;
  readonly phase: TunerPhase;
  readonly tilt: number;
  readonly spins: number;
  readonly seed: string;
  readonly rtpBps: number;
  readonly targetBps: number;
  readonly deltaBps: number;
  /** 1 sigma of this measurement, in bps — how much of `deltaBps` could be noise. */
  readonly standardErrorBps: number;
  readonly stripDelta: string;
  readonly accepted: boolean;
}

export interface TuneOptions {
  /** Spins per coarse iteration. Default 10^7, as the S3 gate specifies. */
  readonly iterationSpins?: number;
  /**
   * Spins for the final verification. Defaults to what the tolerance actually
   * requires (ADR-0006), derived from the game's measured volatility.
   */
  readonly verifySpins?: number;
  /** Spins per fine (single-cell) step. Default 10^8. */
  readonly climbSpins?: number;
  /** Confidence multiple used to size verification. Default 3. */
  readonly sigmas?: number;
  /** Hard budget on measurements before the tuner gives up. Default 50. */
  readonly maxIterations?: number;
  readonly tuneSeed?: string;
  /** Must differ from `tuneSeed`: verification cannot reuse the fitted sample. */
  readonly verifySeed?: string;
  readonly simulate?: SimulateFn;
  readonly onIteration?: (iteration: TunerIteration) => void;
  /** Coarse phase hands over to the fine phase at this distance. */
  readonly coarseToleranceBps?: number;
}

export interface TuneResult {
  readonly ok: boolean;
  readonly spec: GameSpec;
  readonly rtpConfigId: string;
  readonly iterations: readonly TunerIteration[];
  readonly targetBps: number;
  readonly toleranceBps: number;
  readonly verifySpins: number;
  /** RTP of the chosen strips, measured on the tuning seed. */
  readonly tunedRtpBps: number;
  /** Independent verification on a different seed. */
  readonly verification: SimulationMetrics;
  readonly verifiedRtpBps: number;
  readonly reason: string;
}

/** A candidate carries real strips, not counts: the fine phase edits cells. */
interface Candidate {
  readonly tilt: number;
  readonly base: string[][];
  readonly feature: string[][] | null;
  readonly spec: GameSpec;
}

interface Measurement {
  readonly candidate: Candidate;
  readonly rtpBps: number;
  readonly acc: Accumulator;
  readonly spins: number;
}

const DEFAULTS = {
  iterationSpins: 10_000_000,
  climbSpins: 100_000_000,
  maxIterations: 50,
  tuneSeed: 'slotforge-tune',
  verifySeed: 'slotforge-verify',
  coarseToleranceBps: 30,
  sigmas: 3,
} as const;

function standardErrorBps(acc: Accumulator, metrics: SimulationMetrics): number {
  const rounds = Number(acc.rounds);
  if (rounds <= 1) return Number.POSITIVE_INFINITY;
  return (metrics.volatilityIndex / 1.96 / Math.sqrt(rounds)) * 10000;
}

/**
 * Drives a spec's simulated RTP to `targetRtpBps +/- toleranceBps`.
 *
 * Two search scales, because they have genuinely different step sizes:
 *
 *   - **coarse** (10^7 spins/iteration): bisect a monotone "tilt" that
 *     re-weights every reel at once. Moves RTP in hundreds of bps.
 *   - **fine** (10^8 spins/step): swap a *single strip cell* between two
 *     symbols of adjacent value. Moves RTP in single-digit bps — which is the
 *     only scale at which a +/-5 bps target is reachable. A cheapest-to-dearest
 *     swap moves ~20 bps and would step straight over the band.
 *
 * The fine phase reuses the tuning seed on purpose: a one-cell edit leaves the
 * overwhelming majority of rounds byte-identical, so a same-seed comparison
 * measures the *difference* almost noise-free even though each absolute reading
 * still carries its own error bar (common random numbers).
 *
 * Deterministic throughout: same spec + same seeds produce the same strips.
 */
export async function tuneRtp(
  spec: GameSpec,
  rtpConfigId: string,
  options: TuneOptions = {},
): Promise<TuneResult> {
  const opts = { ...DEFAULTS, ...options };
  const run: SimulateFn =
    options.simulate ?? ((s, id, seed, rounds) => simulate(s, id, seed, rounds));

  const config = getRtpConfig(spec, rtpConfigId);
  const targetBps = config.targetRtpBps;
  const toleranceBps = config.toleranceBps;
  const totalBet = compileGame(spec, rtpConfigId).totalBet;

  const model = buildTiltModel(spec);
  const ladder = valueLadder(spec, model);
  const baseCounts = countsOf(config.baseStrips);
  const featureCounts = config.freeSpinStrips ? countsOf(config.freeSpinStrips) : null;

  const iterations: TunerIteration[] = [];
  let previousBase = config.baseStrips.map((s) => [...s]);

  /**
   * Strip **order** is part of the math, not presentation: the visible window is
   * `rows` consecutive cells, so two strips with identical symbol counts can
   * have measurably different RTP. Measured on classic-5x3, re-deriving the
   * strips from their own counts moved RTP by ~17 bps — more than three times
   * the tolerance.
   *
   * So the zero-tilt candidate is the spec's strips *verbatim*, not strips
   * rebuilt from their counts. Only a tilt that actually changes counts
   * re-derives them. Without this, re-tuning an already-tuned spec silently
   * starts from a different game than the one that was verified.
   */
  const buildCandidate = (tilt: number): Candidate => {
    if (tilt === 0) {
      const base = config.baseStrips.map((s) => [...s]);
      const feature = config.freeSpinStrips?.map((s) => [...s]) ?? null;
      return { tilt, base, feature, spec };
    }
    const base = stripsFrom(applyTilt(baseCounts, model, tilt));
    const feature = featureCounts ? stripsFrom(applyTilt(featureCounts, model, tilt)) : null;
    return { tilt, base, feature, spec: withStripArrays(spec, rtpConfigId, base, feature) };
  };

  const measure = async (
    candidate: Candidate,
    phase: TunerPhase,
    spins: number,
    seed: string,
  ): Promise<Measurement> => {
    const acc = await run(candidate.spec, rtpConfigId, seed, spins);
    const rtpBps = rtpBpsOf(acc);
    iterations.push({
      iteration: iterations.length + 1,
      phase,
      tilt: candidate.tilt,
      spins,
      seed,
      rtpBps,
      targetBps,
      deltaBps: rtpBps - targetBps,
      standardErrorBps: standardErrorBps(acc, summarize(acc, totalBet)),
      stripDelta: describeStripDelta(previousBase, candidate.base),
      accepted: false,
    });
    opts.onIteration?.(iterations[iterations.length - 1]!);
    previousBase = candidate.base;
    return { candidate, rtpBps, acc, spins };
  };

  const markAccepted = (): void => {
    const last = iterations[iterations.length - 1];
    if (last) iterations[iterations.length - 1] = { ...last, accepted: true };
  };

  const budgetLeft = (): number => opts.maxIterations - iterations.length;
  const distance = (rtpBps: number): number => Math.abs(rtpBps - targetBps);

  /* ---------------------------------------------- phase 1: coarse search */

  const samples: { tilt: number; rtpBps: number }[] = [];

  const coarse = async (tilt: number, phase: TunerPhase): Promise<number> => {
    const m = await measure(buildCandidate(tilt), phase, opts.iterationSpins, opts.tuneSeed);
    samples.push({ tilt, rtpBps: m.rtpBps });
    return m.rtpBps;
  };

  const atZero = await coarse(0, 'bracket');
  const direction = atZero < targetBps ? 1 : -1;

  let lo = 0;
  let hi = 0;
  let step = 0.25;
  while (budgetLeft() > 12 && step <= 8) {
    const tilt = direction * step;
    const rtpBps = await coarse(tilt, 'bracket');
    if (direction === 1) {
      lo = hi;
      hi = tilt;
      if (rtpBps >= targetBps) break;
    } else {
      hi = lo;
      lo = tilt;
      if (rtpBps <= targetBps) break;
    }
    step *= 2;
  }
  if (lo > hi) [lo, hi] = [hi, lo];

  const closest = (): { tilt: number; rtpBps: number } =>
    samples.reduce((a, b) => (distance(a.rtpBps) <= distance(b.rtpBps) ? a : b));

  while (budgetLeft() > 12 && hi - lo > 1e-5 && distance(closest().rtpBps) > opts.coarseToleranceBps) {
    const mid = (lo + hi) / 2;
    const rtpBps = await coarse(mid, 'bisect');
    if (rtpBps < targetBps) lo = mid;
    else hi = mid;
  }

  /* ------------------------------------------------ phase 2: fine search */

  // Two measurement scales, used for what each is actually good at.
  //
  // A cheap (10^8) run carries ~5 bps of sampling error — the whole tolerance —
  // so it cannot say where RTP *is*. But because a fine move edits a single
  // strip cell, the overwhelming majority of rounds are byte-identical between
  // two candidates on the same seed, so a cheap run measures a *difference*
  // to a fraction of a bp (common random numbers).
  //
  // So: take the absolute level from one expensive run, take the steps from
  // cheap runs, and correct the cheap scale by the offset between them. Walking
  // on cheap absolute readings alone is how the first implementation converged
  // to 96.521% and verified at 96.423% — it was optimising its own noise.

  let cheap = await measure(buildCandidate(closest().tilt), 'probe', opts.climbSpins, opts.tuneSeed);
  markAccepted();

  const verifySpins =
    options.verifySpins ??
    requiredSpinsFor(summarize(cheap.acc, totalBet).volatilityIndex, toleranceBps, opts.sigmas);

  let best = await measure(cheap.candidate, 'refine', verifySpins, opts.tuneSeed);
  markAccepted();
  let bias = best.rtpBps - cheap.rtpBps;

  const walkTolerance = toleranceBps / 3;
  const anchorTolerance = toleranceBps / 2;

  // How much RTP one swap on each ladder rung actually moves, learned as the
  // walk goes. Without this the climb only ever takes its *smallest* step
  // (~0.7 bps), which cannot close a large gap inside the iteration budget:
  // recovering from a deliberate detune needs ~34 bps, i.e. ~48 smallest-step
  // moves against a budget of 50 measurements. Matching the step to the
  // distance is what makes the fine phase usable from far away as well as near.
  const rungEffectBps = new Map<string, number>();

  for (let attempt = 0; attempt < 3 && budgetLeft() > 3; attempt++) {
    if (distance(best.rtpBps) <= anchorTolerance) break;

    // Where the cheap scale has to land for the true level to be on target.
    const cheapTarget = targetBps - bias;
    const offBy = (m: Measurement): number => Math.abs(m.rtpBps - cheapTarget);

    let moved = true;
    while (moved && offBy(cheap) > walkTolerance && budgetLeft() > 3) {
      moved = false;
      const raise = cheap.rtpBps < cheapTarget;
      const remaining = offBy(cheap);
      for (const move of fineMoves(
        cheap.candidate,
        ladder,
        raise,
        spec,
        rtpConfigId,
        rungEffectBps,
        remaining,
      )) {
        if (budgetLeft() <= 3) break;
        const m = await measure(move.candidate, 'climb', opts.climbSpins, opts.tuneSeed);
        // Learn the rung's size whether or not the move is kept — a rejected
        // overshoot is exactly how we find out a rung is too coarse.
        rungEffectBps.set(move.rung, Math.abs(m.rtpBps - cheap.rtpBps));
        if (offBy(m) < offBy(cheap)) {
          cheap = m;
          markAccepted();
          moved = true;
          break;
        }
      }
    }

    // Re-anchor: an expensive read of where the walk actually ended up.
    const anchored = await measure(cheap.candidate, 'refine', verifySpins, opts.tuneSeed);
    if (distance(anchored.rtpBps) < distance(best.rtpBps)) {
      best = anchored;
      markAccepted();
    }
    bias = anchored.rtpBps - cheap.rtpBps;
  }

  /* ------------------------------------------------------- verification */

  const verifyAcc = await run(best.candidate.spec, rtpConfigId, opts.verifySeed, verifySpins);
  const verifiedRtpBps = rtpBpsOf(verifyAcc);
  const verification = summarize(verifyAcc, totalBet);
  iterations.push({
    iteration: iterations.length + 1,
    phase: 'verify',
    tilt: best.candidate.tilt,
    spins: verifySpins,
    seed: opts.verifySeed,
    rtpBps: verifiedRtpBps,
    targetBps,
    deltaBps: verifiedRtpBps - targetBps,
    standardErrorBps: standardErrorBps(verifyAcc, verification),
    stripDelta: '(verification — strips unchanged)',
    accepted: true,
  });
  opts.onIteration?.(iterations[iterations.length - 1]!);

  const ok = withinTolerance(verifyAcc.totalWin, verifyAcc.totalBet, targetBps, toleranceBps);

  return {
    ok,
    spec: best.candidate.spec,
    rtpConfigId,
    iterations,
    targetBps,
    toleranceBps,
    verifySpins,
    tunedRtpBps: best.rtpBps,
    verification,
    verifiedRtpBps,
    reason: ok
      ? `converged in ${String(iterations.length)} measurements: verified ${(verifiedRtpBps / 100).toFixed(3)}% ` +
        `vs ${(targetBps / 100).toFixed(2)}% +/- ${(toleranceBps / 100).toFixed(2)}% over ${String(verifySpins)} rounds`
      : `did not converge in ${String(iterations.length)} measurements: verified ${(verifiedRtpBps / 100).toFixed(3)}%, ` +
        `off target by ${((verifiedRtpBps - targetBps) / 100).toFixed(3)}% (tolerance +/-${(toleranceBps / 100).toFixed(2)}%)`,
  };
}

/* ------------------------------------------------------------- fine moves */

interface LadderStep {
  readonly cheaper: string;
  readonly dearer: string;
  /** Value gap — proxy for how big a single swap's RTP effect will be. */
  readonly gap: number;
}

function payoutSignature(entry: PaytableEntry | undefined): string {
  if (!entry) return '';
  return Object.entries(entry.payouts)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([k, v]) => `${k}:${String(v)}`)
    .join(',');
}

/**
 * Adjacent pairs on the value ladder, smallest gap first. Pairs whose paytables
 * are identical are dropped — swapping J for Q when they pay the same moves
 * nothing and would waste an expensive measurement.
 */
function valueLadder(spec: GameSpec, model: TiltModel): LadderStep[] {
  const byValue = [...model.tunable].sort(
    (a, b) => (model.value.get(a) ?? 0) - (model.value.get(b) ?? 0),
  );
  const signature = new Map(
    spec.paytable.map((entry) => [entry.symbolId, payoutSignature(entry)] as const),
  );

  const steps: LadderStep[] = [];
  for (let i = 0; i < byValue.length - 1; i++) {
    const cheaper = byValue[i];
    const dearer = byValue[i + 1];
    if (!cheaper || !dearer) continue;
    if (signature.get(cheaper) === signature.get(dearer)) continue;
    steps.push({
      cheaper,
      dearer,
      gap: (model.value.get(dearer) ?? 0) - (model.value.get(cheaper) ?? 0),
    });
  }
  return steps.sort((a, b) => a.gap - b.gap);
}

/**
 * Replaces one cell of `from` with `to` on `reel`, choosing the occurrence
 * nearest the middle of the strip so repeated edits do not pile up at one end.
 * Returns null when the reel has no spare cell of `from`.
 */
function swapCell(strip: readonly string[], from: string, to: string): string[] | null {
  const positions: number[] = [];
  for (let i = 0; i < strip.length; i++) if (strip[i] === from) positions.push(i);
  if (positions.length <= 1) return null;

  const middle = strip.length / 2;
  let bestIndex = positions[0] ?? 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const position of positions) {
    const d = Math.abs(position - middle);
    if (d < bestDistance) {
      bestDistance = d;
      bestIndex = position;
    }
  }
  const next = [...strip];
  next[bestIndex] = to;
  return next;
}

export interface RungMove {
  readonly rung: string;
  readonly candidate: Candidate;
}

/**
 * Candidate one-cell edits, ordered so the step size suits the distance left.
 *
 * Rungs whose measured effect would overshoot `remainingBps` are skipped, and
 * the rest are tried coarsest-first so a long walk uses big strides and the
 * final approach uses the smallest one. A rung nobody has measured yet is
 * always allowed through once — that is how its size gets learned.
 */
function* fineMoves(
  current: Candidate,
  ladder: readonly LadderStep[],
  raiseRtp: boolean,
  spec: GameSpec,
  rtpConfigId: string,
  rungEffectBps: ReadonlyMap<string, number>,
  remainingBps: number,
): Generator<RungMove> {
  const usable = ladder
    .map((step) => ({ step, rung: `${step.cheaper}->${step.dearer}` }))
    .filter(({ rung }) => {
      const known = rungEffectBps.get(rung);
      return known === undefined || known <= remainingBps * 1.3;
    })
    .sort((a, b) => {
      const ea = rungEffectBps.get(a.rung) ?? Number.POSITIVE_INFINITY;
      const eb = rungEffectBps.get(b.rung) ?? Number.POSITIVE_INFINITY;
      // Largest usable stride first; unmeasured rungs lead so they get sized.
      if (ea !== eb) return eb - ea;
      return b.step.gap - a.step.gap;
    });

  for (const { step, rung } of usable) {
    const from = raiseRtp ? step.cheaper : step.dearer;
    const to = raiseRtp ? step.dearer : step.cheaper;
    for (let reel = 0; reel < current.base.length; reel++) {
      const strip = current.base[reel];
      if (!strip) continue;
      const swapped = swapCell(strip, from, to);
      if (!swapped) continue;
      const base = current.base.map((s, i) => (i === reel ? swapped : s));
      yield {
        rung,
        candidate: {
          tilt: current.tilt,
          base,
          feature: current.feature,
          spec: withStripArrays(spec, rtpConfigId, base, current.feature),
        },
      };
    }
  }
}
