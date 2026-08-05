import { describe, expect, it } from 'vitest';
import { parseGameSpec, validateGameSpec, type GameSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import { requiredSpinsFor, withinTolerance } from '../src/metrics';
import { RtpReportSchema, buildRtpReport } from '../src/report';
import { applyTilt, buildTiltModel, countsOf, withStrips } from '../src/strips';
import { tuneRtp } from '../src/tuner';
import { simulate } from '../src/worker/pool';

const SPEC: GameSpec = parseGameSpec(classicJson);
const CONFIG = 'standard-9650';
const ITERATION_SPINS = 10_000_000;
const MAX_ITERATIONS = 50;

/**
 * Deliberately detunes the shipped strips by re-weighting reel composition
 * away from the dear symbols. Deterministic, and large enough that the tuner
 * has real work to do (several hundred bps off target).
 */
function detune(spec: GameSpec, tilt: number): GameSpec {
  const model = buildTiltModel(spec);
  const config = spec.math.rtpConfigs.find((c) => c.id === CONFIG);
  if (!config) throw new Error(`missing rtpConfig ${CONFIG}`);
  return withStrips(
    spec,
    CONFIG,
    applyTilt(countsOf(config.baseStrips), model, tilt),
    config.freeSpinStrips ? applyTilt(countsOf(config.freeSpinStrips), model, tilt) : null,
  );
}

describe('S3 gate — RTP tuner convergence', () => {
  it('drives a detuned classic-5x3 back to 96.50% and verifies independently', async () => {
    const detuned = detune(SPEC, -0.25);
    expect(validateGameSpec(detuned).ok, 'the detuned spec must still be a valid spec').toBe(true);

    const before = await simulate(detuned, CONFIG, 'detune-check', ITERATION_SPINS);
    const beforeBps = Number((before.totalWin * 1000000n) / before.totalBet) / 100;
     
    console.log(`detuned start: ${(beforeBps / 100).toFixed(3)}%`);
    expect(
      Math.abs(beforeBps - 9650),
      'the starting point must actually be detuned, or this proves nothing',
    ).toBeGreaterThan(100);

    const result = await tuneRtp(detuned, CONFIG, {
      iterationSpins: ITERATION_SPINS,
      maxIterations: MAX_ITERATIONS,
      onIteration: (it) => {
         
        console.log(
          `#${String(it.iteration).padStart(2)} ${it.phase.padEnd(7)} tilt=${it.tilt.toFixed(5)} ` +
            `n=${(it.spins / 1e6).toFixed(0)}M rtp=${(it.rtpBps / 100).toFixed(3)}% ` +
            `delta=${(it.deltaBps / 100).toFixed(3)}% +/-${(it.standardErrorBps / 100).toFixed(3)}%` +
            `${it.accepted ? ' ACCEPT' : ''}`,
        );
      },
    });

     
    console.log(result.reason);

    // --- the gate's own conditions -----------------------------------------

    expect(result.iterations.length, 'must converge within the iteration budget').toBeLessThanOrEqual(
      MAX_ITERATIONS,
    );

    const coarse = result.iterations.filter((i) => i.phase === 'bracket' || i.phase === 'bisect');
    expect(coarse.length, 'the coarse search must run at all').toBeGreaterThan(0);
    for (const iteration of coarse) {
      expect(iteration.spins, 'coarse iterations run at 10^7 spins').toBe(ITERATION_SPINS);
    }

    // Verification is sized so +/-0.05% is a >=3 sigma claim, not noise (ADR-0006).
    const required = requiredSpinsFor(result.verification.volatilityIndex, result.toleranceBps, 3);
    expect(result.verifySpins).toBeGreaterThanOrEqual(Math.min(required, 1_000_000_000));
    expect(result.verification.rounds).toBe(result.verifySpins);

    expect(result.ok, result.reason).toBe(true);
    expect(Math.abs(result.verifiedRtpBps - 9650)).toBeLessThanOrEqual(5);

    // The verification seed must not be the seed the strips were fitted to.
    const verify = result.iterations.find((i) => i.phase === 'verify');
    const fitted = result.iterations.filter((i) => i.phase !== 'verify');
    expect(verify).toBeDefined();
    expect(fitted.every((i) => i.seed !== verify?.seed)).toBe(true);

    // --- the report ---------------------------------------------------------

    const report = buildRtpReport({
      result,
      iterationSpins: ITERATION_SPINS,
      tuningSeed: 'slotforge-tune',
      verificationSeed: 'slotforge-verify',
    });
    expect(RtpReportSchema.safeParse(report).success).toBe(true);
    expect(report.verification.inTolerance).toBe(true);
    expect(report.verification.toleranceInSigmas).toBeGreaterThanOrEqual(2.9);
    expect(report.tuning.iterations.length).toBe(result.iterations.length);
    expect(report.game.specHash).toMatch(/^[0-9a-f]{64}$/);

    // The tuned spec is a real spec, not a half-rewritten one.
    expect(validateGameSpec(result.spec).ok).toBe(true);
  });
});

describe('S3 gate — the shipped example is in tolerance', () => {
  it('verifies examples/classic-5x3.json at full precision on an unrelated seed', async () => {
    const config = SPEC.math.rtpConfigs.find((c) => c.id === CONFIG);
    if (!config) throw new Error('missing rtpConfig');

    const probe = await simulate(SPEC, CONFIG, 'shipped-probe', 100_000_000);
    const { summarize } = await import('../src/metrics');
    const probeMetrics = summarize(probe, SPEC.bet.betPerUnit * 20);
    const rounds = requiredSpinsFor(probeMetrics.volatilityIndex, config.toleranceBps, 3);

    const acc = await simulate(SPEC, CONFIG, 'shipped-verify', rounds);
    const bps = Number((acc.totalWin * 1000000n) / acc.totalBet) / 100;
     
    console.log(
      `shipped classic-5x3: ${(bps / 100).toFixed(3)}% over ${String(rounds)} rounds ` +
        `(VI ${probeMetrics.volatilityIndex.toFixed(2)})`,
    );

    expect(
      withinTolerance(acc.totalWin, acc.totalBet, config.targetRtpBps, config.toleranceBps),
      `shipped spec measured ${(bps / 100).toFixed(3)}%, target ${(config.targetRtpBps / 100).toFixed(2)}%`,
    ).toBe(true);
  });
});
