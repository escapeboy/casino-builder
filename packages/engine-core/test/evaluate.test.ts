import { describe, expect, it } from 'vitest';
import { createEvalResult, evaluateSpin } from '../src/evaluate';
import { MINIMAL, classicGame, gridOf, makeGrid, minimalGame, waysGame } from './helpers';

const g = classicGame();
// classic-5x3: 3 rows, 5 reels, betPerUnit 5, 20 lines -> total bet 100.
// L1 is the middle row: positions [1,1,1,1,1].

function evaluate(grid: Int16Array, multiplier = 1) {
  const out = createEvalResult(true);
  evaluateSpin(g, grid, multiplier, out);
  return out;
}

describe('line evaluation', () => {
  it('pays a five-of-a-kind on the middle line', () => {
    // Middle row all H1, everything else J so no other line can pay.
    const grid = makeGrid(g, [
      ['J', 'H1', 'J'],
      ['J', 'H1', 'J'],
      ['J', 'H1', 'J'],
      ['J', 'H1', 'J'],
      ['J', 'H1', 'J'],
    ]);
    const out = evaluate(grid);
    const l1 = out.wins?.find((w) => w.id === 'L1');
    expect(l1).toMatchObject({ kind: 'line', symbolId: 'H1', count: 5, ways: 1 });
    // H1 pays 1000 coins at 5, times betPerUnit 5.
    expect(l1?.amount).toBe(1000 * 5);
  });

  it('stops the run at the first non-matching reel', () => {
    const grid = makeGrid(g, [
      ['J', 'H1', 'J'],
      ['J', 'H1', 'J'],
      ['J', 'H1', 'J'],
      ['J', 'K', 'J'],
      ['J', 'H1', 'J'],
    ]);
    const l1 = evaluate(grid).wins?.find((w) => w.id === 'L1');
    expect(l1).toMatchObject({ symbolId: 'H1', count: 3 });
    expect(l1?.amount).toBe(50 * 5);
  });

  it('substitutes wilds into a run', () => {
    const grid = makeGrid(g, [
      ['J', 'H1', 'J'],
      ['J', 'WILD', 'J'],
      ['J', 'H1', 'J'],
      ['J', 'WILD', 'J'],
      ['J', 'H1', 'J'],
    ]);
    const l1 = evaluate(grid).wins?.find((w) => w.id === 'L1');
    expect(l1).toMatchObject({ symbolId: 'H1', count: 5 });
    expect(l1?.amount).toBe(1000 * 5);
  });

  it('takes the better of the wild run and the substituted run', () => {
    // WILD WILD J J J -> as wild: 2 (no pay). As J: 5 -> 60 coins.
    const grid = makeGrid(g, [
      ['Q', 'WILD', 'Q'],
      ['Q', 'WILD', 'Q'],
      ['Q', 'J', 'Q'],
      ['Q', 'J', 'Q'],
      ['Q', 'J', 'Q'],
    ]);
    const l1 = evaluate(grid).wins?.find((w) => w.id === 'L1');
    expect(l1).toMatchObject({ symbolId: 'J', count: 5, amount: 60 * 5 });
  });

  it('prefers the wild line when the wild pays more than the substitution', () => {
    // WILD WILD WILD J J -> as wild: 3 -> 50 coins. As J: 5 -> 60 coins.
    // Add a fourth wild so the wild run (200 coins) beats the J run.
    const grid = makeGrid(g, [
      ['Q', 'WILD', 'Q'],
      ['Q', 'WILD', 'Q'],
      ['Q', 'WILD', 'Q'],
      ['Q', 'WILD', 'Q'],
      ['Q', 'J', 'Q'],
    ]);
    const l1 = evaluate(grid).wins?.find((w) => w.id === 'L1');
    expect(l1).toMatchObject({ symbolId: 'WILD', count: 4, amount: 200 * 5 });
  });

  it('never starts a line run on a scatter', () => {
    const grid = makeGrid(g, [
      ['J', 'SC', 'J'],
      ['J', 'SC', 'J'],
      ['J', 'SC', 'J'],
      ['J', 'SC', 'J'],
      ['J', 'SC', 'J'],
    ]);
    const out = evaluate(grid);
    // L1 is the middle row — five scatters sitting on it must pay nothing as a
    // line. (The top and bottom rows are five J's and pay normally; that is the
    // point of scattering only the middle row.)
    expect(out.wins?.find((w) => w.id === 'L1')).toBeUndefined();
    expect(out.wins?.find((w) => w.kind === 'scatter')?.count).toBe(5);
  });

  it('never lets a wild stand in for a scatter', () => {
    const grid = gridOf(g, 'J', {
      0: ['SC', 'J', 'J'],
      1: ['WILD', 'J', 'J'],
      2: ['SC', 'J', 'J'],
    });
    const out = evaluate(grid);
    // Three scatters would be needed to trigger; the wild must not make a third.
    expect(out.triggerCount).toBe(2);
  });
});

