import { describe, expect, it } from 'vitest';
import {
  compileGame,
  isSpinStep,
  playRoundCompiled,
  seedFromString,
  type RoundScenario,
} from '@slotforge/engine-core';
import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import specJson from '../../../examples/classic-5x3.json';
import { DefaultDirector, directorContextFromSpec, withPresentation } from '../src/director';
import type { PresentationEvent } from '../src/events';
import { PresentationContractError, ScenarioPlayer, TimeScaledScheduler } from '../src/player';
import { formatViolations, verifyEventLog } from '../src/contract';

// The director and the player are pure — they are tested here in Node.
// The browser gate (S5) proves the *rendered* shell emits the same log.

const SPEC: ReelSlotSpec = asReelSlot(parseGameSpec(specJson));
const CONFIG = 'standard-9650';
const GAME = compileGame(SPEC, CONFIG);
const CONTEXT = directorContextFromSpec(SPEC, CONFIG);
const director = new DefaultDirector();

function scenarioFor(label: string): RoundScenario {
  return withPresentation(playRoundCompiled(GAME, seedFromString(label)), director, CONTEXT);
}

/** Finds a seed whose round satisfies `predicate`. Deterministic search. */
function findScenario(predicate: (s: RoundScenario) => boolean, limit = 30_000): RoundScenario {
  for (let i = 0; i < limit; i++) {
    const scenario = scenarioFor(`find-${String(i)}`);
    if (predicate(scenario)) return scenario;
  }
  throw new Error('no scenario matched within the search budget');
}

async function play(scenario: RoundScenario): Promise<readonly PresentationEvent[]> {
  const player = new ScenarioPlayer({ scenario, scheduler: new TimeScaledScheduler(0) });
  return player.play();
}

describe('DefaultDirector', () => {
  it('scripts exactly one entry per scenario step', () => {
    for (let i = 0; i < 200; i++) {
      const scenario = scenarioFor(`script-${String(i)}`);
      expect(scenario.presentation?.steps).toHaveLength(scenario.steps.length);
      scenario.presentation?.steps.forEach((step, index) => {
        expect(step.stepIndex).toBe(index);
        expect(step.durationMs).toBeGreaterThan(0);
      });
    }
  });

  it('is deterministic for a given roundId', () => {
    const scenario = playRoundCompiled(GAME, seedFromString('determinism'));
    const a = director.direct(scenario, CONTEXT);
    const b = director.direct(scenario, CONTEXT);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('gives different rounds different timings', () => {
    const a = director.direct(playRoundCompiled(GAME, seedFromString('a')), CONTEXT);
    const b = director.direct(playRoundCompiled(GAME, seedFromString('b')), CONTEXT);
    expect(JSON.stringify(b)).not.toBe(JSON.stringify(a));
  });

  it('emits monotonically increasing reel stop delays', () => {
    for (let i = 0; i < 100; i++) {
      for (const step of scenarioFor(`delays-${String(i)}`).presentation?.steps ?? []) {
        const delays = step.reelStopDelaysMs;
        if (!delays) continue;
        for (let r = 1; r < delays.length; r++) {
          expect(delays[r]!).toBeGreaterThan(delays[r - 1]!);
        }
      }
    }
  });

  it('presents every win the scenario contains, with the scenario amount', () => {
    const scenario = findScenario((s) =>
      s.steps.some((st) => isSpinStep(st) && st.wins.length >= 2),
    );
    for (const step of scenario.steps) {
      if (!isSpinStep(step)) continue;
      const scripted = scenario.presentation?.steps[step.index]?.wins ?? [];
      expect(scripted.map((w) => [w.winId, w.amount])).toEqual(
        step.wins.map((w) => [w.id, w.amount]),
      );
    }
  });

  it('anticipates a reel only when one more trigger symbol would fire the feature', () => {
    const scenario = findScenario((s) =>
      s.presentation!.steps.some((st) => (st.anticipationReels?.length ?? 0) > 0),
    );
    const step = scenario.presentation!.steps.find((s) => (s.anticipationReels?.length ?? 0) > 0)!;
    const scenarioStep = scenario.steps[step.stepIndex]!;
    expect(isSpinStep(scenarioStep)).toBe(true);
    if (!isSpinStep(scenarioStep)) return;

    for (const reel of step.anticipationReels ?? []) {
      const before = scenarioStep.grid
        .slice(0, reel)
        .flat()
        .filter((id) => id === 'SC').length;
      expect(before).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('the presentation contract (constitution #5)', () => {
  it('emits an event log that matches the scenario 1:1', async () => {
    for (let i = 0; i < 400; i++) {
      const scenario = scenarioFor(`contract-${String(i)}`);
      const log = await play(scenario);
      assertLogMatchesScenario(log, scenario);
    }
  });

  it('matches on rounds with features, retriggers and caps', async () => {
    const withFeature = findScenario((s) => s.steps.some((st) => st.kind === 'feature-enter'));
    const withRetrigger = findScenario((s) =>
      s.steps.some((st) => st.kind === 'feature-retrigger'),
    );
    for (const scenario of [withFeature, withRetrigger]) {
      assertLogMatchesScenario(await play(scenario), scenario);
    }
  });

  it('is stable across replays', async () => {
    const scenario = scenarioFor('stable');
    const a = await play(scenario);
    const b = await play(scenario);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('refuses a scenario with no director script', () => {
    const bare = playRoundCompiled(GAME, seedFromString('bare'));
    expect(() => new ScenarioPlayer({ scenario: bare })).toThrow(PresentationContractError);
  });

  it('refuses a script whose win amounts disagree with the scenario', async () => {
    const scenario = findScenario((s) =>
      s.steps.some((st) => isSpinStep(st) && st.wins.length > 0),
    );
    const stepIndex = scenario.steps.findIndex((st) => isSpinStep(st) && st.wins.length > 0);
    const script = structuredClone(scenario.presentation!) as unknown as {
      steps: { wins?: { amount: number }[] }[];
    };
    script.steps[stepIndex]!.wins![0]!.amount += 1;

    const player = new ScenarioPlayer({
      scenario: { ...scenario, presentation: script as never },
      scheduler: new TimeScaledScheduler(0),
    });
    await expect(player.play()).rejects.toThrow(PresentationContractError);
  });

  it('refuses a script with the wrong number of steps', () => {
    const scenario = scenarioFor('short-script');
    const script = {
      ...scenario.presentation!,
      steps: scenario.presentation!.steps.slice(0, -1),
    };
    expect(() => new ScenarioPlayer({ scenario: { ...scenario, presentation: script } })).toThrow(
      /steps but the scenario has/,
    );
  });
});

/** Delegates to the shared contract check — the same function the browser gate runs. */
function assertLogMatchesScenario(
  log: readonly PresentationEvent[],
  scenario: RoundScenario,
): void {
  const violations = verifyEventLog(log, scenario);
  expect(violations, formatViolations(violations)).toEqual([]);
}
