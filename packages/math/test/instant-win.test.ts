import { describe, expect, it } from 'vitest';
import { asInstantWin, parseGameSpec } from '@slotforge/spec';
import { compileCard, createRng, playCard, seedFromString } from '@slotforge/engine-core';
import scratchJson from '../../../examples/scratch-3x3.json';
import { instantWinRtp, solveLosingWeight } from '../src/instant-win-rtp';

const SCRATCH = asInstantWin(parseGameSpec(scratchJson));

describe('instant-win RTP', () => {
  it('computes the fixture exactly on target', () => {
    const rtp = instantWinRtp(SCRATCH, 'standard-9500');
    expect(rtp.rtpBps).toBe(9500);
    expect(rtp.deltaBps).toBe(0);
    expect(rtp.inTolerance).toBe(true);
  });

  /**
   * The claim that makes this game type cheap: the closed form is not an
   * approximation of the engine, it *is* the engine's distribution. A million
   * cards should land within sampling noise of it — and if the panel filler
   * ever paid a card the draw did not choose, this is where it would show.
   */
  it('agrees with a million played cards', () => {
    const game = compileCard(SCRATCH, 'standard-9500');
    const rounds = 1_000_000;
    const rng = createRng(seedFromString('instant-win-cross-check'));

    let win = 0;
    let hits = 0;
    for (let i = 0; i < rounds; i++) {
      const scenario = playCard(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: rng.state() },
      });
      win += scenario.totals.win;
      if (scenario.totals.win > 0) hits++;
    }

    const simulatedBps = (win / (rounds * game.totalBet)) * 10000;
    const analytic = instantWinRtp(SCRATCH, 'standard-9500');

    // Loose by design: one million cards of a 100x top prize is a noisy sample,
    // and the point is to catch a filler that pays the wrong card, not to
    // re-measure a number that is already exact.
    expect(Math.abs(simulatedBps - analytic.rtpBps)).toBeLessThan(60);
    expect(Math.abs(hits / rounds - analytic.hitRate)).toBeLessThan(0.002);
  });

  it('solves the losing weight for a target', () => {
    const paying = [
      { weight: 200000, multiplierX: 2 },
      { weight: 60000, multiplierX: 5 },
      { weight: 10000, multiplierX: 20 },
      { weight: 500, multiplierX: 100 },
    ];
    const solved = solveLosingWeight(paying, 9500);
    expect(solved.weightTotal).toBe(1000000);
    expect(solved.losingWeight).toBe(729500);
  });
});

describe('the card the engine lays out', () => {
  const game = compileCard(SCRATCH, 'standard-9500');

  it('never shows a match the round did not pay for', () => {
    const rng = createRng(seedFromString('layout-audit'));
    for (let i = 0; i < 20000; i++) {
      const scenario = playCard(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: rng.state() },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'card-reveal') throw new Error('expected a card-reveal step');

      const counts = new Map<string, number>();
      for (const column of step.panels) {
        for (const id of column) counts.set(id, (counts.get(id) ?? 0) + 1);
      }

      for (const [id, count] of counts) {
        const paid = id === step.matchSymbolId;
        expect(
          count >= game.matchCount,
          `round ${String(i)} shows ${String(count)}x "${id}" but paid ${String(step.win)}`,
        ).toBe(paid);
      }

      // A losing card must show no match at all, and a winning one exactly the
      // symbol it paid on.
      expect(step.matched.length).toBe(step.matchSymbolId ? game.matchCount : 0);
      expect(step.win > 0).toBe(step.matchSymbolId !== null);
    }
  });

  it('is reproducible from its seed', () => {
    const play = (): string =>
      JSON.stringify(
        playCard(game, createRng(seedFromString('same-seed')), {
          roundId: 'r1',
          provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
        }),
      );
    expect(play()).toBe(play());
  });
});
