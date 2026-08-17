import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import { compileGame } from '../src/compile';
import { createRng, seedFromString } from '../src/rng';
import { runRound } from '../src/round';
import type { CascadeStep, RoundScenario } from '../src/scenario';
import { rawWinOf } from '../src/scenario';

/** `classic-5x3` with cascades bolted on; everything else identical. */
function cascading(maxCascades = 6): ReelSlotSpec {
  const raw = structuredClone(classicJson) as Record<string, unknown>;
  const features = raw.features as Record<string, unknown>;
  features.cascade = { maxCascades, multiplierLadder: [1, 2, 3, 5] };
  return asReelSlot(parseGameSpec(raw));
}

const PLAIN = compileGame(asReelSlot(parseGameSpec(classicJson)), 'standard-9650');
const CASCADE = compileGame(cascading(), 'standard-9650');

function play(g: typeof PLAIN, label: string, index: number): RoundScenario {
  const seed = seedFromString(`${label}#${String(index)}`);
  return runRound(g, createRng(seed), {
    roundId: `r${String(index)}`,
    provenance: { mode: 'live-rng', seed },
  });
}

const cascadesOf = (s: RoundScenario): CascadeStep[] =>
  s.steps.filter((step): step is CascadeStep => step.kind === 'cascade');

describe('a cascading round', () => {
  /**
   * The property the whole design rests on.
   *
   * Refilling from the strip rather than from a fresh draw means a cascade
   * consumes no randomness. If it did, a cascading round would need more of the
   * stream than a plain one — and pools, replay and the golden corpus would all
   * need a special case. This compares the *stop vectors*, which are the only
   * thing the RNG produces.
   */
  it('consumes exactly the randomness a non-cascading round does', () => {
    for (let i = 0; i < 300; i++) {
      const plain = play(PLAIN, 'randomness', i);
      const cascade = play(CASCADE, 'randomness', i);

      const stopsOf = (s: RoundScenario): string =>
        s.steps
          .filter((step) => step.kind === 'base-spin' || step.kind === 'free-spin')
          .map((step) => ('stops' in step ? step.stops.join('.') : ''))
          .join('|');

      expect(stopsOf(cascade), `round ${String(i)}`).toBe(stopsOf(plain));
    }
  });

  it('is reproducible from its seed', () => {
    const once = JSON.stringify(play(CASCADE, 'same', 1));
    const twice = JSON.stringify(play(CASCADE, 'same', 1));
    expect(once).toBe(twice);
  });

  it('never runs longer than its declared ceiling', () => {
    const short = compileGame(cascading(2), 'standard-9650');
    for (let i = 0; i < 2000; i++) {
      const chains = new Map<number, number>();
      for (const step of cascadesOf(play(short, 'bounded', i))) {
        chains.set(step.cascadeNumber, (chains.get(step.cascadeNumber) ?? 0) + 1);
      }
      for (const number of chains.keys()) expect(number).toBeLessThanOrEqual(2);
    }
  });

  /**
   * Every cascade must clear at least one cell and refill exactly what it
   * cleared. A drop that lost or duplicated a cell would still produce a
   * plausible grid and a plausible win — and nothing else in the pipeline reads
   * the grid closely enough to notice.
   */
  it('clears cells and refills the grid to full', () => {
    let seen = 0;
    for (let i = 0; i < 3000 && seen < 200; i++) {
      const scenario = play(CASCADE, 'shape', i);
      for (const step of cascadesOf(scenario)) {
        seen++;
        expect(step.cleared.length).toBeGreaterThan(0);
        expect(step.grid.length).toBe(CASCADE.cols);
        for (const column of step.grid) {
          expect(column.length).toBe(CASCADE.rows);
          for (const id of column) expect(id).not.toBe('');
        }
      }
    }
    expect(
      seen,
      'no cascade occurred in 3000 rounds — the fixture cannot be right',
    ).toBeGreaterThan(0);
  });

  /**
   * The symbols that survive a cascade must be the ones that were not cleared,
   * still in order, pushed to the bottom. This walks the previous grid, removes
   * the cleared cells and checks the tail of the new column matches — which is
   * the part a "drop" is actually asserting.
   */
  it('drops the survivors rather than reshuffling them', () => {
    let checked = 0;
    for (let i = 0; i < 3000 && checked < 100; i++) {
      const scenario = play(CASCADE, 'drop', i);
      const steps = scenario.steps;

      for (let s = 1; s < steps.length; s++) {
        const step = steps[s];
        const previous = steps[s - 1];
        if (step?.kind !== 'cascade' || !previous || !('grid' in previous)) continue;

        const clearedByCol = new Map<number, Set<number>>();
        for (const [col, row] of step.cleared) {
          const set = clearedByCol.get(col) ?? new Set<number>();
          set.add(row);
          clearedByCol.set(col, set);
        }

        for (let col = 0; col < CASCADE.cols; col++) {
          const before = previous.grid[col] ?? [];
          const after = step.grid[col] ?? [];
          const cleared = clearedByCol.get(col) ?? new Set<number>();
          const survivors = before.filter((_, row) => !cleared.has(row));
          expect(after.slice(after.length - survivors.length)).toEqual(survivors);
        }
        checked++;
      }
    }
    expect(checked, 'no cascade to inspect').toBeGreaterThan(0);
  });

  /**
   * The ladder is applied on top of whatever the spin already paid at, so a
   * cascade inside the feature carries both. Which of the two a given cascade
   * belongs to is decided by walking the steps rather than by guessing from the
   * multiplier — the first version of this test filtered on `multiplier <= 5`
   * and quietly checked feature cascades against the base ladder.
   */
  it('applies the ladder on top of the spin it follows, repeating its last rung', () => {
    const ladder = [1, 2, 3, 5];
    const featureMultiplier = CASCADE.feature?.winMultiplier ?? 1;
    let deepestBase = 0;
    let featureCascades = 0;

    for (let i = 0; i < 5000; i++) {
      let inFeature = false;
      for (const step of play(CASCADE, 'ladder', i).steps) {
        if (step.kind === 'feature-enter') inFeature = true;
        if (step.kind === 'feature-exit') inFeature = false;
        if (step.kind !== 'cascade') continue;

        const rung = ladder[Math.min(step.cascadeNumber - 1, ladder.length - 1)] ?? 1;
        const base = inFeature ? featureMultiplier : 1;
        expect(step.multiplier, `cascade ${String(step.cascadeNumber)}`).toBe(base * rung);

        if (inFeature) featureCascades++;
        else deepestBase = Math.max(deepestBase, step.cascadeNumber);
      }
    }

    expect(
      deepestBase,
      'the fixture never cascaded twice — the ladder is untested',
    ).toBeGreaterThan(1);
    expect(featureCascades, 'no cascade ever ran inside the feature').toBeGreaterThan(0);
  });

  it('totals every cascade into the round', () => {
    for (let i = 0; i < 1000; i++) {
      const scenario = play(CASCADE, 'totals', i);
      const cascadeWin = cascadesOf(scenario).reduce((sum, step) => sum + step.win, 0);
      const spinWin = scenario.steps
        .filter((step) => step.kind === 'base-spin' || step.kind === 'free-spin')
        .reduce((sum, step) => sum + ('win' in step ? step.win : 0), 0);

      // `rawWinOf` is the function the pool gates and the cap use. If cascades
      // were missing from `isAwardingStep`, this is where the round would be
      // caught under-reporting its own winnings.
      expect(rawWinOf(scenario)).toBe(spinWin + cascadeWin);
      expect(scenario.totals.win).toBe(Math.min(rawWinOf(scenario), CASCADE.maxWin));
    }
  });

  it('pays more than the same game without cascades', () => {
    // Not a tuning claim — the cascading spec is deliberately untuned. It is a
    // sanity check that the mechanic actually adds money, so a silently
    // no-op cascade chain cannot pass every test above by doing nothing.
    let plain = 0;
    let cascade = 0;
    for (let i = 0; i < 20000; i++) {
      plain += play(PLAIN, 'compare', i).totals.win;
      cascade += play(CASCADE, 'compare', i).totals.win;
    }
    expect(cascade).toBeGreaterThan(plain);
  });
});
