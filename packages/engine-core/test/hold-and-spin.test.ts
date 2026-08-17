import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import { compileGame } from '../src/compile';
import { createRng, seedFromString } from '../src/rng';
import { runRound } from '../src/round';
import {
  rawWinOf,
  type HoldAwardStep,
  type HoldRespinStep,
  type RoundScenario,
} from '../src/scenario';

/**
 * `classic-5x3` with hold-and-spin bolted on.
 *
 * The trigger is the wild rather than the scatter: the scatter already drives
 * free spins, and a symbol doing both would make it impossible to tell which
 * feature a test was actually exercising.
 */
function holding(minTrigger = 3, respins = 3): ReelSlotSpec {
  const raw = structuredClone(classicJson) as Record<string, unknown>;
  (raw.features as Record<string, unknown>).holdAndSpin = {
    triggerSymbolId: 'WILD',
    minTrigger,
    respins,
    values: [
      { multiplierX: 1, weight: 60 },
      { multiplierX: 2, weight: 25 },
      { multiplierX: 5, weight: 10 },
      { multiplierX: 25, weight: 5 },
    ],
  };
  return asReelSlot(parseGameSpec(raw));
}

const GAME = compileGame(holding(), 'standard-9650');

function play(index: number): RoundScenario {
  const seed = seedFromString(`hold#${String(index)}`);
  return runRound(GAME, createRng(seed), {
    roundId: `r${String(index)}`,
    provenance: { mode: 'live-rng', seed },
  });
}

const respinsOf = (s: RoundScenario): HoldRespinStep[] =>
  s.steps.filter((x): x is HoldRespinStep => x.kind === 'hold-respin');
const awardOf = (s: RoundScenario): HoldAwardStep | undefined =>
  s.steps.find((x): x is HoldAwardStep => x.kind === 'hold-award');

