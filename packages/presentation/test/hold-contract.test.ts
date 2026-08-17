import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec } from '@slotforge/spec';
import {
  compileGame,
  createRng,
  runRound,
  seedFromString,
  type RoundScenario,
} from '@slotforge/engine-core';
import classicJson from '../../../examples/classic-5x3.json';
import { DefaultDirector, directorContextFromSpec, withPresentation } from '../src/director';
import { verifyEventLog, formatViolations } from '../src/contract';
import { PresentationBus, type PresentationEvent } from '../src/events';
import { ScenarioPlayer } from '../src/player';

const SPEC = (() => {
  const raw = structuredClone(classicJson) as Record<string, unknown>;
  (raw.features as Record<string, unknown>).holdAndSpin = {
    triggerSymbolId: 'WILD',
    minTrigger: 3,
    respins: 3,
    values: [
      { multiplierX: 1, weight: 60 },
      { multiplierX: 2, weight: 25 },
      { multiplierX: 5, weight: 10 },
      { multiplierX: 25, weight: 5 },
    ],
  };
  return asReelSlot(parseGameSpec(raw));
})();

const GAME = compileGame(SPEC, 'standard-9650');
const DIRECTOR = new DefaultDirector();
const CONTEXT = directorContextFromSpec(SPEC, 'standard-9650');
const INSTANT = { sleep: (): Promise<void> => Promise.resolve() };

function roundAt(index: number): RoundScenario {
  const seed = seedFromString(`hold-contract#${String(index)}`);
  const scenario = runRound(GAME, createRng(seed), {
    roundId: `r${String(index)}`,
    provenance: { mode: 'live-rng', seed },
  });
  return withPresentation(scenario, DIRECTOR, CONTEXT);
}

async function logFor(scenario: RoundScenario): Promise<PresentationEvent[]> {
  const bus = new PresentationBus();
  await new ScenarioPlayer({ scenario, bus, scheduler: INSTANT }).play();
  return [...bus.log];
}

function firstHoldingRound(): RoundScenario {
  for (let i = 0; i < 5000; i++) {
    const scenario = roundAt(i);
    if (scenario.steps.some((s) => s.kind === 'hold-award')) return scenario;
  }
  throw new Error('the feature never triggered in 5000 seeds');
}

describe('the presentation contract on a hold-and-spin slot', () => {
  it('accepts an honest log across a thousand rounds', async () => {
    let features = 0;

    for (let i = 0; i < 1000; i++) {
      const scenario = roundAt(i);
      const violations = verifyEventLog(await logFor(scenario), scenario);
      expect(violations, `round ${String(i)}:\n${formatViolations(violations)}`).toEqual([]);
      if (scenario.steps.some((s) => s.kind === 'hold-award')) features++;
    }

    expect(features, 'the feature never triggered in 1000 rounds').toBeGreaterThan(0);
  });

  /**
   * The two lies specific to this mechanic: a board that shows a locked cell
   * carrying a value the round never gave it, and an award that does not match
   * the cells behind it. Neither touches the certified return, which is
   * measured from the accumulator and never looks at a board.
   */
  it.each([
    {
      name: 'a locked cell carrying a value the round never assigned',
      code: 'HOLD_LOCKED_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'hold:respun');
        if (event?.type !== 'hold:respun') throw new Error('no respin');
        const locked = event.locked.map((l, i) =>
          i === 0 ? { ...l, multiplierX: l.multiplierX + 1 } : l,
        );
        Object.assign(event, { locked });
      },
    },
    {
      name: 'a cell that never landed shown as landing',
      code: 'HOLD_LANDED_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'hold:respun');
        if (event?.type !== 'hold:respun') throw new Error('no respin');
        Object.assign(event, { landed: [...event.landed, [0, 0] as const] });
      },
    },
    {
      name: 'a board that did not follow the respin',
      code: 'HOLD_GRID_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'hold:respun');
        if (event?.type !== 'hold:respun') throw new Error('no respin');
        const grid = event.grid.map((c) => [...c]);
        const current = grid[0]?.[0];
        grid[0]![0] = current === 'H1' ? 'H2' : 'H1';
        Object.assign(event, { grid });
      },
    },
    {
      name: 'more respins remaining than the round had left',
      code: 'HOLD_RESPINS_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'hold:respun');
        if (event?.type !== 'hold:respun') throw new Error('no respin');
        Object.assign(event, { respinsRemaining: event.respinsRemaining + 1 });
      },
    },
    {
      name: 'a bigger award than the locked cells add up to',
      code: 'HOLD_AWARD_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'hold:awarded');
        if (event?.type !== 'hold:awarded') throw new Error('no award');
        Object.assign(event, { amount: event.amount + 100 });
      },
    },
    {
      name: 'an award claiming more locked cells than there were',
      code: 'HOLD_COUNT_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'hold:awarded');
        if (event?.type !== 'hold:awarded') throw new Error('no award');
        Object.assign(event, { lockedCount: event.lockedCount + 1 });
      },
    },
  ])('catches $name', async ({ code, corrupt }) => {
    const scenario = firstHoldingRound();
    const log = await logFor(scenario);
    corrupt(log);

    expect(verifyEventLog(log, scenario).map((v) => v.code)).toContain(code);
  });
});
