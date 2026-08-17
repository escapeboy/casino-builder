import { describe, expect, it } from 'vitest';
import { compileGame, createRng, seedFromString, type CompiledGame } from '@slotforge/engine-core';
import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import minimalJson from '../../../examples/minimal-3x3.json';
import { gridCountDistribution, windowCountDistribution } from '../src/analytic/distributions';
import { analyticRtp } from '../src/analytic/rtp';
import { rtpBpsOf, summarize } from '../src/metrics';
import { simulateSync } from '../src/simulate';

const CLASSIC: ReelSlotSpec = asReelSlot(parseGameSpec(classicJson));
const MINIMAL: ReelSlotSpec = asReelSlot(parseGameSpec(minimalJson));

function waysSpec(): ReelSlotSpec {
  const raw = structuredClone(classicJson) as unknown as Record<string, unknown>;
  raw.payMode = { kind: 'ways', betUnits: 25 };
  return asReelSlot(parseGameSpec(raw));
}

/**
 * Compares analytic RTP against simulation, sized so the comparison means
 * something: the tolerance is the *simulation's* standard error times `sigmas`,
 * not a number picked to make the test pass.
 */
function expectAgreement(g: CompiledGame, rounds: number, sigmas = 4, label = ''): void {
  const analytic = analyticRtp(g);
  const acc = simulateSync(g, `analytic-check-${g.spec.id}-${g.payMode}`, rounds);
  const simulated = rtpBpsOf(acc);
  const metrics = summarize(acc, g.totalBet);
  const standardError = (metrics.volatilityIndex / 1.96 / Math.sqrt(rounds)) * 10000;
  const delta = Math.abs(analytic.rtpBps - simulated);

  console.log(
    `${label || g.spec.id}: analytic ${(analytic.rtpBps / 100).toFixed(4)}% vs ` +
      `simulated ${(simulated / 100).toFixed(4)}% over ${(rounds / 1e6).toFixed(0)}M ` +
      `(delta ${delta.toFixed(2)} bps, 1 sigma = ${standardError.toFixed(2)} bps)`,
  );

  expect(
    delta,
    `analytic and simulated RTP disagree by ${delta.toFixed(2)} bps, ` +
      `which is ${(delta / standardError).toFixed(1)} sigma of the simulation`,
  ).toBeLessThanOrEqual(sigmas * standardError);
}

