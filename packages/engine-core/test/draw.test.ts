import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asDrawGame, drawOutcomeIds, parseGameSpec, payoutMap, type Draw } from '@slotforge/spec';
import { compileDraw, enumeratedIds, enumerateDraw, playDraw } from '../src/draw';
import { createRng, seedFromString } from '../src/rng';

const EXAMPLES = resolve(import.meta.dirname, '../../../examples');
const load = (name: string): ReturnType<typeof asDrawGame> =>
  asDrawGame(parseGameSpec(JSON.parse(readFileSync(resolve(EXAMPLES, `${name}.json`), 'utf8'))));

const KENO = load('keno-10-spot');
const WHEEL = load('wheel-of-embers');
const ROULETTE = load('roulette-single-zero');
const DICE = load('dice-3d10');

describe('the enumerated outcome space', () => {
  /**
   * The two halves of the enumeration have to agree, and they live in different
   * packages: `drawOutcomeIds` in the spec, where the semantic rules can reach
   * it without a bigint binomial, and the real enumerator here, where the engine
   * samples from it. Nothing but this test stops them drifting, and the drift
   * would be silent — a paytable checked against one list and paid against the
   * other.
   */
  it.each<[string, Draw]>([
    ['keno', KENO.draw],
    ['wheel', WHEEL.draw],
    ['roulette', ROULETTE.draw],
    ['dice', DICE.draw],
    ['a one-pick keno', { kind: 'keno', population: 10, picks: 1, draws: 3 }],
    ['a keno drawing more than it holds', { kind: 'keno', population: 20, picks: 4, draws: 12 }],
    ['a single die', { kind: 'dice', count: 1, sides: 6 }],
    ['six twenty-sided dice', { kind: 'dice', count: 6, sides: 20 }],
  ])('enumerates exactly the ids the spec says it does (%s)', (_label, draw) => {
    expect(enumeratedIds(draw)).toEqual(drawOutcomeIds(draw));
  });

  it('partitions keno over the full draw space', () => {
    const space = enumerateDraw(KENO.draw, new Map());
    const summed = space.outcomes.reduce((sum, o) => sum + o.ways, 0n);
    expect(summed).toBe(space.totalWays);
  });

  it('gives a wheel segment exactly its declared weight', () => {
    const space = enumerateDraw(WHEEL.draw, new Map());
    for (const segment of WHEEL.draw.kind === 'wheel' ? WHEEL.draw.segments : []) {
      const outcome = space.outcomes.find((o) => o.id === segment.id);
      expect(outcome?.ways).toBe(BigInt(segment.weight));
    }
  });
});

describe('the draw the engine presents', () => {
  const game = compileDraw(KENO, 'standard-9200');
  const payouts = payoutMap(game.config);

  /**
   * The keno equivalent of the scratch card's layout audit.
   *
   * A player counts the balls. If the board shows six of their numbers and the
   * round paid for five, the game has lied — and unlike a wrong RTP, nothing
   * downstream would notice, because the certified figure is computed from the
   * outcome distribution and never looks at the board at all. That makes this
   * the only place the presentation's honesty is actually checked.
   */
  it('never shows a hit count the round was not paid for', () => {
    const rng = createRng(seedFromString('keno-layout-audit'));

    for (let i = 0; i < 20000; i++) {
      const scenario = playDraw(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: rng.state() },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');

      const picked = new Set(step.picked);
      const shown = step.drawn.filter((n) => picked.has(n));
      const paidFor = Number(step.outcomeId.slice('hit-'.length));

      expect(shown.length, `round ${String(i)} shows ${String(shown.length)} hits`).toBe(paidFor);
      expect(step.matched).toEqual(shown);
      expect(step.win).toBe(Math.round((payouts.get(step.outcomeId) ?? 0) * game.totalBet));
    }
  });

  it('draws the declared number of balls, all distinct, all in range', () => {
    const rng = createRng(seedFromString('keno-shape-audit'));
    const draw = KENO.draw;
    if (draw.kind !== 'keno') throw new Error('fixture changed shape');

    for (let i = 0; i < 2000; i++) {
      const scenario = playDraw(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: rng.state() },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');

      expect(step.drawn.length).toBe(draw.draws);
      expect(step.picked.length).toBe(draw.picks);
      expect(new Set(step.drawn).size).toBe(draw.draws);
      expect(new Set(step.picked).size).toBe(draw.picks);
      for (const n of [...step.drawn, ...step.picked]) {
        expect(Number(n)).toBeGreaterThanOrEqual(1);
        expect(Number(n)).toBeLessThanOrEqual(draw.population);
      }
    }
  });

  it('is reproducible from its seed', () => {
    const play = (): string =>
      JSON.stringify(
        playDraw(game, createRng(seedFromString('same-seed')), {
          roundId: 'r1',
          provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
        }),
      );
    expect(play()).toBe(play());
  });

  /**
   * The keno space is 3.5e18 wide, past what one 32-bit draw can address. The
   * selector therefore builds a wide value out of several words and rejects the
   * ragged tail; if it fell back to a modulo the low outcomes would be very
   * slightly over-represented, which is the kind of bias that survives every
   * test except one that counts.
   */
  it('selects across the whole space without favouring the low outcomes', () => {
    const rng = createRng(seedFromString('keno-uniformity'));
    const counts = new Map<string, number>();
    const rounds = 200_000;

    for (let i = 0; i < rounds; i++) {
      const scenario = playDraw(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: 'simulated' },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');
      counts.set(step.outcomeId, (counts.get(step.outcomeId) ?? 0) + 1);
    }

    const space = enumerateDraw(KENO.draw, new Map());
    const total = Number(space.totalWays);
    for (const outcome of space.outcomes) {
      const expected = (Number(outcome.ways) / total) * rounds;
      if (expected < 500) continue; // too rare to say anything in 200k rounds
      const seen = counts.get(outcome.id) ?? 0;
      const sigma = Math.sqrt(expected);
      expect(
        Math.abs(seen - expected) / sigma,
        `${outcome.id}: saw ${String(seen)}, expected ${expected.toFixed(0)}`,
      ).toBeLessThan(5);
    }
  });
});

