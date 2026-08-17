import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CompiledGame } from '../src/compile';
import { playRoundCompiled, roundIdForSeed } from '../src/round';
import { seedFromString } from '../src/rng';
import {
  ROUND_SCENARIO_CONTRACT_VERSION,
  isSpinStep,
  rawWinOf,
  type RoundScenario,
} from '../src/scenario';
import { LiveRngSource } from '../src/source';
import { classicGame, classicRound, minimalGame } from './helpers';

const classic = classicGame();
const classicAsRound = classicRound();
const minimal = minimalGame();

/** Deterministic seed corpus — the same 10k seeds on every run, on every machine. */
function seedCorpus(count: number, label = 'det'): string[] {
  return Array.from({ length: count }, (_, i) => seedFromString(`${label}-${String(i)}`));
}

/* ------------------------------------------------------------- determinism */

describe('determinism (constitution #1)', () => {
  it('produces byte-identical rounds for 10,000 seeds, generated twice', () => {
    const seeds = seedCorpus(10_000);
    let featureRounds = 0;
    let cappedRounds = 0;

    for (const seed of seeds) {
      const first = playRoundCompiled(classic, seed);
      const second = playRoundCompiled(classic, seed);

      expect(second).toEqual(first);
      // Deep equality is not enough on its own: the scenario crosses a JSON
      // boundary on its way to a pool file and to the client, so the
      // *serialization* has to be identical too.
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));

      if (first.steps.some((s) => s.kind === 'feature-enter')) featureRounds++;
      if (first.steps.some((s) => s.kind === 'cap-applied')) cappedRounds++;
    }

    // Guard against a corpus that silently stops exercising the feature path.
    expect(featureRounds, 'the seed corpus must reach the free-spins feature').toBeGreaterThan(0);
    expect(cappedRounds).toBeGreaterThanOrEqual(0);
  });

  it('is independent of evaluation order across specs (no shared mutable state)', () => {
    const seed = seedFromString('cross-contamination');
    const a = playRoundCompiled(classic, seed);
    playRoundCompiled(minimal, seed);
    const b = playRoundCompiled(classic, seed);
    expect(b).toEqual(a);
  });

  it('derives a stable round id from the seed', () => {
    const seed = seedCorpus(1)[0]!;
    expect(playRoundCompiled(classic, seed).roundId).toBe(roundIdForSeed(seed));
    expect(roundIdForSeed(seed)).toMatch(/^r[0-9a-f]{16}$/);
  });

  it('stamps the contract version on every scenario', () => {
    for (const seed of seedCorpus(20)) {
      expect(playRoundCompiled(classic, seed).contractVersion).toBe(
        ROUND_SCENARIO_CONTRACT_VERSION,
      );
    }
  });
});

/* --------------------------------------------------------------- invariants */

function stripLengthsFor(g: CompiledGame, kind: 'base-spin' | 'free-spin'): number[] {
  const strips = kind === 'base-spin' ? g.baseStrips : g.featureStrips;
  return strips.map((s) => s.length);
}

/** Every structural invariant a round must satisfy, checked in one pass. */
function checkRoundInvariants(g: CompiledGame, scenario: RoundScenario): void {
  // Step indices are in-band; they must agree with their position.
  scenario.steps.forEach((step, i) => {
    expect(step.index, 'step.index must equal its array position').toBe(i);
  });

  // Stops are inside their strips, and the grid matches the strips at those stops.
  for (const step of scenario.steps) {
    if (!isSpinStep(step)) continue;
    const lengths = stripLengthsFor(g, step.kind);
    expect(step.stops).toHaveLength(g.cols);
    expect(step.grid).toHaveLength(g.cols);
    step.stops.forEach((stop, reel) => {
      expect(Number.isInteger(stop)).toBe(true);
      expect(stop).toBeGreaterThanOrEqual(0);
      expect(stop).toBeLessThan(lengths[reel] ?? 0);
    });
    for (const column of step.grid) {
      expect(column).toHaveLength(g.rows);
      for (const id of column) expect(g.symbolIndex.has(id)).toBe(true);
    }
    // Wins on a step sum to the step's win.
    const sum = step.wins.reduce((acc, w) => acc + w.amount, 0);
    expect(sum).toBe(step.win);
  }

  // Feature enter/exit are balanced and correctly nested.
  let open = 0;
  let freeSpinsSeen = 0;
  for (const step of scenario.steps) {
    if (step.kind === 'feature-enter') {
      expect(open, 'features must not nest').toBe(0);
      open++;
    } else if (step.kind === 'feature-exit') {
      expect(open, 'feature-exit without a matching feature-enter').toBe(1);
      open--;
    } else if (step.kind === 'free-spin' || step.kind === 'feature-retrigger') {
      expect(open, `${step.kind} outside a feature`).toBe(1);
      if (step.kind === 'free-spin') freeSpinsSeen++;
    }
  }
  expect(open, 'every feature-enter needs a feature-exit').toBe(0);

  const exit = scenario.steps.find((s) => s.kind === 'feature-exit');
  if (exit && exit.kind === 'feature-exit') {
    expect(exit.spinsPlayed).toBe(freeSpinsSeen);
    expect(exit.spinsPlayed).toBeLessThanOrEqual(g.feature?.maxTotalSpins ?? 0);
  }

  // Steps replay to the declared totals.
  expect(scenario.totals.bet).toBe(g.totalBet);
  const raw = rawWinOf(scenario);
  expect(scenario.totals.win).toBe(Math.min(raw, g.maxWin));

  // The cap is honoured, and its application is recorded rather than silent.
  expect(scenario.totals.win).toBeLessThanOrEqual(g.maxWin);
  const cap = scenario.steps.find((s) => s.kind === 'cap-applied');
  if (raw > g.maxWin) {
    expect(cap, 'a clipped round must record a cap-applied step').toBeDefined();
    if (cap?.kind === 'cap-applied') {
      expect(cap.rawWin).toBe(raw);
      expect(cap.cappedWin).toBe(g.maxWin);
    }
  } else {
    expect(cap, 'an uncapped round must not claim a cap').toBeUndefined();
  }

  // Money stays integral (constitution #8).
  expect(Number.isInteger(scenario.totals.win)).toBe(true);
  expect(Number.isInteger(scenario.totals.bet)).toBe(true);
}

