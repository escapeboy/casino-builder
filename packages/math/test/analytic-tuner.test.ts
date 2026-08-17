import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec, validateGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import minimalJson from '../../../examples/minimal-3x3.json';
import { analyticRtpForSpec } from '../src/analytic/rtp';
import { tuneAnalytic } from '../src/analytic/tuner';
import { RtpReportSchema, buildRtpReport } from '../src/report';
import { createAccumulator } from '../src/metrics';
import { applyTilt, buildTiltModel, countsOf, withStrips } from '../src/strips';
import { simulateSync } from '../src/simulate';
import { compileGame } from '@slotforge/engine-core';

const CLASSIC: ReelSlotSpec = asReelSlot(parseGameSpec(classicJson));
const MINIMAL: ReelSlotSpec = asReelSlot(parseGameSpec(minimalJson));

/** Re-weights reel composition away from the dear symbols. Deterministic. */
function detune(spec: ReelSlotSpec, configId: string, tilt: number): ReelSlotSpec {
  const model = buildTiltModel(spec);
  const config = spec.math.rtpConfigs.find((c) => c.id === configId);
  if (!config) throw new Error(`missing rtpConfig ${configId}`);
  return withStrips(
    spec,
    configId,
    applyTilt(countsOf(config.baseStrips), model, tilt),
    config.freeSpinStrips ? applyTilt(countsOf(config.freeSpinStrips), model, tilt) : null,
  );
}

describe('S3 gate — analytic tuner convergence', () => {
  it.each([
    ['classic-5x3', CLASSIC, 'standard-9650', 9650],
    ['minimal-3x3', MINIMAL, 'standard-9400', 9400],
  ] as const)('drives a detuned %s back to target', (name, spec, configId, targetBps) => {
    const detuned = detune(spec, configId, -0.25);
    expect(validateGameSpec(detuned).ok, 'the detuned spec must still be valid').toBe(true);

    const before = analyticRtpForSpec(detuned, configId).rtpBps;
    expect(
      Math.abs(before - targetBps),
      'the starting point must actually be detuned, or this proves nothing',
    ).toBeGreaterThan(100);

    const started = performance.now();
    const result = tuneAnalytic(detuned, configId);
    const elapsed = performance.now() - started;

    console.log(
      `${name}: ${(before / 100).toFixed(3)}% -> ${(result.analyticRtpBps / 100).toFixed(4)}% ` +
        `in ${String(result.iterations.length)} evaluations, ${elapsed.toFixed(0)} ms`,
    );

    expect(result.ok, result.reason).toBe(true);
    expect(Math.abs(result.analyticRtpBps - targetBps)).toBeLessThanOrEqual(5);
    expect(validateGameSpec(result.spec).ok, 'the tuned spec must be a real spec').toBe(true);

    // The search is exact, so it should land well inside the band rather than
    // creeping up on its edge. How far inside is bounded by the *achievable
    // grid*, not by the search: a single-cell swap on minimal-3x3's 3x150 strips
    // is a coarser step than on classic-5x3's 5x500, so half the tolerance is
    // the strongest claim that holds for both.
    expect(Math.abs(result.analyticRtpBps - targetBps)).toBeLessThanOrEqual(
      result.toleranceBps / 2,
    );

    // Computed, not sampled: no seed anywhere, so a rerun is bit-identical.
    const again = tuneAnalytic(detuned, configId);
    expect(again.analyticRtpBps).toBe(result.analyticRtpBps);
    expect(JSON.stringify(again.spec)).toBe(JSON.stringify(result.spec));
  });

  it('leaves an already-tuned spec alone', () => {
    // The shipped spec is in tolerance, so tuning must be a no-op — not a
    // rewrite that happens to land in the same band.
    const result = tuneAnalytic(CLASSIC, 'standard-9650');
    expect(result.ok).toBe(true);
    expect(result.iterations).toHaveLength(1);
    expect(JSON.stringify(result.spec)).toBe(JSON.stringify(CLASSIC));
  });

  it('produces a schema-valid report that states its own cross-check', () => {
    const result = tuneAnalytic(CLASSIC, 'standard-9650');
    const game = compileGame(result.spec, 'standard-9650');
    const acc = simulateSync(game, 'report-cross-check', 500_000);

    const report = buildRtpReport({
      result,
      crossCheckAccumulator: acc,
      crossCheckSeed: 'report-cross-check',
    });

    expect(RtpReportSchema.safeParse(report).success).toBe(true);
    expect(report.analytic.inTolerance).toBe(true);
    expect(report.analytic.excludesMaxWinCap).toBe(true);
    expect(report.crossCheck.rounds).toBe(500_000);
    expect(report.crossCheck.sigmas).toBeGreaterThanOrEqual(0);
    expect(report.game.specHash).toMatch(/^[0-9a-f]{64}$/);

    // The components must actually add up to the figure being certified.
    if (report.analytic.method !== 'exact-decomposition') throw new Error('expected a slot report');
    const sum =
      report.analytic.components.basePattern +
      report.analytic.components.baseTotalPay +
      report.analytic.components.feature;
    expect(sum).toBeCloseTo(report.analytic.expectedWinMinor, 9);
  });

  it('refuses to build a report from an empty cross-check', () => {
    const result = tuneAnalytic(CLASSIC, 'standard-9650');
    expect(() =>
      buildRtpReport({
        result,
        crossCheckAccumulator: createAccumulator(),
        crossCheckSeed: 'empty',
      }),
    ).toThrow();
  });
});