describe('scatter evaluation', () => {
  it('pays off the total bet, not the line bet', () => {
    const grid = gridOf(g, 'J', { 0: ['SC', 'J', 'J'], 2: ['SC', 'J', 'J'], 4: ['SC', 'J', 'J'] });
    const scatter = evaluate(grid).wins?.find((w) => w.kind === 'scatter');
    // SC pays 2 x total bet (100 minor units) at 3 scatters.
    expect(scatter).toMatchObject({ symbolId: 'SC', count: 3, amount: 2 * 100 });
  });

  it('counts scatters anywhere on the grid, including several on one reel', () => {
    const grid = gridOf(g, 'J', { 0: ['SC', 'SC', 'SC'], 2: ['SC', 'J', 'J'] });
    const out = evaluate(grid);
    expect(out.triggerCount).toBe(4);
    expect(out.wins?.find((w) => w.kind === 'scatter')?.count).toBe(4);
  });

  it('reports zero triggers on a scatterless grid', () => {
    expect(evaluate(gridOf(g, 'J')).triggerCount).toBe(0);
  });
});

describe('feature multiplier', () => {
  it('scales every win, line and scatter alike', () => {
    const grid = makeGrid(g, [
      ['J', 'H1', 'SC'],
      ['J', 'H1', 'J'],
      ['J', 'H1', 'SC'],
      ['J', 'H1', 'J'],
      ['J', 'H1', 'SC'],
    ]);
    const plain = evaluate(grid, 1);
    const tripled = evaluate(grid, 3);
    expect(tripled.win).toBe(plain.win * 3);
    expect(plain.win).toBeGreaterThan(0);
  });
});

describe('ways evaluation', () => {
  const w = waysGame();

  it('multiplies the per-reel hit counts', () => {
    const grid = makeGrid(w, [
      ['H1', 'H1', 'J'], // 2 hits
      ['H1', 'J', 'J'], // 1 hit
      ['H1', 'H1', 'H1'], // 3 hits
      ['J', 'J', 'J'], // run stops here
      ['H1', 'H1', 'H1'],
    ]);
    const out = createEvalResult(true);
    evaluateSpin(w, grid, 1, out);
    const win = out.wins?.find((x) => x.id === 'WAYS:H1');
    expect(win).toMatchObject({ kind: 'ways', count: 3, ways: 6 });
    // 3-of-a-kind H1 = 50 coins, x betPerUnit 5, x 6 ways.
    expect(win?.amount).toBe(50 * 5 * 6);
  });

  it('emits no line wins in ways mode', () => {
    const grid = makeGrid(w, [
      ['H1', 'H1', 'H1'],
      ['H1', 'H1', 'H1'],
      ['H1', 'H1', 'H1'],
      ['H1', 'H1', 'H1'],
      ['H1', 'H1', 'H1'],
    ]);
    const out = createEvalResult(true);
    evaluateSpin(w, grid, 1, out);
    expect(out.wins?.every((x) => x.kind !== 'line')).toBe(true);
  });
});

describe('a game without a feature', () => {
  const m = minimalGame();

  /**
   * Expected line amount, read from the spec rather than hardcoded.
   * These assertions previously baked in `minimal-3x3`'s payouts and went stale
   * the moment the example's paytable was rebalanced — a test failure that said
   * nothing about the evaluator.
   */
  const linePay = (symbolId: string, count: number): number => {
    const entry = MINIMAL.paytable.find((e) => e.symbolId === symbolId);
    const coins = entry?.payouts[String(count)] ?? 0;
    return coins * MINIMAL.bet.betPerUnit;
  };

  it('reports no triggers and still pays lines', () => {
    const grid = makeGrid(m, [
      ['C', 'S', 'C'],
      ['C', 'S', 'C'],
      ['C', 'S', 'C'],
    ]);
    const out = createEvalResult(true);
    evaluateSpin(m, grid, 1, out);
    expect(out.triggerCount).toBe(0);
    expect(linePay('S', 3)).toBeGreaterThan(0);
    expect(out.wins?.find((x) => x.id === 'L1')).toMatchObject({
      symbolId: 'S',
      count: 3,
      amount: linePay('S', 3),
    });
  });

  it('pays a two-of-a-kind where the paytable declares one', () => {
    const grid = makeGrid(m, [
      ['P', 'C', 'P'],
      ['P', 'C', 'P'],
      ['P', 'S', 'P'],
    ]);
    const out = createEvalResult(true);
    evaluateSpin(m, grid, 1, out);
    expect(linePay('C', 2), 'this case needs a symbol that pays at two').toBeGreaterThan(0);
    expect(out.wins?.find((x) => x.id === 'L1')).toMatchObject({
      symbolId: 'C',
      count: 2,
      amount: linePay('C', 2),
    });
  });
});