describe('round invariants', () => {
  const seedArb = fc
    .integer({ min: 0, max: 2 ** 31 - 1 })
    .map((n) => seedFromString(`prop-${String(n)}`));

  it('holds for arbitrary seeds on classic-5x3', () => {
    fc.assert(
      fc.property(seedArb, (seed) => {
        checkRoundInvariants(classic, playRoundCompiled(classic, seed));
      }),
      { numRuns: 400 },
    );
  });

  it('holds for arbitrary seeds on minimal-3x3 (no feature)', () => {
    fc.assert(
      fc.property(seedArb, (seed) => {
        const scenario = playRoundCompiled(minimal, seed);
        checkRoundInvariants(minimal, scenario);
        expect(
          scenario.steps.every((s) => s.kind === 'base-spin' || s.kind === 'cap-applied'),
        ).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it('holds across a long feature-heavy sweep', () => {
    // Directly sample seeds until enough features have been seen, so the
    // feature path gets real coverage instead of incidental coverage.
    let features = 0;
    let retriggers = 0;
    for (let i = 0; i < 20_000 && features < 25; i++) {
      const scenario = playRoundCompiled(classic, seedFromString(`feature-sweep-${String(i)}`));
      if (!scenario.steps.some((s) => s.kind === 'feature-enter')) continue;
      features++;
      if (scenario.steps.some((s) => s.kind === 'feature-retrigger')) retriggers++;
      checkRoundInvariants(classic, scenario);
    }
    expect(features, 'the feature must be reachable within 20k seeds').toBeGreaterThanOrEqual(25);
    expect(retriggers, 'retriggers must be reachable').toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------- max win cap */

describe('the win cap', () => {
  it('clips the round and records it', () => {
    // A cap of 1x total bet makes clipping common enough to hit directly.
    const tiny: CompiledGame = { ...classic, maxWinCapX: 1, maxWin: classic.totalBet };
    let clipped = 0;
    for (let i = 0; i < 2000; i++) {
      const scenario = playRoundCompiled(tiny, seedFromString(`cap-${String(i)}`));
      expect(scenario.totals.win).toBeLessThanOrEqual(tiny.maxWin);
      if (scenario.steps.some((s) => s.kind === 'cap-applied')) clipped++;
    }
    expect(clipped).toBeGreaterThan(0);
  });
});

/* ---------------------------------------------------------- outcome source */

describe('LiveRngSource', () => {
  it('replays a whole session from its master seed', () => {
    const master = seedFromString('session-master');
    const a = new LiveRngSource({ game: classicAsRound, seed: master });
    const b = new LiveRngSource({ game: classicAsRound, seed: master });
    const roundsA = Array.from({ length: 50 }, () => a.nextRound());
    const roundsB = Array.from({ length: 50 }, () => b.nextRound());
    expect(JSON.stringify(roundsB)).toBe(JSON.stringify(roundsA));
    expect(a.roundsProduced).toBe(50);
  });

  it('gives every round a standalone, replayable seed', () => {
    const source = new LiveRngSource({ game: classicAsRound, seed: seedFromString('standalone') });
    for (let i = 0; i < 25; i++) {
      const round = source.nextRound();
      expect(round.provenance.mode).toBe('live-rng');
      if (round.provenance.mode !== 'live-rng') continue;
      // Replaying the round's own seed, with no session context, reproduces it.
      expect(playRoundCompiled(classic, round.provenance.seed)).toEqual(round);
    }
  });

  it('produces distinct rounds within a session', () => {
    const source = new LiveRngSource({ game: classicAsRound, seed: seedFromString('distinct') });
    const ids = new Set(Array.from({ length: 500 }, () => source.nextRound().roundId));
    expect(ids.size).toBe(500);
  });
});
