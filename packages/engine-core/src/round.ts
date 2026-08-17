import type { GameSpec } from '@slotforge/spec';
import type { CompiledGame } from './compile';
import { applyCascade, cascadeMultiplier, hasClearedCells, winningCells } from './cascade';
import { bestAtOrBelow, createEvalResult, evaluateSpin, type EvalResult } from './evaluate';
import { runHoldAndSpin } from './hold-and-spin';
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
 * Runs the cascade chain that follows one spin, appending a step per cascade.
 *
 * Called from both the base spin and the free spins, with the strips and the
 * base multiplier of whichever it is. Writing it once matters more than it
 * looks: a second copy tuned for the feature is exactly how the two paths end
 * up paying differently for reasons nobody intended.
 *
 * Consumes no randomness — `applyCascade` walks each reel's cursor up the strip
 * it already landed on. That is what keeps a cascading round a function of its
 * seed, and it is why this takes no `Rng` at all.
 *
 * Mutates `grid` and `result`, which the caller has finished with by this point.
 * Returns the total won across the chain.
 */
function cascadeChain(
  g: CompiledGame,
  strips: readonly Int16Array[],
  stops: Int32Array,
  grid: Int16Array,
  result: EvalResult,
  baseMultiplier: number,
  steps: RoundStep[],
  machine: RoundMachine,
): number {
  const cascade = g.cascade;
  if (!cascade || result.win === 0) return 0;

  const cursors = Int32Array.from(stops);
  let total = 0;

  for (let cascadeNumber = 1; cascadeNumber <= cascade.maxCascades; cascadeNumber++) {
    const mask = winningCells(g, grid, result.wins ?? []);
    if (!hasClearedCells(mask)) break;

    machine.to('cascading');
    const cleared = applyCascade(g, strips, grid, mask, cursors);

    machine.to('evaluating');
    const multiplier = baseMultiplier * cascadeMultiplier(cascade, cascadeNumber);
    evaluateSpin(g, grid, multiplier, result);

    machine.to('presenting');
    steps.push({
      kind: 'cascade',
      index: steps.length,
      cascadeNumber,
      cleared,
      grid: gridToSymbols(g, grid),
      wins: result.wins ? [...result.wins] : [],
      multiplier,
      win: result.win,
    });
    total += result.win;

    // A cascade that paid nothing ends the chain — there is nothing left to
    // clear, so continuing would emit identical grids until maxCascades.
    if (result.win === 0) break;
  }

  return total;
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
  // Allocated only for a megaways grid; `undefined` keeps every fixed-height
  // game on exactly the code path it had before this existed.
  const heights = g.heights ? new Int32Array(g.cols) : undefined;
  const heightArgs = g.heights && heights ? { table: g.heights, out: heights } : undefined;

  let rawWin = 0;

  /* ---------------------------------------------------------- base spin */

  machine.to('spinning');
  drawStops(g.baseStrips, rng, stops, heightArgs);
  fillGrid(g, g.baseStrips, stops, grid, heights);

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

  /**
   * The spin's own scatter count is what triggers the feature — read *before*
   * the cascade chain, which re-evaluates and overwrites `result`.
   *
   * That ordering is a design decision, not an accident of which line runs
   * first: a scatter that falls in during a cascade pays, but does not trigger.
   * The alternative is a legitimate design too, and this comment exists because
   * the difference is invisible at the call site — left to the mutation order,
   * the feature would have triggered on whatever the *last* cascade happened to
   * show.
   */
  const triggerCount = result.triggerCount;
  rawWin += cascadeChain(g, g.baseStrips, stops, grid, result, 1, steps, machine);

  /* ---------------------------------------------------- hold and spin */

  // Runs on the board the base spin produced, before free spins. A game
  // carrying both features is unusual but not forbidden, and the order has to
  // be *somewhere* — here it is stated rather than left to whichever branch
  // happened to be written first.
  rawWin += runHoldAndSpin(g, grid, rng, steps, machine);

  /* ------------------------------------------------------- free spins */

  const feature = g.feature;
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
      drawStops(g.featureStrips, rng, stops, heightArgs);
      fillGrid(g, g.featureStrips, stops, grid, heights);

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

      // Same rule as the base spin: the retrigger is decided by this spin, not
      // by whatever its cascades ended on. Read before the chain overwrites it.
      const spinTriggerCount = result.triggerCount;

      // Cascades inside the feature pay at the ladder *and* the feature
      // multiplier. Composing them rather than picking one is what a player
      // reading "3x free spins" over "cascades pay 2x, 3x, 5x" expects.
      const cascaded = cascadeChain(
        g,
        g.featureStrips,
        stops,
        grid,
        result,
        feature.winMultiplier,
        steps,
        machine,
      );
      featureWin += cascaded;
      rawWin += cascaded;

      machine.to('feature');

      if (feature.retriggerEnabled && spinTriggerCount >= feature.retriggerMinCount) {
        const wanted = bestAtOrBelow(
          feature.retriggerAwards,
          0,
          Math.min(spinTriggerCount, g.cols),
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
            triggerCount: spinTriggerCount,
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
    gameType: 'reel-slot',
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