describe('window and grid count distributions', () => {
  const g = compileGame(CLASSIC, 'standard-9650');
  const scatter = g.symbolIndex.get('SC')!;

  it('window distributions are proper probability distributions', () => {
    for (const strip of g.baseStrips) {
      const dist = windowCountDistribution(strip, g.rows, scatter);
      expect(dist).toHaveLength(g.rows + 1);
      const total = [...dist].reduce((a, b) => a + b, 0);
      expect(total).toBeCloseTo(1, 12);
    }
  });

  it('the grid distribution sums to one and spans every reachable count', () => {
    const dist = gridCountDistribution(g, g.baseStrips, scatter);
    expect([...dist].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(dist.length).toBe(g.cols * g.rows + 1);
    expect(dist[0]).toBeGreaterThan(0);
  });

  it('matches an empirical histogram from the engine', () => {
    // A convolution error would show up here and nowhere else.
    //
    // Stops must be drawn *independently per reel*: an earlier version of this
    // test derived every reel's stop from one counter, which walks a diagonal
    // through the joint stop space instead of sampling the product measure, and
    // reported a 3.4 point error that was entirely the test's own.
    const analytic = gridCountDistribution(g, g.baseStrips, scatter);
    const rounds = 500_000;
    const observed = new Float64Array(analytic.length);
    const rng = createRng(seedFromString('grid-count-histogram'));

    for (let i = 0; i < rounds; i++) {
      let count = 0;
      for (const strip of g.baseStrips) {
        const stop = rng.nextBelow(strip.length);
        for (let row = 0; row < g.rows; row++) {
          if (strip[(stop + row) % strip.length] === scatter) count++;
        }
      }
      observed[count] = (observed[count] ?? 0) + 1;
    }
    for (let c = 0; c < observed.length; c++) observed[c] = (observed[c] ?? 0) / rounds;

    for (let c = 0; c < analytic.length; c++) {
      const p = analytic[c] ?? 0;
      if (p < 1e-4) continue;
      // 4 sigma of a binomial proportion at this sample size.
      const tolerance = 4 * Math.sqrt((p * (1 - p)) / rounds);
      expect(
        Math.abs((observed[c] ?? 0) - p),
        `count ${String(c)}: analytic ${p.toFixed(6)}, observed ${(observed[c] ?? 0).toFixed(6)}`,
      ).toBeLessThan(tolerance);
    }
  });
});

describe('analytic RTP agrees with simulation', () => {
  it('classic-5x3 (lines, wilds, scatter pays, free spins with retrigger)', () => {
    expectAgreement(compileGame(CLASSIC, 'standard-9650'), 4_000_000, 4);
  }, 300_000);

  it('minimal-3x3 (no feature, no scatter)', () => {
    expectAgreement(compileGame(MINIMAL, 'standard-9400'), 4_000_000, 4);
  }, 300_000);

  it('ways mode', () => {
    expectAgreement(compileGame(waysSpec(), 'standard-9650'), 4_000_000, 4, 'classic-5x3 (ways)');
  }, 300_000);
});

describe('the decomposition itself', () => {
  const g = compileGame(CLASSIC, 'standard-9650');
  const result = analyticRtp(g);

  it('accounts for every component it reports', () => {
    const sum =
      result.baseSpin.patternWin + result.baseSpin.totalPayWin + (result.feature?.expectedWin ?? 0);
    expect(sum).toBeCloseTo(result.expectedWinMinor, 9);
    expect(result.rtpBps).toBeCloseTo((result.expectedWinMinor / g.totalBet) * 10000, 9);
  });

  it('is a pure function — no seeds, no drift', () => {
    const again = analyticRtp(compileGame(CLASSIC, 'standard-9650'));
    expect(again.rtpBps).toBe(result.rtpBps);
    expect(JSON.stringify(again)).toBe(JSON.stringify(result));
  });

  it('reports the feature trigger rate the simulator measures', () => {
    const acc = simulateSync(g, 'feature-rate', 2_000_000);
    const metrics = summarize(acc, g.totalBet);
    const analyticRate = 1 / (result.feature?.triggerProbability ?? 1);
    expect(
      Math.abs(analyticRate - (metrics.featureFrequency ?? 0)) / analyticRate,
      `analytic 1/${analyticRate.toFixed(1)} vs simulated 1/${(metrics.featureFrequency ?? 0).toFixed(1)}`,
    ).toBeLessThan(0.05);
  }, 300_000);

  it('reports the spins-per-trigger the simulator measures', () => {
    // Catches a Wald mistake or wrong chain bounds — E[N] is the factor the
    // whole feature term is built on.
    const acc = simulateSync(g, 'spins-per-trigger', 2_000_000);
    const metrics = summarize(acc, g.totalBet);
    const analyticSpins =
      (result.feature?.expectedSpins ?? 0) / (result.feature?.triggerProbability ?? 1);
    expect(
      Math.abs(analyticSpins - (metrics.featureSpinsPerTrigger ?? 0)) / analyticSpins,
      `analytic ${analyticSpins.toFixed(2)} vs simulated ${(metrics.featureSpinsPerTrigger ?? 0).toFixed(2)} spins/trigger`,
    ).toBeLessThan(0.05);
  }, 300_000);

  it('states that it excludes the max-win cap', () => {
    // The one term that does not decompose must be visible, not silent.
    expect(result.capExcluded).toBe(true);
  });
});
