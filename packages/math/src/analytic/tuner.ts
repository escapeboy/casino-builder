import { compileGame, type CompiledGame } from '@slotforge/engine-core';
import { getRtpConfig, type ReelSlotSpec } from '@slotforge/spec';
import {
  applyTilt,
  buildTiltModel,
  countsOf,
  describeStripDelta,
  stripsFrom,
  withStripArrays,
} from '../strips';
import { swapCell, valueLadder, type LadderStep } from '../moves';
import { analyticRtp, type AnalyticRtp } from './rtp';

export interface AnalyticTuneIteration {
  readonly iteration: number;
  readonly phase: 'bracket' | 'bisect' | 'climb';
  readonly tilt: number;
  readonly rtpBps: number;
  readonly deltaBps: number;
  readonly stripDelta: string;
  readonly accepted: boolean;
}

export interface AnalyticTuneOptions {
  /** Stop once |delta| is within this. Defaults to a tenth of the spec tolerance. */
  readonly precisionBps?: number;
  readonly maxIterations?: number;
  readonly onIteration?: (iteration: AnalyticTuneIteration) => void;
}

export interface AnalyticTuneResult {
  readonly ok: boolean;
  readonly spec: ReelSlotSpec;
  readonly rtpConfigId: string;
  readonly targetBps: number;
  readonly toleranceBps: number;
  readonly analyticRtpBps: number;
  readonly analytic: AnalyticRtp;
  readonly iterations: readonly AnalyticTuneIteration[];
  readonly reason: string;
}

/**
 * Tunes RTP against the **analytic** objective.
 *
 * With RTP a pure function of the strips, the whole apparatus the simulation
 * tuner needed — anchoring, bias correction between measurement scales, common
 * random numbers, a 50-measurement budget — simply evaporates. Each evaluation
 * costs about a millisecond, so the search can afford to converge an order of
 * magnitude tighter than the tolerance instead of creeping up on it.
 *
 * Simulation remains the **verifier** (a cross-check that the analytic model
 * matches the engine), never the search signal. The two share no code path,
 * which is the only reason the cross-check means anything.
 */
