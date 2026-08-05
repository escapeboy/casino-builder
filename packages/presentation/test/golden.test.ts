import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
import { DefaultDirector, directorContextFromSpec } from '../src/director';
import { verifyEventLog, formatViolations } from '../src/contract';
import type { PresentationEvent } from '../src/events';
import { ScenarioPlayer, TimeScaledScheduler } from '../src/player';

const SPEC: GameSpec = parseGameSpec(specJson);
const CONFIG = 'standard-9650';
const GAME = compileGame(SPEC, CONFIG);
const BET = GAME.totalBet;
const CONTEXT = directorContextFromSpec(SPEC, CONFIG);
const DIRECTOR = new DefaultDirector();

const GOLDEN_DIR = resolve(import.meta.dirname, '../../../e2e/golden');
const INDEX_PATH = join(GOLDEN_DIR, 'seeds.json');
const SCENARIO_DIR = join(GOLDEN_DIR, 'scenarios');

/** Target corpus size, per the S6 brief. */
const CORPUS_SIZE = 50;
const SEARCH_BUDGET = 2_000_000;

/* ------------------------------------------------------------- behaviours */

interface Category {
  readonly id: string;
  readonly describes: string;
  /** A required category that cannot be found is a hard failure, not a short corpus. */
  readonly required?: boolean;
  match(scenario: RoundScenario, script: ReturnType<DefaultDirector['direct']>): boolean;
}

function allWins(s: RoundScenario) {
  return s.steps.filter(isSpinStep).flatMap((step) => step.wins);
}

function firstSpin(s: RoundScenario) {
  return s.steps.find(isSpinStep);
}

const HIGH = new Set(['H1', 'H2', 'H3', 'H4']);
const LOW = new Set(['J', 'Q', 'K', 'A']);

/**
 * The corpus is curated by *behaviour*, not by seeds someone liked. Seeds are
 * found by search, so when the maths changes the categories are re-satisfied
 * rather than silently drifting into fifty rounds that all happen to be losses.
 */
export const GOLDEN_CATEGORIES: readonly Category[] = [
  { id: 'zero-win', describes: 'a losing round', match: (s) => s.totals.win === 0 },
  {
    id: 'small-win',
    describes: 'a win under 2x bet',
    match: (s) => s.totals.win > 0 && s.totals.win <= 2 * BET,
  },
  {
    id: 'single-line-win',
    describes: 'exactly one paying line',
    match: (s) => allWins(s).length === 1,
  },
  {
    id: 'two-line-win',
    describes: 'exactly two paying lines',
    match: (s) => s.steps.some((st) => isSpinStep(st) && st.wins.length === 2),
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
    id: 'huge-win',
    describes: 'a round paying 200x bet or more',
    match: (s) => s.totals.win >= 200 * BET,
  },
  {
    id: 'four-of-a-kind',
    describes: 'a four-symbol run',
    match: (s) => allWins(s).some((w) => w.kind === 'line' && w.count === 4),
  },
  {
    id: 'five-of-a-kind',
    describes: 'a full five-symbol run',
    match: (s) => allWins(s).some((w) => w.kind === 'line' && w.count === 5),
  },
  {
    // Not reachable in classic-5x3: WILD is only on reels 2-4, and a run must
    // start on reel 1, so a wild can never head its own line. The wild's
    // paytable entry is therefore dead weight in this spec. Kept as an optional
    // category so the corpus *records* that absence instead of quietly omitting
    // it — and `absentBehaviours` re-checks it stays absent.
    id: 'wild-line-win',
    describes: 'a line paying as wilds in their own right',
    required: false,
    match: (s) => allWins(s).some((w) => w.symbolId === 'WILD'),
  },
  {
    id: 'wild-substituted-win',
    describes: 'a wild standing in for another symbol',
    match: (s) =>
      s.steps.some(
        (st) =>
          isSpinStep(st) &&
          st.grid.flat().includes('WILD') &&
          st.wins.some((w) => w.kind === 'line' && w.symbolId !== 'WILD' && w.count >= 3),
      ),
  },
  {
    id: 'high-symbol-win',
    describes: 'a top-tier symbol paying',
    match: (s) => allWins(s).some((w) => HIGH.has(w.symbolId)),
  },
  {
    id: 'low-symbol-only',
    describes: 'only card-glyph symbols paying',
    match: (s) => {
      const wins = allWins(s);
      return wins.length > 0 && wins.every((w) => LOW.has(w.symbolId));
    },
  },
  {
    id: 'near-miss',
    describes: 'two scatters — one short of the feature',
    match: (s) => {
      const first = firstSpin(s);
      if (!first) return false;
      return (
        first.grid.flat().filter((id) => id === 'SC').length === 2 &&
        !s.steps.some((st) => st.kind === 'feature-enter')
      );
    },
  },
  {
    id: 'anticipation',
    describes: 'a spin the director builds anticipation on',
    match: (_s, script) => script.steps.some((st) => (st.anticipationReels?.length ?? 0) > 0),
  },
  {
    id: 'scatter-pay',
    describes: 'a scatter pay off the total bet',
    match: (s) => allWins(s).some((w) => w.kind === 'scatter'),
  },
  {
    id: 'feature-trigger',
    describes: 'free spins entered and exited',
    match: (s) => s.steps.some((st) => st.kind === 'feature-enter'),
  },
  {
    id: 'feature-trigger-four',
    describes: 'four scatters — the larger award',
    match: (s) =>
      s.steps.some((st) => st.kind === 'feature-enter' && st.triggerCount >= 4),
  },
  {
    id: 'feature-retrigger',
    describes: 'free spins retriggered mid-feature',
    match: (s) => s.steps.some((st) => st.kind === 'feature-retrigger'),
  },
  {
    id: 'feature-dry',
    describes: 'a feature that pays little',
    match: (s) =>
      s.steps.some((st) => st.kind === 'feature-exit' && st.featureWin <= 5 * BET),
  },
  {
    id: 'feature-big-win',
    describes: 'a feature paying 100x bet or more',
    match: (s) =>
      s.steps.some((st) => st.kind === 'feature-exit' && st.featureWin >= 100 * BET),
  },
  {
    id: 'long-round',
    describes: 'a round of 20 or more steps',
    match: (s) => s.steps.length >= 20,
  },
];

