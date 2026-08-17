import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asDrawGame, parseGameSpec } from '@slotforge/spec';
import { buildDrawGameReport, drawGameRtp, simulateDraws } from '../src/draw-game-rtp';
import { rtpBpsOf } from '../src/metrics';

const EXAMPLES = resolve(import.meta.dirname, '../../../examples');
const load = (name: string): ReturnType<typeof asDrawGame> =>
  asDrawGame(parseGameSpec(JSON.parse(readFileSync(resolve(EXAMPLES, `${name}.json`), 'utf8'))));

const KENO = load('keno-10-spot');
const WHEEL = load('wheel-of-embers');

describe('draw-game RTP', () => {
  it('lands both fixtures on target', () => {
    const keno = drawGameRtp(KENO, 'standard-9200');
    expect(keno.rtpBps).toBeCloseTo(9200, 2);
    expect(keno.inTolerance).toBe(true);

    const wheel = drawGameRtp(WHEEL, 'standard-9400');
    expect(wheel.rtpBps).toBeCloseTo(9400, 6);
    expect(wheel.inTolerance).toBe(true);
  });

  /**
   * The wheel, not keno, is the useful cross-check target.
   *
   * Keno's return sits mostly in outcomes rarer than one in a million, so a
   * sample of any affordable size says almost nothing about it — the honest
   * measurement of a 46158x top prize needs far more rounds than a unit test
   * should take. The wheel's whole distribution is reachable in a million
   * rounds, so an engine that paid the wrong segment would show here.
   */
  it('agrees with a million played wheels', () => {
    const acc = simulateDraws(WHEEL, 'standard-9400', 'wheel-cross-check', 1_000_000);
    const analytic = drawGameRtp(WHEEL, 'standard-9400');
    expect(Math.abs(rtpBpsOf(acc) - analytic.rtpBps)).toBeLessThan(40);
  });

  it('builds a compliance report whose two sources agree', () => {
    const report = buildDrawGameReport({
      spec: WHEEL,
      rtpConfigId: 'standard-9400',
      crossCheckSeed: 'report-cross-check',
      crossCheckRounds: 500_000,
    });

    expect(report.analytic.method).toBe('exact-enumeration');
    expect(report.analytic.inTolerance).toBe(true);
    expect(report.crossCheck.agrees).toBe(true);
    if (report.rtpConfig.gameType !== 'draw-game') throw new Error('wrong config block');
    expect(report.rtpConfig.drawKind).toBe('wheel');
    expect(report.rtpConfig.outcomeCount).toBe(7);
  });

  /**
   * The regulator-facing fields sit at the same path for every game type, and
   * that is the whole reason the report is a discriminated union rather than
   * three documents. A reader must be able to pull the target, the tolerance
   * and the cap without first learning what kind of game produced them.
   */
  it('keeps the four regulator fields at their shared paths', () => {
    const report = buildDrawGameReport({
      spec: KENO,
      rtpConfigId: 'standard-9200',
      crossCheckSeed: 'paths',
      crossCheckRounds: 1000,
    });
    expect(report.rtpConfig.id).toBe('standard-9200');
    expect(report.rtpConfig.targetRtpBps).toBe(9200);
    expect(report.rtpConfig.toleranceBps).toBe(5);
    expect(report.rtpConfig.maxWinCapX).toBe(50000);
  });
});
