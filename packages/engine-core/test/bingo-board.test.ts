import { describe, expect, it } from 'vitest';
import { asDrawGame, parseGameSpec, type DrawGameSpec } from '@slotforge/spec';
import { compileDraw, playDraw } from '../src/draw';
import { createRng, seedFromString } from '../src/rng';

const PATTERNS = [
  { id: 'four-corners', label: 'Four Corners', cells: [0, 4, 20, 24] },
  { id: 'middle-row', label: 'Middle Row', cells: [10, 11, 12, 13, 14] },
  { id: 'top-row', label: 'Top Row', cells: [0, 1, 2, 3, 4] },
];

/** A playable bingo game. Payouts are arbitrary; the board is what is on test. */
const SPEC: DrawGameSpec = asDrawGame(
  parseGameSpec({
    specVersion: '1.0.0',
    id: 'bingo-board-test',
    name: 'Bingo Board Test',
    gameType: 'draw-game',
    bet: { currencyMinorDigits: 2, betPerUnit: 100 },
    draw: {
      kind: 'bingo',
      population: 75,
      calls: 30,
      cardSize: 25,
      cardCols: 5,
      patterns: PATTERNS,
    },
    symbols: [{ id: 'BALL', name: 'Ball', kind: 'regular', tier: 'high', assetSlot: 'sym-ball' }],
    math: {
      defaultRtpConfig: 'test',
      rtpConfigs: [
        {
          id: 'test',
          targetRtpBps: 9000,
          toleranceBps: 100,
          volatility: 'high',
          maxWinCapX: 500,
          payoutStep: 1,
          payouts: [
            { outcomeId: 'four-corners', multiplierX: 300 },
            { outcomeId: 'middle-row', multiplierX: 40 },
            { outcomeId: 'top-row', multiplierX: 40 },
            { outcomeId: 'no-pattern', multiplierX: 0 },
          ],
        },
      ],
    },
    art: {
      themeId: 'bingo-board-test',
      description: 'A plain paper bingo card under a desk lamp, nothing else.',
      palette: {
        background: '#151515',
        primary: '#b09050',
        secondary: '#303030',
        accent: '#c05030',
        text: '#f0f0f0',
      },
      shapeGrammar: { low: 'card-pip', high: 'artifact' },
      assetSlots: [
        { id: 'sym-ball', kind: 'symbol', width: 256, height: 256 },
        { id: 'background', kind: 'background', width: 1280, height: 720 },
        { id: 'reel-frame', kind: 'frame', width: 1024, height: 576 },
        { id: 'ui-panel', kind: 'ui', width: 1280, height: 132 },
        { id: 'ui-logo', kind: 'ui', width: 512, height: 96 },
        { id: 'ui-button-spin', kind: 'ui', width: 160, height: 160 },
      ],
    },
    sound: [{ id: 'reveal', kind: 'sfx', required: true }],
    presentation: { directors: ['default'] },
    markets: [
      {
        id: 'MT',
        outcome: { mode: 'live-rng' },
        rtpConfig: 'test',
        presentation: { director: 'default', maxWinCapDisplay: 500 },
        compliance: { simSpins: '1e6', reportFormat: 'json' },
      },
    ],
  }),
);

const GAME = compileDraw(SPEC, 'test');

describe('the bingo board the engine presents', () => {
  /**
   * The honesty audit, and the only check that can catch a wrong board: the
   * certified return is computed from the outcome distribution and never looks
   * at the card, so a board showing a pattern the round did not pay for would
   * leave every other number untouched.
   *
   * The card positions are recoverable because `picked` is the card in cell
   * order — so "which cells were called" is `picked.map(n => drawn.has(n))`.
   */
  it('completes exactly the pattern it paid for, and no better one', () => {
    const rng = createRng(seedFromString('bingo-board-audit'));
    const seen = new Map<string, number>();

    for (let i = 0; i < 30000; i++) {
      const scenario = playDraw(GAME, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: 'simulated' },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');
      seen.set(step.outcomeId, (seen.get(step.outcomeId) ?? 0) + 1);

      const called = new Set(step.drawn);
      const covered = step.picked.map((n) => called.has(n));
      const complete = PATTERNS.map((p) => p.cells.every((cell) => covered[cell] === true));
      const best = complete.indexOf(true);
      const expected = best < 0 ? 'no-pattern' : (PATTERNS[best]?.id ?? '');

      expect(expected, `round ${String(i)} shows "${expected}" but paid "${step.outcomeId}"`).toBe(
        step.outcomeId,
      );
    }

    // Both paying patterns must actually occur, or the audit only ever saw
    // losing boards and proves the easy half.
    expect(seen.get('middle-row') ?? 0).toBeGreaterThan(0);
    expect(seen.get('top-row') ?? 0).toBeGreaterThan(0);
    expect(seen.get('no-pattern') ?? 0).toBeGreaterThan(0);
  });

  it('calls the declared number of balls, all distinct, all in range', () => {
    const rng = createRng(seedFromString('bingo-shape'));
    for (let i = 0; i < 3000; i++) {
      const scenario = playDraw(GAME, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: 'simulated' },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');

      expect(step.drawn.length).toBe(30);
      expect(new Set(step.drawn).size).toBe(30);
      expect(step.picked.length).toBe(25);
      expect(new Set(step.picked).size).toBe(25);
      for (const n of [...step.drawn, ...step.picked]) {
        expect(Number(n)).toBeGreaterThanOrEqual(1);
        expect(Number(n)).toBeLessThanOrEqual(75);
      }
    }
  });

  /**
   * The rate the board produces must match the rate the enumerator computed, or
   * the certified figure describes a different game from the one on screen.
   * Middle row is 1 in 121; 30,000 rounds gives about 248 with a spread near 16.
   */
  it('produces the outcomes at the rates the enumeration states', () => {
    const rng = createRng(seedFromString('bingo-rates'));
    const rounds = 30000;
    const counts = new Map<string, number>();

    for (let i = 0; i < rounds; i++) {
      const scenario = playDraw(GAME, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: 'simulated' },
      });
      const step = scenario.steps[0];
      if (step?.kind !== 'draw-reveal') continue;
      counts.set(step.outcomeId, (counts.get(step.outcomeId) ?? 0) + 1);
    }

    const total = Number(GAME.space.totalWays);
    for (const outcome of GAME.space.outcomes) {
      const expected = (Number(outcome.ways) / total) * rounds;
      if (expected < 30) continue; // too rare to say anything in 30k rounds
      const sigma = Math.sqrt(expected);
      const observed = counts.get(outcome.id) ?? 0;
      expect(
        Math.abs(observed - expected) / sigma,
        `${outcome.id}: saw ${String(observed)}, expected ${expected.toFixed(0)}`,
      ).toBeLessThan(5);
    }
  });

  it('is reproducible from its seed', () => {
    const play = (): string =>
      JSON.stringify(
        playDraw(GAME, createRng(seedFromString('same-seed')), {
          roundId: 'r1',
          provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
        }),
      );
    expect(play()).toBe(play());
  });
});