/* ---------------------------------------------------------------- corpus */

interface GoldenCase {
  readonly id: string;
  readonly describes: string;
  readonly seed: string;
  readonly roundId: string;
  readonly totalWin: number;
  readonly steps: number;
  readonly events: number;
  /** `behaviour` = curated for a named case; `coverage` = stratified fill. */
  readonly kind: 'behaviour' | 'coverage';
  readonly winBucket: string;
}

interface GoldenIndex {
  readonly gameId: string;
  readonly rtpConfigId: string;
  readonly specFingerprint: string;
  readonly size: number;
  /** Optional behaviours this game cannot produce. Re-checked, not assumed. */
  readonly absentBehaviours: readonly string[];
  readonly cases: readonly GoldenCase[];
}

interface GoldenSnapshot {
  readonly id: string;
  readonly describes: string;
  readonly seed: string;
  readonly scenario: RoundScenario;
  readonly eventLog: readonly PresentationEvent[];
}

const BUCKETS: readonly { label: string; max: number }[] = [
  { label: '0x', max: 0 },
  { label: '(0,1]x', max: 1 },
  { label: '(1,3]x', max: 3 },
  { label: '(3,10]x', max: 10 },
  { label: '(10,30]x', max: 30 },
  { label: '(30,100]x', max: 100 },
  { label: '(100,300]x', max: 300 },
  { label: '>300x', max: Number.POSITIVE_INFINITY },
];

function bucketOf(win: number): string {
  const multiple = win / BET;
  return (BUCKETS.find((b) => multiple <= b.max) ?? BUCKETS[BUCKETS.length - 1]!).label;
}

function scenarioFor(seed: string): { scenario: RoundScenario; script: ReturnType<DefaultDirector['direct']> } {
  const bare = playRoundCompiled(GAME, seed);
  const script = DIRECTOR.direct(bare, CONTEXT);
  return { scenario: { ...bare, presentation: script }, script };
}

async function eventLogFor(scenario: RoundScenario): Promise<PresentationEvent[]> {
  const player = new ScenarioPlayer({ scenario, scheduler: new TimeScaledScheduler(0) });
  return [...(await player.play())];
}

