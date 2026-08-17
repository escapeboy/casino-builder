import { describe, expect, it } from 'vitest';
import { compileGame } from '@slotforge/engine-core';
import { asReelSlot, parseGameSpec, validateGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import {
  bucketFor,
  createAccumulator,
  mergeAccumulators,
  requiredSpinsFor,
  rtpBpsOf,
  summarize,
  withinTolerance,
} from '../src/metrics';
import { planShards, shardSeed, simulateSync, SHARD_COUNT } from '../src/simulate';
import {
  applyTilt,
  buildStrip,
  buildTiltModel,
  countsOf,
  describeCountDelta,
  largestRemainder,
  stripToCounts,
  totalCells,
  withStrips,
} from '../src/strips';
import { hashSpec } from '../src/hash';
import { simulate } from '../src/worker/pool';

const SPEC: ReelSlotSpec = asReelSlot(parseGameSpec(classicJson));
const CONFIG = 'standard-9650';

describe('strip construction', () => {
  it('preserves the requested counts exactly', () => {
    const counts = { A: 12, B: 7, C: 31 };
    const strip = buildStrip(counts);
    expect(strip).toHaveLength(50);
    expect(stripToCounts(strip)).toEqual(counts);
  });

  it('is deterministic', () => {
    const counts = { A: 12, B: 7, C: 31 };
    expect(buildStrip(counts)).toEqual(buildStrip(counts));
  });

  it('spreads symbols instead of clumping them', () => {
    // Clumping matters: the visible window is `rows` consecutive strip cells,
    // so a run of identical symbols changes the joint row distribution.
    const strip = buildStrip({ A: 25, B: 25 });
    let longest = 1;
    let run = 1;
    for (let i = 1; i < strip.length; i++) {
      run = strip[i] === strip[i - 1] ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeLessThanOrEqual(3);
  });

  it('drops zero-count symbols', () => {
    expect(buildStrip({ A: 3, B: 0 })).toEqual(['A', 'A', 'A']);
  });
});

describe('largestRemainder', () => {
  it('always sums to the budget', () => {
    for (const budget of [5, 10, 97, 500]) {
      const out = largestRemainder(['a', 'b', 'c', 'd'], [1, 2, 3, 4], budget);
      expect([...out.values()].reduce((x, y) => x + y, 0)).toBe(budget);
    }
  });

  it('gives every key at least one cell', () => {
    const out = largestRemainder(['a', 'b', 'c'], [100, 1, 0.0001], 10);
    expect(Math.min(...out.values())).toBeGreaterThanOrEqual(1);
  });

  it('is deterministic under tied remainders', () => {
    const a = largestRemainder(['x', 'y', 'z'], [1, 1, 1], 10);
    const b = largestRemainder(['x', 'y', 'z'], [1, 1, 1], 10);
    expect([...a]).toEqual([...b]);
  });

  it('degrades predictably when the budget cannot honour the floor', () => {
    const out = largestRemainder(['a', 'b', 'c'], [1, 1, 1], 2);
    expect([...out.values()].reduce((x, y) => x + y, 0)).toBe(2);
  });
});

describe('the tilt knob', () => {
  const model = buildTiltModel(SPEC);
  const base = countsOf(SPEC.math.rtpConfigs[0]!.baseStrips);

  it('tunes only the regular symbols', () => {
    expect(model.tunable).toEqual(['A', 'H1', 'H2', 'H3', 'H4', 'J', 'K', 'Q']);
    expect(model.tunable).not.toContain('WILD');
    expect(model.tunable).not.toContain('SC');
  });

  it('ranks value from cheapest (-1) to dearest (+1)', () => {
    expect(model.value.get('J')).toBeCloseTo(-1, 6);
    expect(model.value.get('H1')).toBeCloseTo(1, 6);
    expect(model.value.get('K')).toBeLessThan(model.value.get('H4') ?? 0);
  });

  it('keeps every reel the same length and leaves scatter/wild untouched', () => {
    for (const tilt of [-2, -0.5, 0, 0.5, 2]) {
      const tilted = applyTilt(base, model, tilt);
      tilted.forEach((reel, i) => {
        expect(totalCells(reel)).toBe(totalCells(base[i]!));
        expect(reel.SC).toBe(base[i]!.SC);
        expect(reel.WILD).toBe(base[i]!.WILD);
      });
    }
  });

  it('is monotone: more tilt means more of the dearest symbol', () => {
    const counts = (tilt: number) =>
      applyTilt(base, model, tilt).reduce((sum, reel) => sum + (reel.H1 ?? 0), 0);
    const series = [-2, -1, 0, 1, 2].map(counts);
    for (let i = 1; i < series.length; i++) {
      expect(series[i]!).toBeGreaterThanOrEqual(series[i - 1]!);
    }
    expect(series[4]!).toBeGreaterThan(series[0]!);
  });

  it('never starves a symbol to zero', () => {
    for (const reel of applyTilt(base, model, 8)) {
      for (const id of ['J', 'Q', 'K', 'A']) expect(reel[id]).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('spec rewriting', () => {
  it('produces a spec that still validates, without mutating the original', () => {
    const model = buildTiltModel(SPEC);
    const config = SPEC.math.rtpConfigs[0]!;
    const before = JSON.stringify(SPEC);
    const tuned = withStrips(
      SPEC,
      CONFIG,
      applyTilt(countsOf(config.baseStrips), model, 0.5),
      applyTilt(countsOf(config.freeSpinStrips!), model, 0.5),
    );
    expect(JSON.stringify(SPEC)).toBe(before);
    expect(validateGameSpec(tuned).ok).toBe(true);
    expect(hashSpec(tuned)).not.toBe(hashSpec(SPEC));
  });

  it('describes count deltas in a reviewable form', () => {
    const a = [{ J: 10, Q: 10 }];
    const b = [{ J: 8, Q: 12 }];
    expect(describeCountDelta(a, b)).toBe('r0:J-2,Q+2');
    expect(describeCountDelta(a, a)).toBe('(no change)');
  });
});

describe('metrics', () => {
  it('buckets wins by multiple of the total bet', () => {
    expect(bucketFor(0, 100)).toBe(0);
    expect(bucketFor(50, 100)).toBe(1);
    expect(bucketFor(100, 100)).toBe(2);
    expect(bucketFor(100_001, 100)).toBe(13);
  });

  it('merges accumulators associatively', () => {
    const make = (win: bigint, rounds: bigint) => {
      const acc = createAccumulator();
      acc.rounds = rounds;
      acc.totalBet = rounds * 100n;
      acc.totalWin = win;
      acc.sumWinSq = win * win;
      acc.maxWin = Number(win);
      acc.histogram[2] = Number(rounds);
      return acc;
    };
    const left = mergeAccumulators(mergeAccumulators(make(10n, 1n), make(20n, 2n)), make(30n, 3n));
    const right = mergeAccumulators(make(10n, 1n), mergeAccumulators(make(20n, 2n), make(30n, 3n)));
    expect(left.totalWin).toBe(right.totalWin);
    expect(left.rounds).toBe(right.rounds);
    expect(left.histogram).toEqual(right.histogram);
  });

  it('checks tolerance exactly, in integers', () => {
    const bet = 1_000_000n;
    // 96.50% of the bet, to the minor unit.
    expect(withinTolerance(965_000n, bet, 9650, 5)).toBe(true);
    // 96.55% is exactly 5 bps out — inclusive bound.
    expect(withinTolerance(965_500n, bet, 9650, 5)).toBe(true);
    expect(withinTolerance(965_501n, bet, 9650, 5)).toBe(false);
    expect(withinTolerance(964_499n, bet, 9650, 5)).toBe(false);
  });

  it('sizes verification from the tolerance and the volatility (ADR-0006)', () => {
    // VI 10 -> sigma 5.10; +/-5 bps at 3 sigma needs ~9.4e8 rounds.
    expect(requiredSpinsFor(10, 5, 3)).toBeGreaterThan(9e8);
    expect(requiredSpinsFor(10, 5, 3)).toBeLessThanOrEqual(1e9);
    // A calm game needs far fewer, and never fewer than the 10^8 floor.
    expect(requiredSpinsFor(1, 5, 3)).toBe(100_000_000);
    // A wilder game is clamped at the 10^9 ceiling rather than growing forever.
    expect(requiredSpinsFor(50, 5, 3)).toBe(1_000_000_000);
  });

  it('reports RTP in basis points from bigint accumulators', () => {
    const acc = createAccumulator();
    acc.rounds = 1000n;
    acc.totalBet = 100_000n;
    acc.totalWin = 96_500n;
    expect(rtpBpsOf(acc)).toBeCloseTo(9650, 6);
    expect(summarize(acc, 100).rtpBps).toBeCloseTo(9650, 6);
  });
});

describe('shard planning', () => {
  it('covers exactly the requested rounds', () => {
    for (const rounds of [1, 63, 64, 65, 1_000_003]) {
      const plan = planShards('seed', rounds);
      expect(plan.reduce((sum, s) => sum + s.rounds, 0)).toBe(rounds);
      expect(plan.length).toBeLessThanOrEqual(SHARD_COUNT);
    }
  });

  it('gives every shard a distinct, stable seed', () => {
    const seeds = Array.from({ length: SHARD_COUNT }, (_, i) => shardSeed('base', i));
    expect(new Set(seeds).size).toBe(SHARD_COUNT);
    expect(shardSeed('base', 7)).toBe(seeds[7]);
  });
});

describe('simulation determinism', () => {
  it('is independent of thread count', async () => {
    const rounds = 200_000;
    const [a, b, c] = await Promise.all([
      simulate(SPEC, CONFIG, 'threads', rounds, { workers: 2 }),
      simulate(SPEC, CONFIG, 'threads', rounds, { workers: 9 }),
      simulate(SPEC, CONFIG, 'threads', rounds, { singleThreaded: true }),
    ]);
    expect(b.totalWin).toBe(a.totalWin);
    expect(c.totalWin).toBe(a.totalWin);
    expect(b.sumWinSq).toBe(a.sumWinSq);
    expect(c.histogram).toEqual(a.histogram);
    expect(a.rounds).toBe(BigInt(rounds));
  });

  it('matches the in-process reference exactly', () => {
    const g = compileGame(SPEC, CONFIG);
    const a = simulateSync(g, 'reference', 50_000);
    const b = simulateSync(g, 'reference', 50_000);
    expect(b).toEqual(a);
  });

  it('clears the 2M spins/min throughput floor', async () => {
    const rounds = 2_000_000;
    const started = performance.now();
    await simulate(SPEC, CONFIG, 'throughput', rounds);
    const perMinute = (rounds / (performance.now() - started)) * 1000 * 60;
    expect(perMinute).toBeGreaterThan(2_000_000);
  });
});
