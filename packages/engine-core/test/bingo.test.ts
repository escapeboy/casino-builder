import { describe, expect, it } from 'vitest';
import type { Draw } from '@slotforge/spec';
import { enumerateDraw, enumeratedIds } from '../src/draw';
import { binomial } from '../src/outcome-space';
import { drawOutcomeIds } from '@slotforge/spec';

/**
 * A 5x5 card with three patterns in precedence order: full house, then the
 * middle row, then the top row. They overlap deliberately — a full house
 * contains both rows — because overlap is what inclusion–exclusion is for and
 * a test over disjoint patterns would prove almost nothing.
 */
const CARD: Draw = {
  kind: 'bingo',
  population: 75,
  calls: 30,
  cardSize: 25,
  cardCols: 5,
  patterns: [
    { id: 'full-house', label: 'Full House', cells: Array.from({ length: 25 }, (_, i) => i) },
    { id: 'middle-row', label: 'Middle Row', cells: [10, 11, 12, 13, 14] },
    { id: 'top-row', label: 'Top Row', cells: [0, 1, 2, 3, 4] },
  ],
};

const SPACE = enumerateDraw(CARD, new Map());
const waysOf = (id: string): bigint => SPACE.outcomes.find((o) => o.id === id)?.ways ?? -1n;

describe('the bingo outcome space', () => {
  it('enumerates exactly the ids the spec says it does', () => {
    expect(enumeratedIds(CARD)).toEqual(drawOutcomeIds(CARD));
  });

  it('accounts for every draw', () => {
    expect(SPACE.outcomes.reduce((sum, o) => sum + o.ways, 0n)).toBe(SPACE.totalWays);
    expect(SPACE.totalWays).toBe(binomial(75, 30));
  });

  it('never produces a negative count', () => {
    // Inclusion–exclusion alternates sign, so a mistake in the parity or the
    // union size shows up as a negative bucket rather than as a subtly wrong
    // one. `makeOutcomeSpace` would already have thrown, but stating it here
    // names what the arithmetic is at risk of.
    for (const outcome of SPACE.outcomes) {
      expect(outcome.ways >= 0n, `${outcome.id} is negative`).toBe(true);
    }
  });

  /**
   * Cross-checked against the closed form computed a different way: a single
   * pattern of `m` cells completes in `C(pop − m, calls − m)` of the draws, and
   * with 25 cells needed out of 30 calls the full house is exactly that.
   */
  it('matches the hand-computed count for the top-precedence pattern', () => {
    expect(waysOf('full-house')).toBe(binomial(75 - 25, 30 - 25));
  });

  /**
   * Precedence, as arithmetic. The middle row's bucket must be the draws that
   * complete it *minus* those that also completed the full house — which is the
   * whole reason the enumerator differences cumulative counts instead of
   * counting each pattern alone.
   */
  it('subtracts better patterns from a lower one', () => {
    const middleAlone = binomial(75 - 5, 30 - 5);
    const bothMiddleAndFull = binomial(75 - 25, 30 - 25); // full house ⊇ middle row
    expect(waysOf('middle-row')).toBe(middleAlone - bothMiddleAndFull);
  });

  it('handles overlapping patterns without double counting', () => {
    // Top row and middle row are disjoint from each other but both inside the
    // full house, so the third bucket must subtract the union of the first two.
    const topAlone = binomial(75 - 5, 30 - 5);
    const topAndMiddle = binomial(75 - 10, 30 - 10);
    const topAndFull = binomial(75 - 25, 30 - 25);
    const topAndMiddleAndFull = binomial(75 - 25, 30 - 25);
    const expected = topAlone - (topAndMiddle + topAndFull - topAndMiddleAndFull);
    expect(waysOf('top-row')).toBe(expected);
  });

  it('leaves the rest as no-pattern', () => {
    const paying = SPACE.outcomes
      .filter((o) => o.id !== 'no-pattern')
      .reduce((sum, o) => sum + o.ways, 0n);
    expect(waysOf('no-pattern')).toBe(SPACE.totalWays - paying);
  });

  /**
   * The rates, stated rather than assumed. Computed once and pinned, so a
   * change to the enumerator that keeps the buckets summing correctly but
   * redistributes them still fails here.
   *
   * A row is about 1 in 121; the full house is about 1 in 2.25 million, which is
   * why it reads as 0.000000% at six places and why the second precedence rung
   * barely differs from the third.
   */
  it('lands on the rates the arithmetic gives', () => {
    const rate = (id: string): number => (Number(waysOf(id)) / Number(SPACE.totalWays)) * 100;
    expect(rate('middle-row')).toBeCloseTo(0.825672, 5);
    expect(rate('top-row')).toBeCloseTo(0.822048, 5);
    expect(rate('no-pattern')).toBeCloseTo(98.35228, 4);
    expect(rate('full-house')).toBeLessThan(0.0001);
    // The middle row is very slightly likelier than the top row, because the
    // top row's bucket also has the middle row subtracted out of it.
    expect(waysOf('middle-row') > waysOf('top-row')).toBe(true);
  });

  it('gives an unreachable pattern zero ways rather than a negative one', () => {
    const impossible: Draw = {
      ...CARD,
      calls: 10,
      patterns: [CARD.kind === 'bingo' ? CARD.patterns[0]! : { id: 'x', label: 'x', cells: [0] }],
    };
    // A 25-cell pattern cannot complete in 10 calls.
    expect(
      enumerateDraw(impossible, new Map()).outcomes.find((o) => o.id === 'full-house')?.ways,
    ).toBe(0n);
  });
});