describe('roulette', () => {
  const game = compileDraw(ROULETTE, 'single-zero');

  it('is the textbook 36/37 on every bet the table offers', () => {
    // The property that makes a single-zero wheel worth modelling this way: the
    // house edge is identical across bets, so which bet the round places cannot
    // move the certified figure. If a future brief broke that — an American
    // wheel's five-number bet does — this test is what would say so.
    const space = enumerateDraw(ROULETTE.draw, payoutMap(game.config));
    const bets = ROULETTE.draw.kind === 'roulette' ? ROULETTE.draw.bets : [];
    for (const bet of bets) {
      const win = space.outcomes.find((o) => o.id === `${bet.id}-win`);
      const lose = space.outcomes.find((o) => o.id === `${bet.id}-lose`);
      const total = (win?.ways ?? 0n) + (lose?.ways ?? 0n);
      const returned = (Number(win?.ways ?? 0n) / Number(total)) * (win?.multiplierX ?? 0);
      expect(returned, `bet "${bet.id}"`).toBeCloseTo(36 / 37, 12);
    }
  });

  it('lands inside the bet on a win and outside it on a loss', () => {
    const rng = createRng(seedFromString('roulette-audit'));

    for (let i = 0; i < 20000; i++) {
      const scenario = playDraw(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: rng.state() },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');

      const landed = step.drawn[0];
      const covered = new Set(step.picked);
      const won = step.outcomeId.endsWith('-win');

      // The pocket the marble shows must agree with the outcome the round was
      // paid for. A wheel that landed on red while paying a losing red bet is
      // the roulette-shaped version of the card that shows three of a kind and
      // pays nothing.
      expect(landed !== undefined && covered.has(landed), `round ${String(i)}`).toBe(won);
      expect(step.matched.length).toBe(won ? 1 : 0);
      expect(step.win > 0).toBe(won);
    }
  });
});

describe('dice', () => {
  const game = compileDraw(DICE, 'standard-9350');

  it('rolls faces that add up to the outcome it was paid for', () => {
    const rng = createRng(seedFromString('dice-audit'));
    const draw = DICE.draw;
    if (draw.kind !== 'dice') throw new Error('fixture changed shape');

    for (let i = 0; i < 20000; i++) {
      const scenario = playDraw(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: rng.state() },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');

      expect(step.drawn.length).toBe(draw.count);
      const total = step.drawn.reduce((sum, f) => sum + Number(f), 0);
      expect(total, `round ${String(i)} shows ${step.drawn.join('+')}`).toBe(
        Number(step.outcomeId.slice('sum-'.length)),
      );
      for (const face of step.drawn) {
        expect(Number(face)).toBeGreaterThanOrEqual(1);
        expect(Number(face)).toBeLessThanOrEqual(draw.sides);
      }
    }
  });

  /**
   * The composition is drawn against the exact number of ways the remaining
   * dice can finish the sum, so within a total every ordering is equally
   * likely. A shortcut that filled the dice greedily would still add up and
   * would still pay correctly — and would show the same faces every time.
   */
  it('spreads the faces within a total instead of favouring one arrangement', () => {
    const rng = createRng(seedFromString('dice-composition'));
    const seen = new Set<string>();

    for (let i = 0; i < 20000 && seen.size < 20; i++) {
      const scenario = playDraw(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: 'simulated' },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') continue;
      if (step.outcomeId === 'sum-16') seen.add(step.drawn.join(','));
    }

    // A total of 16 across three ten-sided dice has dozens of arrangements.
    expect(seen.size).toBeGreaterThan(15);
  });

  it('handles a sum only one arrangement can reach', () => {
    // The lowest total is all ones, and the composition sampler has to cope
    // with a distribution that has exactly one outcome rather than dividing by
    // a range it assumes is wide.
    const single = compileDraw(DICE, 'standard-9350');
    const rng = createRng(seedFromString('dice-extremes'));
    for (let i = 0; i < 40000; i++) {
      const scenario = playDraw(single, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: 'simulated' },
      });
      const step = scenario.steps[0];
      if (step?.kind === 'draw-reveal' && step.outcomeId === 'sum-3') {
        expect(step.drawn).toEqual(['1', '1', '1']);
        return;
      }
    }
    // 1 in 1000, so 40k rounds missing it entirely would itself be a finding.
    throw new Error('the lowest total never came up in 40000 rounds');
  });
});

describe('a wheel', () => {
  const game = compileDraw(WHEEL, 'standard-9400');

  it('lands exactly one segment and shows only that', () => {
    const rng = createRng(seedFromString('wheel-audit'));
    const ids = new Set(drawOutcomeIds(WHEEL.draw));

    for (let i = 0; i < 5000; i++) {
      const scenario = playDraw(game, rng, {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed: rng.state() },
      });
      const step = scenario.steps[0];
      if (!step || step.kind !== 'draw-reveal') throw new Error('expected a draw-reveal step');

      expect(step.drawn).toEqual([step.outcomeId]);
      expect(ids.has(step.outcomeId)).toBe(true);
      // A wheel has nothing to hold and nothing to intersect: claiming
      // otherwise would give the renderer state it would then have to invent.
      expect(step.picked).toEqual([]);
      expect(step.matched).toEqual([]);
    }
  });
});
