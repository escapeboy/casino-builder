import type { GameSpec } from '@slotforge/spec';
import type { CompiledGame } from './compile';
import { bestAtOrBelow, createEvalResult, evaluateSpin } from './evaluate';
import { RoundMachine } from './machine';
import { createRng, type Rng } from './rng';
import {
  ROUND_SCENARIO_CONTRACT_VERSION,
  type Provenance,
  type RoundScenario,
  type RoundStep,
} from './scenario';
import { compiledFor, drawStops, fillGrid, gridToSymbols } from './spin';

export interface PlayRoundOptions {
  /** Overrides the derived id. Pool generation uses this to stamp ticket identity. */
  readonly roundId?: string;
  /** Overrides the recorded provenance. Defaults to `{ mode: 'live-rng', seed }`. */
  readonly provenance?: Provenance;
}

/** Deterministic, human-greppable round id for a live-RNG round. */
export function roundIdForSeed(seed: string): string {
  return `r${seed.slice(0, 16)}`;
}

/**
 * Plays one complete round — base spin, the free-spins feature if it triggers,
 * retriggers, and the win cap — and returns it as a `RoundScenario`.
 *
 * Randomness is consumed in exactly one pattern: one `nextBelow(stripLength)`
 * per reel, in reel order, once per spin. Nothing else in this function touches
 * the RNG, which is what makes a seed a complete description of a round.
 *
 * Takes a generator rather than a seed so a long simulation can drive thousands
 * of consecutive rounds off one stream. The simulator (S3) uses *this* function,
 * not a leaner copy of it — a second round loop written for speed is exactly how
 * a simulator ends up certifying an RTP the shipped game does not have.
 */
export function runRound(
  g: CompiledGame,
  rng: Rng,
  options: PlayRoundOptions & { readonly roundId: string; readonly provenance: Provenance },
): RoundScenario {
  const machine = new RoundMachine();
  const steps: RoundStep[] = [];

  const stops = new Int32Array(g.cols);
  const grid = new Int16Array(g.cells);
  const result = createEvalResult(true);

  let rawWin = 0;

  /* ---------------------------------------------------------- base spin */

  machine.to('spinning');
  drawStops(g.baseStrips, rng, stops);
  fillGrid(g, g.baseStrips, stops, grid);

  machine.to('evaluating');
  evaluateSpin(g, grid, 1, result);

  machine.to('presenting');
  steps.push({
    kind: 'base-spin',
    index: steps.length,
    stops: Array.from(stops),
    grid: gridToSymbols(g, grid),
    wins: result.wins ? [...result.wins] : [],
    win: result.win,
  });
  rawWin += result.win;

  /* ------------------------------------------------------- free spins */

  const feature = g.feature;
  const triggerCount = result.triggerCount;
  const initialAward =
    feature && triggerCount >= feature.minTrigger
      ? bestAtOrBelow(feature.awards, 0, Math.min(triggerCount, g.cols))
      : 0;

  if (feature && initialAward > 0) {
    machine.to('feature');

    let totalAwarded = Math.min(initialAward, feature.maxTotalSpins);
    let remaining = totalAwarded;
    let spinsPlayed = 0;
    let featureWin = 0;

    steps.push({
      kind: 'feature-enter',
      index: steps.length,
      featureId: 'free-spins',
      triggerCount,
      spinsAwarded: totalAwarded,
    });

    while (remaining > 0) {
      machine.to('spinning');
      drawStops(g.featureStrips, rng, stops);
      fillGrid(g, g.featureStrips, stops, grid);

      machine.to('evaluating');
      evaluateSpin(g, grid, feature.winMultiplier, result);

      machine.to('presenting');
      spinsPlayed++;
      remaining--;
      steps.push({
        kind: 'free-spin',
        index: steps.length,
        spinNumber: spinsPlayed,
        spinsRemaining: remaining,
        multiplier: feature.winMultiplier,
        stops: Array.from(stops),
        grid: gridToSymbols(g, grid),
        wins: result.wins ? [...result.wins] : [],
        win: result.win,
      });
      featureWin += result.win;
      rawWin += result.win;

      machine.to('feature');

      if (feature.retriggerEnabled && result.triggerCount >= feature.retriggerMinCount) {
        const wanted = bestAtOrBelow(
          feature.retriggerAwards,
          0,
          Math.min(result.triggerCount, g.cols),
        );
        // maxTotalSpins is what bounds this loop — without it a retrigger chain
        // has no guaranteed termination (constitution #6).
        const granted = Math.min(wanted, feature.maxTotalSpins - totalAwarded);
        if (granted > 0) {
          totalAwarded += granted;
          remaining += granted;
          steps.push({
            kind: 'feature-retrigger',
            index: steps.length,
            featureId: 'free-spins',
            triggerCount: result.triggerCount,
            spinsAwarded: granted,
            totalSpins: totalAwarded,
          });
        }
      }
    }

    steps.push({
      kind: 'feature-exit',
      index: steps.length,
      featureId: 'free-spins',
      spinsPlayed,
      featureWin,
    });
  }

  /* --------------------------------------------------------------- cap */

  let win = rawWin;
  if (rawWin > g.maxWin) {
    steps.push({
      kind: 'cap-applied',
      index: steps.length,
      rawWin,
      cappedWin: g.maxWin,
      capX: g.maxWinCapX,
    });
    win = g.maxWin;
  }

  machine.to('settled');
  machine.assertSettled();

  return {
    contractVersion: ROUND_SCENARIO_CONTRACT_VERSION,
    gameId: g.spec.id,
    roundId: options.roundId,
    provenance: options.provenance,
    steps,
    totals: { bet: g.totalBet, win },
  };
}

/** Plays one round from a seed. The seed alone fully determines the result. */
export function playRoundCompiled(
  g: CompiledGame,
  seed: string,
  options: PlayRoundOptions = {},
): RoundScenario {
  const rng: Rng = createRng(seed);
  return runRound(g, rng, {
    roundId: options.roundId ?? roundIdForSeed(seed),
    provenance: options.provenance ?? { mode: 'live-rng', seed },
  });
}

/** Convenience wrapper that compiles (and caches) the spec for you. */
export function playRound(
  spec: GameSpec,
  rtpConfigId: string,
  seed: string,
  options?: PlayRoundOptions,
): RoundScenario {
  return playRoundCompiled(compiledFor(spec, rtpConfigId), seed, options);
}