function specFingerprint(spec: GameSpec): string {
  const config = spec.math.rtpConfigs.find((c) => c.id === CONFIG);
  const body = canonicalJson({
    grid: spec.grid,
    bet: spec.bet,
    symbols: spec.symbols,
    paytable: spec.paytable,
    payMode: spec.payMode,
    features: spec.features,
    strips: config?.baseStrips,
    featureStrips: config?.freeSpinStrips,
  });
  let h = 2166136261;
  for (let i = 0; i < body.length; i++) {
    h ^= body.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${body.length.toString(36)}:${h.toString(16).padStart(8, '0')}`;
}

/**
 * Curates the corpus: every behaviour category first, then a stratified fill
 * across win buckets so the corpus covers the *shape* of the game and not only
 * its extremes. Round-robin across buckets, so every reachable bucket is
 * represented before any bucket gets a second case.
 */
let absent: string[] = [];

function curate(): GoldenCase[] {
  const behaviours = new Map<string, GoldenCase>();
  const byBucket = new Map<string, string[]>();
  const usedSeeds = new Set<string>();

  for (let i = 0; i < SEARCH_BUDGET; i++) {
    const seed = seedFromString(`golden-${String(i)}`);
    const { scenario, script } = scenarioFor(seed);

    for (const category of GOLDEN_CATEGORIES) {
      if (behaviours.has(category.id)) continue;
      if (!category.match(scenario, script)) continue;
      if (usedSeeds.has(seed)) continue;
      usedSeeds.add(seed);
      behaviours.set(category.id, {
        id: category.id,
        describes: category.describes,
        seed,
        roundId: scenario.roundId,
        totalWin: scenario.totals.win,
        steps: scenario.steps.length,
        events: 0,
        kind: 'behaviour',
        winBucket: bucketOf(scenario.totals.win),
      });
    }

    // Collect bucket candidates from the first slice of seed space only, so the
    // fill is cheap and stable rather than depending on the whole search range.
    if (i < 4000 && !usedSeeds.has(seed)) {
      const bucket = bucketOf(scenario.totals.win);
      const list = byBucket.get(bucket) ?? [];
      if (list.length < 12) {
        list.push(seed);
        byBucket.set(bucket, list);
      }
    }

    if (behaviours.size === GOLDEN_CATEGORIES.length && i >= 4000) break;
  }

  const missing = GOLDEN_CATEGORIES.filter((c) => c.required !== false && !behaviours.has(c.id));
  if (missing.length > 0) {
    throw new Error(
      `no seed found for required golden categories within ${String(SEARCH_BUDGET)} seeds: ` +
        missing.map((c) => c.id).join(', '),
    );
  }
  absent = GOLDEN_CATEGORIES.filter((c) => !behaviours.has(c.id)).map((c) => c.id);

  const cases = [...behaviours.values()];

  // Stratified fill, round-robin across buckets in a fixed order.
  const order = BUCKETS.map((b) => b.label).filter((label) => (byBucket.get(label)?.length ?? 0) > 0);
  const cursors = new Map(order.map((label) => [label, 0]));
  let exhausted = false;
  while (cases.length < CORPUS_SIZE && !exhausted) {
    exhausted = true;
    for (const label of order) {
      if (cases.length >= CORPUS_SIZE) break;
      const list = byBucket.get(label) ?? [];
      const cursor = cursors.get(label) ?? 0;
      if (cursor >= list.length) continue;
      cursors.set(label, cursor + 1);
      const seed = list[cursor];
      if (!seed || usedSeeds.has(seed)) {
        exhausted = false;
        continue;
      }
      usedSeeds.add(seed);
      exhausted = false;
      const { scenario } = scenarioFor(seed);
      cases.push({
        id: `coverage-${label.replace(/[^a-z0-9]/gi, '')}-${String(cursor)}`,
        describes: `coverage: a round in the ${label} band`,
        seed,
        roundId: scenario.roundId,
        totalWin: scenario.totals.win,
        steps: scenario.steps.length,
        events: 0,
        kind: 'coverage',
        winBucket: label,
      });
    }
  }

  return cases;
}

async function writeCorpus(): Promise<GoldenIndex> {
  const cases = curate();
  rmSync(SCENARIO_DIR, { recursive: true, force: true });
  mkdirSync(SCENARIO_DIR, { recursive: true });

  const finalised: GoldenCase[] = [];
  for (const entry of cases) {
    const { scenario } = scenarioFor(entry.seed);
    const eventLog = await eventLogFor(scenario);
    const snapshot: GoldenSnapshot = {
      id: entry.id,
      describes: entry.describes,
      seed: entry.seed,
      scenario,
      eventLog,
    };
    writeFileSync(join(SCENARIO_DIR, `${entry.id}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
    finalised.push({ ...entry, events: eventLog.length });
  }

  const index: GoldenIndex = {
    gameId: SPEC.id,
    rtpConfigId: CONFIG,
    specFingerprint: specFingerprint(SPEC),
    size: finalised.length,
    absentBehaviours: absent,
    cases: finalised,
  };
  mkdirSync(GOLDEN_DIR, { recursive: true });
  writeFileSync(INDEX_PATH, `${JSON.stringify(index, null, 2)}\n`);
  return index;
}

const UPDATE = process.env.SLOTFORGE_UPDATE_GOLDEN === '1';