export function tuneAnalytic(
  spec: ReelSlotSpec,
  rtpConfigId: string,
  options: AnalyticTuneOptions = {},
): AnalyticTuneResult {
  const config = getRtpConfig(spec, rtpConfigId);
  const targetBps = config.targetRtpBps;
  const toleranceBps = config.toleranceBps;
  const precision = options.precisionBps ?? Math.max(0.05, toleranceBps / 10);
  const maxIterations = options.maxIterations ?? 5000;

  const model = buildTiltModel(spec);
  const ladder = valueLadder(spec, model);
  const baseCounts = countsOf(config.baseStrips);
  const featureCounts = config.freeSpinStrips ? countsOf(config.freeSpinStrips) : null;

  const iterations: AnalyticTuneIteration[] = [];
  let previous: string[][] = config.baseStrips.map((s) => [...s]);

  interface Candidate {
    readonly tilt: number;
    readonly base: string[][];
    readonly feature: string[][] | null;
    readonly spec: ReelSlotSpec;
    readonly game: CompiledGame;
    readonly rtpBps: number;
  }

  const build = (tilt: number, baseOverride?: string[][]): Candidate => {
    // Tilt 0 with no override means the spec's own strips, verbatim — strip
    // order is part of the maths (ADR-0008), so rebuilding them from counts
    // would silently start from a different game.
    const base =
      baseOverride ??
      (tilt === 0
        ? config.baseStrips.map((s) => [...s])
        : stripsFrom(applyTilt(baseCounts, model, tilt)));
    const feature =
      tilt === 0 || !featureCounts
        ? (config.freeSpinStrips?.map((s) => [...s]) ?? null)
        : stripsFrom(applyTilt(featureCounts, model, tilt));

    const next = withStripArrays(spec, rtpConfigId, base, feature);
    const game = compileGame(next, rtpConfigId);
    return { tilt, base, feature, spec: next, game, rtpBps: analyticRtp(game).rtpBps };
  };

  const record = (
    candidate: Candidate,
    phase: AnalyticTuneIteration['phase'],
    accepted: boolean,
  ): void => {
    iterations.push({
      iteration: iterations.length + 1,
      phase,
      tilt: candidate.tilt,
      rtpBps: candidate.rtpBps,
      deltaBps: candidate.rtpBps - targetBps,
      stripDelta: describeStripDelta(previous, candidate.base),
      accepted,
    });
    options.onIteration?.(iterations[iterations.length - 1]!);
    previous = candidate.base;
  };

  const distance = (c: Candidate): number => Math.abs(c.rtpBps - targetBps);

  /* --------------------------------------------------------- coarse tilt */

  let best = build(0);
  record(best, 'bracket', true);

  if (distance(best) > precision) {
    const direction = best.rtpBps < targetBps ? 1 : -1;
    let lo = 0;
    let hi = 0;
    let step = 0.125;
    let bracketed = false;

    while (step <= 16 && iterations.length < maxIterations) {
      const candidate = build(direction * step);
      record(candidate, 'bracket', false);
      if (direction === 1) {
        lo = hi;
        hi = candidate.tilt;
        if (candidate.rtpBps >= targetBps) {
          bracketed = true;
          break;
        }
      } else {
        hi = lo;
        lo = candidate.tilt;
        if (candidate.rtpBps <= targetBps) {
          bracketed = true;
          break;
        }
      }
      step *= 2;
    }
    if (lo > hi) [lo, hi] = [hi, lo];

    if (bracketed) {
      for (let i = 0; i < 60 && hi - lo > 1e-9 && iterations.length < maxIterations; i++) {
        const mid = (lo + hi) / 2;
        const candidate = build(mid);
        const improved = distance(candidate) < distance(best);
        if (improved) best = candidate;
        record(candidate, 'bisect', improved);
        if (distance(best) <= precision) break;
        if (candidate.rtpBps < targetBps) lo = mid;
        else hi = mid;
      }
    }
  }

  /* ------------------------------------------------- fine single-cell moves */

  let moved = true;
  while (moved && distance(best) > precision && iterations.length < maxIterations) {
    moved = false;
    const raise = best.rtpBps < targetBps;
    for (const move of fineMoves(best.base, ladder, raise)) {
      if (iterations.length >= maxIterations) break;
      const candidate = build(best.tilt, move);
      const improved = distance(candidate) < distance(best);
      record(candidate, 'climb', improved);
      if (improved) {
        best = candidate;
        moved = true;
        break;
      }
    }
  }

  const ok = distance(best) <= toleranceBps;
  return {
    ok,
    spec: best.spec,
    rtpConfigId,
    targetBps,
    toleranceBps,
    analyticRtpBps: best.rtpBps,
    analytic: analyticRtp(best.game),
    iterations,
    reason: ok
      ? `analytic RTP ${(best.rtpBps / 100).toFixed(4)}% vs ${(targetBps / 100).toFixed(2)}% ` +
        `+/- ${(toleranceBps / 100).toFixed(2)}% in ${String(iterations.length)} evaluations ` +
        `(delta ${(best.rtpBps - targetBps).toFixed(2)} bps)`
      : `analytic RTP ${(best.rtpBps / 100).toFixed(4)}% is ${((best.rtpBps - targetBps) / 100).toFixed(4)}% ` +
        `off target after ${String(iterations.length)} evaluations — the achievable grid may not reach it`,
  };
}

/**
 * Single-cell swaps between adjacent-value symbols, coarsest rung first.
 *
 * No adaptive stride is needed here: evaluations are free, so trying a rung and
 * rejecting it costs nothing. That is the simulation tuner's whole complexity
 * budget, gone.
 */
function* fineMoves(
  base: readonly string[][],
  ladder: readonly LadderStep[],
  raiseRtp: boolean,
): Generator<string[][]> {
  const ordered = [...ladder].sort((a, b) => b.gap - a.gap);
  for (const step of ordered) {
    const from = raiseRtp ? step.cheaper : step.dearer;
    const to = raiseRtp ? step.dearer : step.cheaper;
    for (let reel = 0; reel < base.length; reel++) {
      const strip = base[reel];
      if (!strip) continue;
      const swapped = swapCell(strip, from, to);
      if (!swapped) continue;
      yield base.map((s, i) => (i === reel ? swapped : s));
    }
  }
}
