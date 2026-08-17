import { describe, expect, it } from 'vitest';
import { isAwardingStep, rawWinOf, type RoundScenario, type RoundStep } from '../src/scenario';

/**
 * One sample of every step kind the contract declares.
 *
 * Adding a kind to `RoundStep` without adding it here fails to compile, which
 * is the point: the parity test below can only be honest if this list is
 * exhaustive.
 */
const SAMPLES: { [K in RoundStep['kind']]: Extract<RoundStep, { kind: K }> } = {
  'base-spin': { kind: 'base-spin', index: 0, stops: [0], grid: [['A']], wins: [], win: 25 },
  'free-spin': {
    kind: 'free-spin',
    index: 1,
    stops: [0],
    grid: [['A']],
    wins: [],
    win: 40,
    spinNumber: 1,
    spinsRemaining: 4,
    multiplier: 2,
  },
  'feature-enter': {
    kind: 'feature-enter',
    index: 2,
    featureId: 'free-spins',
    triggerCount: 3,
    spinsAwarded: 5,
  },
  'feature-retrigger': {
    kind: 'feature-retrigger',
    index: 3,
    featureId: 'free-spins',
    triggerCount: 3,
    spinsAwarded: 5,
    totalSpins: 10,
  },
  'feature-exit': {
    kind: 'feature-exit',
    index: 4,
    featureId: 'free-spins',
    spinsPlayed: 5,
    featureWin: 65,
  },
  'cap-applied': { kind: 'cap-applied', index: 5, rawWin: 999, cappedWin: 500, capX: 5 },
  'card-reveal': {
    kind: 'card-reveal',
    index: 0,
    panels: [
      ['A', 'B'],
      ['A', 'C'],
      ['A', 'D'],
    ],
    matchSymbolId: 'A',
    matched: [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
    prizeId: 'p1',
    win: 300,
  },
  cascade: {
    kind: 'cascade',
    index: 0,
    cascadeNumber: 1,
    cleared: [
      [0, 0],
      [1, 0],
    ],
    grid: [['A'], ['B']],
    wins: [],
    multiplier: 2,
    win: 80,
  },
  'hold-respin': {
    kind: 'hold-respin',
    index: 0,
    respinNumber: 1,
    respinsRemaining: 2,
    grid: [['A'], ['COIN']],
    locked: [{ position: [1, 0], multiplierX: 5 }],
    landed: [[1, 0]],
  },
  'hold-award': {
    kind: 'hold-award',
    index: 1,
    lockedCount: 1,
    filledGrid: false,
    win: 500,
  },
  'draw-reveal': {
    kind: 'draw-reveal',
    index: 0,
    drawn: ['7', '12', '31'],
    picked: ['7', '31', '44'],
    matched: ['7', '31'],
    outcomeId: 'hit-2',
    win: 150,
  },
};

describe('the round contract', () => {
  /**
   * The hazard this guards: a new step kind that carries a `win` but is not
   * listed in `isAwardingStep` does not break anything loudly — `rawWinOf`
   * simply skips it and the round under-reports. That is the worst possible
   * failure mode for a money total, so it gets a test rather than a comment.
   */
  it('treats every step carrying a win as awarding', () => {
    for (const step of Object.values(SAMPLES)) {
      const carriesWin = 'win' in step;
      expect(
        isAwardingStep(step),
        `step "${step.kind}" ${carriesWin ? 'carries a win but is not awarding' : 'is awarding but carries no win'}`,
      ).toBe(carriesWin);
    }
  });

  it('sums awarding steps and nothing else', () => {
    // Not a playable round — no game mixes spins with a scratch card. It is
    // every step kind at once on purpose, so the sum is exercised against the
    // whole union rather than against one game type's subset.
    const scenario: RoundScenario = {
      contractVersion: 'round-scenario/2.0.0',
      gameType: 'reel-slot',
      gameId: 'test',
      roundId: 'r1',
      provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
      steps: Object.values(SAMPLES),
      totals: { bet: 100, win: 1095 },
    };

    // 25 + 40 from the spins, 300 from the card, 150 from the draw, 80 from the
    // cascade, 500 from the hold-and-spin award. `feature-exit`'s 65,
    // `cap-applied`'s figures and every `hold-respin` board are restatements of
    // money already counted, and must not be added again.
    expect(rawWinOf(scenario)).toBe(1095);
  });
});