describe('golden scenario corpus', () => {
  it(
    'is present, current, and every snapshot still replays exactly',
    async () => {
      if (UPDATE || !existsSync(INDEX_PATH) || !existsSync(SCENARIO_DIR)) {
        const written = await writeCorpus();
        console.log(
          `wrote ${String(written.size)} golden cases ` +
            `(${String(written.cases.filter((c) => c.kind === 'behaviour').length)} behaviours, ` +
            `${String(written.cases.filter((c) => c.kind === 'coverage').length)} coverage) to e2e/golden/`,
        );
        if (!UPDATE) {
          throw new Error(
            'golden corpus was missing and has been generated — review the diff and re-run',
          );
        }
      }

      const index = JSON.parse(readFileSync(INDEX_PATH, 'utf8')) as GoldenIndex;

      expect(
        index.specFingerprint,
        'the maths changed since the corpus was curated — regenerate with SLOTFORGE_UPDATE_GOLDEN=1 and review the diff',
      ).toBe(specFingerprint(SPEC));

      expect(index.size, 'the S6 corpus is 50 cases').toBe(CORPUS_SIZE);
      expect(index.cases).toHaveLength(CORPUS_SIZE);

      // Every behaviour category is either represented, or recorded as absent.
      const behaviourIds = new Set(index.cases.filter((c) => c.kind === 'behaviour').map((c) => c.id));
      const unaccounted = GOLDEN_CATEGORIES.map((c) => c.id).filter(
        (id) => !behaviourIds.has(id) && !index.absentBehaviours.includes(id),
      );
      expect(unaccounted, 'a category is neither in the corpus nor recorded as absent').toEqual([]);

      // "This game cannot do X" is a claim, so it gets re-checked.
      for (const id of index.absentBehaviours) {
        const category = GOLDEN_CATEGORIES.find((c) => c.id === id);
        expect(category, `unknown absent behaviour ${id}`).toBeDefined();
        expect(category?.required ?? true, `${id} is required and cannot be absent`).toBe(false);
        let found = false;
        for (let i = 0; i < 200_000 && !found; i++) {
          const { scenario, script } = scenarioFor(seedFromString(`absent-check-${String(i)}`));
          found = category?.match(scenario, script) ?? false;
        }
        expect(found, `"${id}" was recorded as unreachable but a seed produces it`).toBe(false);
      }

      // No case is a duplicate of another.
      expect(new Set(index.cases.map((c) => c.seed)).size).toBe(CORPUS_SIZE);

      // On-disk snapshots and the index agree about what exists.
      const files = readdirSync(SCENARIO_DIR).filter((f) => f.endsWith('.json')).sort();
      expect(files).toEqual(index.cases.map((c) => `${c.id}.json`).sort());

      for (const entry of index.cases) {
        const snapshot = JSON.parse(
          readFileSync(join(SCENARIO_DIR, `${entry.id}.json`), 'utf8'),
        ) as GoldenSnapshot;

        // 1. The scenario replays byte-identically from its seed.
        const { scenario } = scenarioFor(entry.seed);
        expect(JSON.stringify(scenario), `scenario drift in ${entry.id}`).toBe(
          JSON.stringify(snapshot.scenario),
        );

        // 2. The event log the player produces matches the snapshot.
        const log = await eventLogFor(scenario);
        expect(JSON.stringify(log), `event log drift in ${entry.id}`).toBe(
          JSON.stringify(snapshot.eventLog),
        );

        // 3. The log is a faithful retelling — the snapshot cannot enshrine a
        //    contract violation just because it was recorded that way.
        const violations = verifyEventLog(log, scenario);
        expect(violations, `${entry.id}: ${formatViolations(violations)}`).toEqual([]);

        // 4. The index's summary of the case is accurate.
        expect(scenario.roundId).toBe(entry.roundId);
        expect(scenario.totals.win).toBe(entry.totalWin);
        expect(scenario.steps).toHaveLength(entry.steps);
        expect(log).toHaveLength(entry.events);
      }
    },
    600_000,
  );

  it('covers a spread of outcomes, not just the extremes', () => {
    const index = JSON.parse(readFileSync(INDEX_PATH, 'utf8')) as GoldenIndex;
    const buckets = new Set(index.cases.map((c) => c.winBucket));
    // A corpus concentrated in one or two bands would pass every contract test
    // while exercising almost none of the presentation.
    expect(buckets.size, `win buckets covered: ${[...buckets].join(', ')}`).toBeGreaterThanOrEqual(5);
    expect(index.cases.filter((c) => c.totalWin === 0).length).toBeGreaterThan(0);
    expect(index.cases.filter((c) => c.totalWin >= 50 * BET).length).toBeGreaterThan(0);
  });
});
