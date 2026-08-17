import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import { compileGame, createRng, runRound, seedFromString } from '@slotforge/engine-core';
import classicJson from '../../../examples/classic-5x3.json';
import { analyticRtp } from '../src/analytic/rtp';
import { rtpBpsPreciseOf, summarize } from '../src/metrics';
import { simulate } from '../src/worker/pool';

/**
 * `classic-5x3` converted to a megaways grid: same strips, same paytable, but
 * each reel draws its height from two to five each spin.
 *
 * Paylines cannot survive the conversion — a payline reads row `r` on every
 * reel and a reel may not have one — so the fixture switches to `megaways`,
 * which is the pay mode's whole reason for existing.
 */
function megaways(heights: { rows: number; weight: number }[]): ReelSlotSpec {
  const raw = structuredClone(classicJson) as Record<string, unknown>;
  (raw.grid as Record<string, number>).rows = 5;
  raw.payMode = { kind: 'megaways', betUnits: 20, heights };
  return asReelSlot(parseGameSpec(raw));
}

const HEIGHTS = [
  { rows: 2, weight: 1 },
  { rows: 3, weight: 2 },
  { rows: 4, weight: 2 },
  { rows: 5, weight: 1 },
];

describe('a megaways grid', () => {
  /**
   * The claim ADR-0014 records and this proves: variable reel heights do not
   * cost the exact method. Reels stay independent, so a height is one more
   * thing to average over per reel — and if that were wrong, the decomposition
   * and the engine would disagree here and nowhere else.
   */
  it('agrees with simulation on a variable-height grid', async () => {
    const spec = megaways(HEIGHTS);
    const analytic = analyticRtp(compileGame(spec, 'standard-9650'));
    const acc = await simulate(spec, 'standard-9650', 'megaways-cross-check', 4_000_000);
    const simulated = rtpBpsPreciseOf(acc);

    // Sigma from the sample, not a guessed volatility index. This fixture is a
    // lines paytable run as ways, so it returns over 800% and its per-round
    // spread is nothing like a shipping game's — a hardcoded VI of 10 called a
    // 1.5-sigma agreement a failure.
    const metrics = summarize(acc, compileGame(spec, 'standard-9650').totalBet);
    const sigma = (metrics.volatilityIndex / 1.96 / Math.sqrt(Number(acc.rounds))) * 10000;
    expect(
      Math.abs(analytic.rtpBps - simulated),
      `analytic ${analytic.rtpBps.toFixed(4)} vs simulated ${simulated.toFixed(4)} ` +
        `(1 sigma ~ ${sigma.toFixed(1)} bps)`,
    ).toBeLessThan(4 * sigma);
  }, 120_000);

  /**
   * A single-height table must reproduce the fixed-grid answer exactly. This is
   * the degenerate case, and it is the check that the averaging was folded in
   * rather than bolted on — a formula that only happens to work for more than
   * one height would be a different formula.
   */
  it('reduces to the fixed-grid decomposition when every reel is one height', () => {
    const varied = megaways([{ rows: 3, weight: 5 }]);
    const fixed = (() => {
      const raw = structuredClone(classicJson) as Record<string, unknown>;
      raw.payMode = { kind: 'ways', betUnits: 20 };
      return asReelSlot(parseGameSpec(raw));
    })();

    const a = analyticRtp(compileGame(varied, 'standard-9650')).rtpBps;
    const b = analyticRtp(compileGame(fixed, 'standard-9650')).rtpBps;
    expect(a).toBeCloseTo(b, 9);
  });

  it('draws heights inside the declared set, and varies them', () => {
    const game = compileGame(megaways(HEIGHTS), 'standard-9650');
    const allowed = new Set(HEIGHTS.map((h) => h.rows));
    const seen = new Set<number>();

    for (let i = 0; i < 500; i++) {
      const seed = seedFromString(`heights#${String(i)}`);
      const scenario = runRound(game, createRng(seed), {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed },
      });
      const step = scenario.steps[0];
      if (!step || !('grid' in step)) continue;
      for (const column of step.grid) {
        expect(
          allowed.has(column.length),
          `height ${String(column.length)} was never declared`,
        ).toBe(true);
        seen.add(column.length);
      }
    }

    // All four heights must actually occur, or the fixture is a fixed grid
    // wearing a megaways label and every assertion above proves nothing.
    expect(seen.size).toBe(allowed.size);
  });

  it('varies the ways count from spin to spin', () => {
    const game = compileGame(megaways(HEIGHTS), 'standard-9650');
    const counts = new Set<number>();

    for (let i = 0; i < 300; i++) {
      const seed = seedFromString(`ways#${String(i)}`);
      const scenario = runRound(game, createRng(seed), {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed },
      });
      const step = scenario.steps[0];
      if (!step || !('grid' in step)) continue;
      counts.add(step.grid.reduce((product, column) => product * column.length, 1));
    }

    expect(counts.size, 'every spin offered the same number of ways').toBeGreaterThan(5);
    expect(Math.max(...counts)).toBeLessThanOrEqual(5 ** 5);
  });
});
