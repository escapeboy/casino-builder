import { describe, it, expect } from 'vitest';
import { parseGameSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import { tuneRtp } from '../src/tuner';

describe('tune', () => {
  it('drives classic-5x3 to 96.50%', async () => {
    const spec = parseGameSpec(classicJson);
    const t0 = performance.now();
    const result = await tuneRtp(spec, 'standard-9650', {
      onIteration: (it) =>
        console.log(
          `#${String(it.iteration).padStart(2)} ${it.phase.padEnd(8)} tilt=${it.tilt.toFixed(5)} ` +
          `spins=${(it.spins/1e6).toFixed(0)}M rtp=${(it.rtpBps/100).toFixed(3)}% d=${(it.deltaBps/100).toFixed(3)}% ` +
          `${it.accepted ? 'ACCEPT' : '      '} ${it.stripDelta.slice(0,90)}`
        ),
    });
    console.log(`\n=> ${result.reason}`);
    console.log(`   ${((performance.now()-t0)/1000).toFixed(0)}s, ${result.iterations.length} iterations`);
    const m = result.verification;
    console.log(`   VI ${m.volatilityIndex.toFixed(2)} hit ${(m.hitRate*100).toFixed(2)}% feat 1/${m.featureFrequency?.toFixed(0)} maxWin ${m.maxWinX.toFixed(0)}x capped ${m.cappedRounds}`);
    expect(result.ok).toBe(true);
  }, 1800000);
});
