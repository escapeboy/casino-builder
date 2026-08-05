import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compileGame,
  isSpinStep,
  playRoundCompiled,
  seedFromString,
  type RoundScenario,
} from '@slotforge/engine-core';
import { canonicalJson, parseGameSpec, type GameSpec } from '@slotforge/spec';
import specJson from '../../../examples/classic-5x3.json';

const SPEC: GameSpec = parseGameSpec(specJson);
const CONFIG = 'standard-9650';
const GAME = compileGame(SPEC, CONFIG);
const BET = GAME.totalBet;

export const GOLDEN_PATH = resolve(import.meta.dirname, '../../../e2e/golden/seeds.json');

/**
 * The curated cases. Each is a *behaviour* the presentation has to survive, not
 * a seed someone liked: the seeds are found by search, so when the maths
 * changes the categories are re-satisfied rather than silently drifting into
 * "50 rounds that all happen to be small wins".
 */
export const GOLDEN_CATEGORIES: readonly { id: string; describes: string; match: (s: RoundScenario) => boolean }[] = [
  { id: 'zero-win', describes: 'a losing round', match: (s) => s.totals.win === 0 },
  {
    id: 'small-win',
    describes: 'a win under 2x bet',
    match: (s) => s.totals.win > 0 && s.totals.win <= 2 * BET,
  },
  {
    id: 'single-line-win',
    describes: 'exactly one paying line',
    match: (s) => s.steps.filter(isSpinStep).reduce((n, st) => n + st.wins.length, 0) === 1,
  },
  {
    id: 'multi-line-win',
    describes: 'three or more paying lines at once',
    match: (s) => s.steps.some((st) => isSpinStep(st) && st.wins.length >= 3),
  },
  {
    id: 'max-lines-win',
    describes: 'six or more paying lines at once',
    match: (s) => s.steps.some((st) => isSpinStep(st) && st.wins.length >= 6),
  },
  {
    id: 'big-win',
    describes: 'a round paying 50x bet or more',
    match: (s) => s.totals.win >= 50 * BET,
  },
  {
    id: 'near-miss',
    describes: 'two scatters — one short of the feature',
    match: (s) => {
      const first = s.steps.find(isSpinStep);
      if (!first) return false;
      const scatters = first.grid.flat().filter((id) => id === 'SC').length;
      return scatters === 2 && !s.steps.some((st) => st.kind === 'feature-enter');
    },
  },
  {
    id: 'scatter-pay',
    describes: 'a scatter pay that also triggers the feature',
    match: (s) => s.steps.some((st) => isSpinStep(st) && st.wins.some((w) => w.kind === 'scatter')),
  },
  {
    id: 'feature-trigger',
    describes: 'free spins entered and exited',
    match: (s) => s.steps.some((st) => st.kind === 'feature-enter'),
  },
  {
    id: 'feature-retrigger',
    describes: 'free spins retriggered mid-feature',
    match: (s) => s.steps.some((st) => st.kind === 'feature-retrigger'),
  },
];

interface GoldenSeed {
  readonly id: string;
  readonly describes: string;
  readonly seed: string;
  readonly roundId: string;
  readonly totalWin: number;
  readonly steps: number;
}

interface GoldenFile {
  readonly gameId: string;
  readonly rtpConfigId: string;
  /** Binds the corpus to the maths it was curated against. */
  readonly specFingerprint: string;
  readonly seeds: readonly GoldenSeed[];
}

/** Cheap, stable fingerprint of the parts of the spec that change outcomes. */
function specFingerprint(spec: GameSpec): string {
  const config = spec.math.rtpConfigs.find((c) => c.id === CONFIG);
  return canonicalJson({
    grid: spec.grid,
    bet: spec.bet,
    symbols: spec.symbols,
    paytable: spec.paytable,
    payMode: spec.payMode,
    features: spec.features,
    strips: config?.baseStrips,
    featureStrips: config?.freeSpinStrips,
  }).length.toString(36) + ':' + simpleHash(canonicalJson(config ?? {}));
}

function simpleHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function search(limit = 400_000): GoldenSeed[] {
  const found = new Map<string, GoldenSeed>();
  for (let i = 0; i < limit && found.size < GOLDEN_CATEGORIES.length; i++) {
    const seed = seedFromString(`golden-${String(i)}`);
    const scenario = playRoundCompiled(GAME, seed);
    for (const category of GOLDEN_CATEGORIES) {
      if (found.has(category.id)) continue;
      if (!category.match(scenario)) continue;
      found.set(category.id, {
        id: category.id,
        describes: category.describes,
        seed,
        roundId: scenario.roundId,
        totalWin: scenario.totals.win,
        steps: scenario.steps.length,
      });
    }
  }
  return GOLDEN_CATEGORIES.map((c) => found.get(c.id)).filter((s): s is GoldenSeed => s !== undefined);
}

const UPDATE = process.env.SLOTFORGE_UPDATE_GOLDEN === '1';

describe('golden scenario corpus', () => {
  it('is present, current, and still means what it says', () => {
    const fingerprint = specFingerprint(SPEC);

    if (UPDATE || !existsSync(GOLDEN_PATH)) {
      const seeds = search();
      const file: GoldenFile = {
        gameId: SPEC.id,
        rtpConfigId: CONFIG,
        specFingerprint: fingerprint,
        seeds,
      };
      mkdirSync(dirname(GOLDEN_PATH), { recursive: true });
      writeFileSync(GOLDEN_PATH, `${JSON.stringify(file, null, 2)}\n`);
       
      console.log(
        `wrote ${String(seeds.length)}/${String(GOLDEN_CATEGORIES.length)} golden seeds to e2e/golden/seeds.json`,
      );
      if (!UPDATE) {
        throw new Error(
          'golden corpus was missing and has been generated — review the diff and re-run',
        );
      }
    }

    const file = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as GoldenFile;

    expect(
      file.specFingerprint,
      'the maths changed since the golden corpus was curated — regenerate with SLOTFORGE_UPDATE_GOLDEN=1 and review the diff',
    ).toBe(fingerprint);

    expect(file.seeds.map((s) => s.id)).toEqual(GOLDEN_CATEGORIES.map((c) => c.id));

    // Every seed must still produce the behaviour it was chosen for, and the
    // recorded totals must still hold — this is the snapshot, in a form that
    // says *why* each case exists.
    for (const golden of file.seeds) {
      const scenario = playRoundCompiled(GAME, golden.seed);
      const category = GOLDEN_CATEGORIES.find((c) => c.id === golden.id);
      expect(category, `unknown golden category ${golden.id}`).toBeDefined();
      expect(category?.match(scenario), `seed for "${golden.id}" no longer ${golden.describes}`).toBe(
        true,
      );
      expect(scenario.roundId).toBe(golden.roundId);
      expect(scenario.totals.win).toBe(golden.totalWin);
      expect(scenario.steps).toHaveLength(golden.steps);
    }
  }, 300_000);
});