describe('hold and spin', () => {
  it('is reproducible from its seed', () => {
    expect(JSON.stringify(play(7))).toBe(JSON.stringify(play(7)));
  });

  it('only starts when enough symbols land, and never with fewer', () => {
    let started = 0;
    for (let i = 0; i < 4000; i++) {
      const scenario = play(i);
      const award = awardOf(scenario);
      if (!award) continue;
      started++;
      expect(award.lockedCount).toBeGreaterThanOrEqual(3);
    }
    expect(started, 'the feature never triggered in 4000 rounds').toBeGreaterThan(0);
  });

  /**
   * A locked cell must stay locked, and must keep the value it was given. This
   * is the whole mechanic: a respin that quietly re-rolled a locked cell would
   * still produce a plausible board and a plausible win, and the certified
   * figure — measured from the accumulator — would absorb it silently.
   */
  it('never moves or re-values a locked cell', () => {
    let checked = 0;
    for (let i = 0; i < 4000 && checked < 300; i++) {
      const steps = respinsOf(play(i));
      for (let s = 1; s < steps.length; s++) {
        const before = steps[s - 1];
        const after = steps[s];
        if (!before || !after) continue;

        const previous = new Map(
          before.locked.map((l) => [
            `${String(l.position[0])},${String(l.position[1])}`,
            l.multiplierX,
          ]),
        );
        for (const [key, value] of previous) {
          const still = after.locked.find(
            (l) => `${String(l.position[0])},${String(l.position[1])}` === key,
          );
          expect(still, `round ${String(i)} released ${key}`).toBeDefined();
          expect(still?.multiplierX).toBe(value);
        }
        // Locked cells must also still *show* their symbol on the new board.
        for (const l of after.locked) {
          expect(after.grid[l.position[0]]?.[l.position[1]]).toBe('WILD');
        }
        checked++;
      }
    }
    expect(checked, 'no round respun twice').toBeGreaterThan(0);
  });

  it('resets the allowance on a landing and counts down otherwise', () => {
    for (let i = 0; i < 4000; i++) {
      const steps = respinsOf(play(i));
      for (let s = 0; s < steps.length; s++) {
        const step = steps[s];
        if (!step) continue;
        if (step.landed.length > 0) {
          expect(step.respinsRemaining, `round ${String(i)} respin ${String(s)}`).toBe(3);
        }
      }
      const last = steps[steps.length - 1];
      // The sequence ends only when the allowance is spent or the grid is full.
      if (last) {
        const award = awardOf(play(i));
        expect(last.respinsRemaining === 0 || award?.filledGrid === true).toBe(true);
      }
    }
  });

  it('pays the locked values once, and only through hold-award', () => {
    let seen = 0;
    for (let i = 0; i < 4000; i++) {
      const scenario = play(i);
      const award = awardOf(scenario);
      if (!award) continue;
      seen++;

      const last = respinsOf(scenario).at(-1);
      const expected = Math.round(
        (last?.locked ?? []).reduce((sum, l) => sum + l.multiplierX, 0) * GAME.totalBet,
      );
      expect(award.win, `round ${String(i)}`).toBe(expected);
      expect(award.lockedCount).toBe(last?.locked.length);

      // Every respin board restates the locked values. If any of them were
      // awarding, `rawWinOf` would count the same money once per respin.
      const spins = scenario.steps
        .filter((s) => s.kind === 'base-spin' || s.kind === 'free-spin')
        .reduce((sum, s) => sum + ('win' in s ? s.win : 0), 0);
      const cascades = scenario.steps
        .filter((s) => s.kind === 'cascade')
        .reduce((sum, s) => sum + ('win' in s ? s.win : 0), 0);
      expect(rawWinOf(scenario)).toBe(spins + cascades + award.win);
    }
    expect(seen).toBeGreaterThan(0);
  });

  /**
   * The fixture carries free spins *and* hold-and-spin, so a round can run both.
   * That is the only thing exercising the `feature -> feature` transition the
   * round machine had to learn — a transition allowed but never taken would be
   * a loophole rather than a design.
   */
  it('runs both features in one round without the machine refusing', () => {
    // Both thresholds are lowered, because at the shipping ones the features
    // co-occur roughly once in fifteen thousand rounds — forty thousand found
    // none on the first attempt, which is how a transition ends up *allowed and
    // never taken*. Measured rather than guessed: hold fires on 3.9% of rounds
    // and free spins on 0.175%, so the joint needs a fixture, not patience.
    const raw = structuredClone(classicJson) as Record<string, unknown>;
    const features = raw.features as Record<string, Record<string, unknown>>;
    features.holdAndSpin = {
      triggerSymbolId: 'WILD',
      minTrigger: 2,
      respins: 3,
      values: [{ multiplierX: 1, weight: 1 }],
    };
    features.freeSpins = {
      ...features.freeSpins,
      awards: { '2': 5, '3': 10 },
    };
    const eager = compileGame(asReelSlot(parseGameSpec(raw)), 'standard-9650');
    let both = 0;

    for (let i = 0; i < 40000 && both < 3; i++) {
      const seed = seedFromString(`both#${String(i)}`);
      const scenario = runRound(eager, createRng(seed), {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed },
      });
      const held = scenario.steps.some((s) => s.kind === 'hold-award');
      const freeSpun = scenario.steps.some((s) => s.kind === 'feature-enter');
      if (held && freeSpun) both++;
    }

    expect(both, 'no round ever ran both features — the handover is untested').toBeGreaterThan(0);
  });

  it('bounds the respin sequence even when symbols keep landing', () => {
    // The allowance resets in full on every landing, so `respins` alone does
    // not bound the chain — the grid filling does. A cell can only be filled
    // once, so there are at most `cells` resets and the sequence cannot exceed
    // `respins × (cells + 1)`. Loose, but finite and stated, which is what
    // constitution #6 asks for.
    const respins = 10;
    const generous = compileGame(holding(1, respins), 'standard-9650');
    let longest = 0;

    for (let i = 0; i < 2000; i++) {
      const seed = seedFromString(`bounded#${String(i)}`);
      const scenario = runRound(generous, createRng(seed), {
        roundId: `r${String(i)}`,
        provenance: { mode: 'live-rng', seed },
      });
      const length = respinsOf(scenario).length;
      longest = Math.max(longest, length);
      expect(length).toBeLessThanOrEqual(respins * (generous.cells + 1));
    }

    // And the bound is not vacuous: some round really does run long enough that
    // the reset rule matters.
    expect(longest).toBeGreaterThan(respins);
  });
});
