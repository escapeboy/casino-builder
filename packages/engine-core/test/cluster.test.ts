import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import { compileGame, type CompiledGame } from '../src/compile';
import { createEvalResult, evaluateSpin } from '../src/evaluate';
import { createRng, seedFromString } from '../src/rng';
import { runRound } from '../src/round';

/** `classic-5x3` paying clusters of five or more instead of paylines. */
function clustering(minCluster = 5): ReelSlotSpec {
  const raw = structuredClone(classicJson) as Record<string, unknown>;
  raw.payMode = { kind: 'cluster', betUnits: 20, minCluster };
  // Cluster paytables are keyed by cluster size, which can exceed the reel
  // count — the whole reason `payoutStride` exists.
  raw.paytable = [
    { symbolId: 'H1', payouts: { '5': 20, '8': 90, '12': 500 }, paysOn: 'line' },
    { symbolId: 'H2', payouts: { '5': 12, '8': 55, '12': 300 }, paysOn: 'line' },
    { symbolId: 'H3', payouts: { '5': 8, '8': 34, '12': 180 }, paysOn: 'line' },
    { symbolId: 'H4', payouts: { '5': 6, '8': 24, '12': 120 }, paysOn: 'line' },
    { symbolId: 'A', payouts: { '5': 4, '8': 16, '12': 80 }, paysOn: 'line' },
    { symbolId: 'K', payouts: { '5': 3, '8': 12, '12': 60 }, paysOn: 'line' },
    { symbolId: 'Q', payouts: { '5': 2, '8': 9, '12': 45 }, paysOn: 'line' },
    { symbolId: 'J', payouts: { '5': 2, '8': 7, '12': 35 }, paysOn: 'line' },
    { symbolId: 'SC', payouts: { '3': 2, '4': 10, '5': 50 }, paysOn: 'total' },
  ];
  return asReelSlot(parseGameSpec(raw));
}

const GAME = compileGame(clustering(), 'standard-9650');

/** Lays a grid out by symbol id, column-major, and evaluates it. */
function evaluate(g: CompiledGame, columns: string[][]): ReturnType<typeof createEvalResult> {
  const grid = new Int16Array(g.cells);
  columns.forEach((column, col) => {
    column.forEach((id, row) => {
      grid[col * g.rows + row] = g.symbolIndex.get(id) ?? 0;
    });
  });
  const out = createEvalResult(true);
  evaluateSpin(g, grid, 1, out);
  return out;
}

describe('cluster pays', () => {
  it('pays a connected group and ignores a scattered one', () => {
    const connected = evaluate(GAME, [
      ['H1', 'H1', 'J'],
      ['H1', 'H1', 'Q'],
      ['H1', 'K', 'Q'],
      ['A', 'K', 'Q'],
      ['A', 'K', 'J'],
    ]);
    const cluster = connected.wins?.find((w) => w.id.startsWith('CLUSTER:H1'));
    expect(cluster?.count, 'five adjacent H1 should form one cluster').toBe(5);

    // The same five H1 cells, no two touching.
    const scattered = evaluate(GAME, [
      ['H1', 'J', 'H1'],
      ['Q', 'K', 'Q'],
      ['H1', 'J', 'H1'],
      ['Q', 'K', 'Q'],
      ['H1', 'J', 'A'],
    ]);
    expect(scattered.wins?.some((w) => w.id.startsWith('CLUSTER:H1'))).toBe(false);
  });

  it('does not pay a group below the minimum', () => {
    const result = evaluate(GAME, [
      ['H1', 'H1', 'J'],
      ['H1', 'H1', 'Q'],
      ['K', 'K', 'Q'],
      ['A', 'A', 'Q'],
      ['A', 'A', 'J'],
    ]);
    expect(result.wins?.some((w) => w.id.startsWith('CLUSTER:H1'))).toBe(false);
  });

  /**
   * A cluster larger than the grid is wide is the case that motivated
   * `payoutStride`. Clamping to the reel count would pay a twelve-cell cluster
   * exactly like a five-cell one — a plausible number, quietly wrong.
   */
  it('pays a cluster larger than the grid is wide at its own rung', () => {
    const big = evaluate(GAME, [
      ['H1', 'H1', 'H1'],
      ['H1', 'H1', 'H1'],
      ['H1', 'H1', 'H1'],
      ['H1', 'H1', 'H1'],
      ['J', 'Q', 'K'],
    ]);
    const cluster = big.wins?.find((w) => w.id.startsWith('CLUSTER:H1'));
    expect(cluster?.count).toBe(12);
    // The 12-rung is 500 coins; the 5-rung is 20. If the size were clamped to
    // the reel count this would read 20.
    expect(cluster?.amount).toBe(500 * GAME.betPerUnit);
  });

  /**
   * A wild belongs to a cluster of every symbol it substitutes for, so the
   * `seen` mask has to reset per symbol. Sharing one mask across symbols would
   * make the answer depend on which symbol happened to be evaluated first.
   */
  it('lets a wild join a cluster of more than one symbol', () => {
    const result = evaluate(GAME, [
      ['H1', 'H1', 'H2'],
      ['H1', 'WILD', 'H2'],
      ['H1', 'H2', 'H2'],
      ['J', 'Q', 'K'],
      ['J', 'Q', 'K'],
    ]);
    const h1 = result.wins?.find((w) => w.id.startsWith('CLUSTER:H1'));
    const h2 = result.wins?.find((w) => w.id.startsWith('CLUSTER:H2'));
    expect(h1?.count, 'four H1 plus the wild').toBe(5);
    expect(h2?.count, 'four H2 plus the same wild').toBe(5);
  });

  /**
   * A block of pure wilds has no symbol to be a cluster *of*. Paying it would
   * award the same cells once for every symbol the wild substitutes for.
   */
  it('does not pay a cluster made only of wilds', () => {
    // The wild block has to be walled off by the *scatter*, which no wild
    // substitutes for. An earlier version of this test used regular symbols as
    // the wall and they simply joined the cluster — correctly, and the test was
    // the thing that was wrong.
    const result = evaluate(GAME, [
      ['WILD', 'WILD', 'WILD'],
      ['WILD', 'WILD', 'SC'],
      ['SC', 'SC', 'SC'],
      ['J', 'Q', 'K'],
      ['J', 'Q', 'K'],
    ]);
    expect(result.wins?.some((w) => w.id.startsWith('CLUSTER:'))).toBe(false);
  });

  it('is reproducible from its seed and pays something over a sample', () => {
    let paid = 0;
    for (let i = 0; i < 3000; i++) {
      const seed = seedFromString(`cluster#${String(i)}`);
      const scenario = runRound(GAME, createRng(seed), {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed },
      });
      if (scenario.totals.win > 0) paid++;
    }
    expect(paid, 'no cluster ever paid in 3000 rounds').toBeGreaterThan(0);

    const once = JSON.stringify(
      runRound(GAME, createRng(seedFromString('same')), {
        roundId: 'r1',
        provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
      }),
    );
    const twice = JSON.stringify(
      runRound(GAME, createRng(seedFromString('same')), {
        roundId: 'r1',
        provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
      }),
    );
    expect(once).toBe(twice);
  });
});
