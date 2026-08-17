import { describe, expect, it } from 'vitest';
import { asInstantWin, parseGameSpec } from '@slotforge/spec';
import { compileCard, createRng, playCard, seedFromString } from '@slotforge/engine-core';
import scratchJson from '../../../examples/scratch-3x3.json';
import { emitCardRound } from '../src/card-player';
import { verifyEventLog, formatViolations } from '../src/contract';
import { PresentationBus, type PresentationEvent } from '../src/events';

const SCRATCH = asInstantWin(parseGameSpec(scratchJson));
const GAME = compileCard(SCRATCH, 'standard-9500');

function roundAt(index: number): ReturnType<typeof playCard> {
  return playCard(GAME, createRng(seedFromString(`card-contract#${String(index)}`)), {
    roundId: `r${String(index)}`,
    provenance: { mode: 'live-rng', seed: 'a'.repeat(64) },
  });
}

describe('the presentation contract on a scratch card', () => {
  it('accepts an honest log for a thousand cards, winning and losing', () => {
    let wins = 0;
    let losses = 0;

    for (let i = 0; i < 1000; i++) {
      const scenario = roundAt(i);
      const log = emitCardRound(scenario, new PresentationBus());
      const violations = verifyEventLog(log, scenario);
      expect(violations, `round ${String(i)}:\n${formatViolations(violations)}`).toEqual([]);
      if (scenario.totals.win > 0) wins++;
      else losses++;
    }

    // Both outcomes have to be covered, or the check only ever saw one shape of
    // card and proves half of what it claims.
    expect(wins, 'no winning card in the sample').toBeGreaterThan(0);
    expect(losses, 'no losing card in the sample').toBeGreaterThan(0);
  });

  /**
   * The failures that matter are the plausible ones: a view that shows the
   * right money over the wrong card, or the right card with the wrong money.
   * Each mutation below is a lie a renderer could tell without crashing.
   */
  it.each([
    {
      name: 'a panel the scenario never dealt',
      code: 'CARD_PANELS_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'card:revealed');
        if (event?.type !== 'card:revealed') throw new Error('no reveal');
        const panels = event.panels.map((c) => [...c]);
        // Whatever is there, put something else there — picking a fixed symbol
        // would silently no-op on the cards that already show it.
        const current = panels[0]?.[0];
        panels[0]![0] = current === 'CROWN' ? 'CHERRY' : 'CROWN';
        Object.assign(event, { panels });
      },
    },
    {
      name: 'a highlight on a panel that did not match',
      code: 'CARD_MATCHED_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'card:revealed');
        if (event?.type !== 'card:revealed') throw new Error('no reveal');
        Object.assign(event, { matched: [...event.matched, [0, 0] as const] });
      },
    },
    {
      name: 'a bigger win than the card paid',
      code: 'CARD_WIN_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'card:revealed');
        if (event?.type !== 'card:revealed') throw new Error('no reveal');
        Object.assign(event, { win: event.win + 100 });
      },
    },
    {
      name: 'a settled total that does not match the card',
      code: 'TOTAL_WIN_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log[log.length - 1];
        if (event?.type !== 'round:settled') throw new Error('no settle');
        Object.assign(event, { win: event.win + 1 });
      },
    },
  ])('catches $name', ({ code, corrupt }) => {
    // A seed that pays, so the winning fields are non-trivial to corrupt.
    const scenario = roundAt(findWinningIndex());
    const log = emitCardRound(scenario, new PresentationBus());
    corrupt(log);

    const violations = verifyEventLog(log, scenario);
    expect(violations.map((v) => v.code)).toContain(code);
  });
});

function findWinningIndex(): number {
  for (let i = 0; i < 5000; i++) {
    if (roundAt(i).totals.win > 0) return i;
  }
  throw new Error('no winning card in 5000 seeds — the weights cannot be right');
}
