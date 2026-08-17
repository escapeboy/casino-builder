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

/** `classic-5x3` with cascades bolted on; everything else identical. */
const SPEC = (() => {
  const raw = structuredClone(classicJson) as Record<string, unknown>;
  (raw.features as Record<string, unknown>).cascade = {
    maxCascades: 6,
    multiplierLadder: [1, 2, 3, 5],
  };
  return asReelSlot(parseGameSpec(raw));
})();

const GAME = compileGame(SPEC, 'standard-9650');
const DIRECTOR = new DefaultDirector();
const CONTEXT = directorContextFromSpec(SPEC, 'standard-9650');

/** A scheduler that never waits, so a round's log is available synchronously. */
const INSTANT = { sleep: (): Promise<void> => Promise.resolve() };

function roundAt(index: number): RoundScenario {
  const seed = seedFromString(`cascade-contract#${String(index)}`);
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

function firstCascadingRound(): RoundScenario {
  for (let i = 0; i < 3000; i++) {
    const scenario = roundAt(i);
    if (scenario.steps.some((s) => s.kind === 'cascade')) return scenario;
  }
  throw new Error('no cascading round in 3000 seeds — the fixture cannot be right');
}

describe('the presentation contract on a cascading slot', () => {
  it('accepts an honest log across a thousand rounds', async () => {
    let cascades = 0;

    for (let i = 0; i < 1000; i++) {
      const scenario = roundAt(i);
      const violations = verifyEventLog(await logFor(scenario), scenario);
      expect(violations, `round ${String(i)}:\n${formatViolations(violations)}`).toEqual([]);
      cascades += scenario.steps.filter((s) => s.kind === 'cascade').length;
    }

    // Without this the suite would pass just as happily on a spec that never
    // cascaded, and the branch it exists to cover would be untested.
    expect(cascades, 'no cascade occurred in 1000 rounds').toBeGreaterThan(0);
  });

  /**
   * Every mutation below is a lie a cascading renderer could plausibly tell,
   * and none of them touches the certified RTP — a measured figure is computed
   * from the accumulator, not from the board. The contract is the only thing
   * between a wrong cascade and a shipped game.
   */
  it.each([
    {
      name: 'a symbol that did not fall where it fell',
      code: 'CASCADE_GRID_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'cascade:stepped');
        if (event?.type !== 'cascade:stepped') throw new Error('no cascade');
        const grid = event.grid.map((c) => [...c]);
        const current = grid[0]?.[0];
        grid[0]![0] = current === 'H1' ? 'H2' : 'H1';
        Object.assign(event, { grid });
      },
    },
    {
      name: 'a cell cleared that the round never cleared',
      code: 'CASCADE_CLEARED_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'cascade:stepped');
        if (event?.type !== 'cascade:stepped') throw new Error('no cascade');
        Object.assign(event, { cleared: [...event.cleared, [0, 0] as const] });
      },
    },
    {
      name: 'a richer multiplier than the ladder awarded',
      code: 'CASCADE_MULTIPLIER_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'cascade:stepped');
        if (event?.type !== 'cascade:stepped') throw new Error('no cascade');
        Object.assign(event, { multiplier: event.multiplier + 1 });
      },
    },
    {
      name: 'a bigger win than the cascade paid',
      code: 'CASCADE_WIN_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'cascade:stepped');
        if (event?.type !== 'cascade:stepped') throw new Error('no cascade');
        Object.assign(event, { amount: event.amount + 100 });
      },
    },
    {
      name: 'a cascade claiming the wrong position in its chain',
      code: 'CASCADE_NUMBER_MISMATCH',
      corrupt: (log: PresentationEvent[]): void => {
        const event = log.find((e) => e.type === 'cascade:stepped');
        if (event?.type !== 'cascade:stepped') throw new Error('no cascade');
        Object.assign(event, { cascadeNumber: event.cascadeNumber + 1 });
      },
    },
    {
      name: 'a cascade dropped from the log entirely',
      code: 'CASCADE_MISSING',
      corrupt: (log: PresentationEvent[]): void => {
        const index = log.findIndex((e) => e.type === 'cascade:stepped');
        if (index < 0) throw new Error('no cascade');
        log.splice(index, 1);
      },
    },
  ])('catches $name', async ({ code, corrupt }) => {
    const scenario = firstCascadingRound();
    const log = await logFor(scenario);
    corrupt(log);

    expect(verifyEventLog(log, scenario).map((v) => v.code)).toContain(code);
  });
});
