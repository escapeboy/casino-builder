import { describe, expect, it } from 'vitest';
import { asDrawGame, parseGameSpec } from '@slotforge/spec';
import { compileDraw, createRng, playDraw, seedFromString } from '@slotforge/engine-core';
import kenoJson from '../../../examples/keno-10-spot.json';
import wheelJson from '../../../examples/wheel-of-embers.json';
import { emitDrawRound } from '../src/draw-player';
import { verifyEventLog, formatViolations } from '../src/contract';
import { PresentationBus, type PresentationEvent } from '../src/events';

const KENO = compileDraw(asDrawGame(parseGameSpec(kenoJson)), 'standard-9200');
const WHEEL = compileDraw(asDrawGame(parseGameSpec(wheelJson)), 'standard-9400');

function roundAt(game: typeof KENO, label: string, index: number): ReturnType<typeof playDraw> {
  return playDraw(game, createRng(seedFromString(`${label}#${String(index)}`)), {
    roundId: `r${String(index)}`,
    provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
  });
}

describe('the presentation contract on a draw game', () => {
  it.each([
    ['keno', KENO, 'keno-contract'] as const,
    ['a wheel', WHEEL, 'wheel-contract'] as const,
  ])('accepts an honest log for a thousand rounds of %s', (_label, game, seed) => {
    let wins = 0;
    let losses = 0;

    for (let i = 0; i < 1000; i++) {
      const scenario = roundAt(game, seed, i);
      const log = emitDrawRound(scenario, new PresentationBus());
      const violations = verifyEventLog(log, scenario);
      expect(violations, `round ${String(i)}:\n${formatViolations(violations)}`).toEqual([]);
      if (scenario.totals.win > 0) wins++;
      else losses++;
    }

    // Both outcomes have to appear, or the check only ever saw one shape of
    // round and proves half of what it claims.
    expect(wins, 'no winning round in the sample').toBeGreaterThan(0);
    expect(losses, 'no losing round in the sample').toBeGreaterThan(0);
  });

  /**
   * The lies a draw renderer could plausibly tell.
   *
   * Every one of these leaves the certified RTP untouched — the figure is
   * computed from the outcome distribution and never looks at the board — so
   * the contract is the only thing standing between a wrong board and a
   * shipped game.
   */
  it.each([
    {
      name: 'a ball the draw never produced',
      code: 'DRAW_DRAWN_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'draw:revealed');
        if (event?.type !== 'draw:revealed') throw new Error('no reveal');
        const drawn = [...event.drawn];
        // Replace rather than append: a longer list would also trip a length
        // check, and the interesting failure is the same-shaped wrong board.
        drawn[0] = drawn[0] === '1' ? '2' : '1';
        Object.assign(event, { drawn });
      },
    },
    {
      name: 'a highlighted hit the round did not pay for',
      code: 'DRAW_MATCHED_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'draw:revealed');
        if (event?.type !== 'draw:revealed') throw new Error('no reveal');
        Object.assign(event, { matched: [...event.matched, '80'] });
      },
    },
    {
      name: 'the right numbers revealed in the wrong order',
      code: 'DRAW_DRAWN_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'draw:revealed');
        if (event?.type !== 'draw:revealed') throw new Error('no reveal');
        Object.assign(event, { drawn: [...event.drawn].reverse() });
      },
    },
    {
      name: 'a different outcome claimed than the one that landed',
      code: 'DRAW_OUTCOME_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'draw:revealed');
        if (event?.type !== 'draw:revealed') throw new Error('no reveal');
        Object.assign(event, { outcomeId: 'hit-10' });
      },
    },
    {
      name: 'a bigger win than the draw paid',
      code: 'DRAW_WIN_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'draw:revealed');
        if (event?.type !== 'draw:revealed') throw new Error('no reveal');
        Object.assign(event, { win: event.win + 100 });
      },
    },
    {
      name: 'a settled total that does not match the draw',
      code: 'TOTAL_WIN_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log[log.length - 1];
        if (event?.type !== 'round:settled') throw new Error('no settle');
        Object.assign(event, { win: event.win + 1 });
      },
    },
  ])('catches $name', ({ code, corrupt }) => {
    // A seed that pays, so the winning fields are non-trivial to corrupt.
    const scenario = roundAt(KENO, 'keno-contract', findWinningIndex());
    const log = emitDrawRound(scenario, new PresentationBus());
    corrupt(log);

    const violations = verifyEventLog(log, scenario);
    expect(violations.map((v) => v.code)).toContain(code);
  });

  /**
   * A wheel has nothing held and nothing matched, so its lists are empty — and
   * an empty list is exactly where a comparison can pass by doing nothing. This
   * pins that the branch really runs for a wheel rather than trivially
   * agreeing.
   */
  it('rejects a wheel that claims a player selection it never had', () => {
    const scenario = roundAt(WHEEL, 'wheel-contract', 0);
    const log = emitDrawRound(scenario, new PresentationBus());
    const event = log.find((e) => e.type === 'draw:revealed');
    if (event?.type !== 'draw:revealed') throw new Error('no reveal');
    Object.assign(event, { picked: ['gilt'] });

    expect(verifyEventLog(log, scenario).map((v) => v.code)).toContain('DRAW_PICKED_MISMATCH');
  });
});

function findWinningIndex(): number {
  for (let i = 0; i < 5000; i++) {
    if (roundAt(KENO, 'keno-contract', i).totals.win > 0) return i;
  }
  throw new Error('no winning keno round in 5000 seeds — the paytable cannot be right');
}
