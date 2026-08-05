import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compileGame } from '@slotforge/engine-core';
import { buildAssetPack } from '@slotforge/asset-pipeline';
import {
  analyticRtpForSpec,
  buildRtpReport,
  generatePool,
  hashSpec,
  runPoolGates,
  simulate,
  tuneAnalytic,
  writePool,
  type RtpReport,
} from '@slotforge/math';
import {
  canonicalJson,
  getRtpConfig,
  pointer,
  validateGameSpec,
  type GameSpec,
  type MarketProfile,
} from '@slotforge/spec';
import { authorSpec } from './author';
import type { Brief } from './brief';
import { StageError, healingLoop, type HealingAttempt, type StageFailure } from './healing';

export interface BuildOptions {
  readonly brief?: Brief;
  readonly spec?: GameSpec;
  /** Restrict the fan-out. Defaults to every market the spec declares. */
  readonly markets?: readonly string[];
  readonly outRoot: string;
  /** Rounds for the analytic cross-check per rtpConfig. Default 10^8. */
  readonly crossCheckSpins?: number;
  readonly fullyAutonomous?: boolean;
  readonly onEvent?: (event: BuildEvent) => void;
}

export interface BuildEvent {
  readonly stage: string;
  readonly message: string;
  readonly market?: string;
}

export interface MarketBuild {
  readonly market: string;
  readonly outcomeMode: 'live-rng' | 'pool';
  readonly dir: string;
  readonly buildHash: string;
  readonly poolHash: string | null;
  readonly gateResults: readonly { check: string; ok: boolean; detail: string }[];
}

export interface BuildResult {
  readonly ok: boolean;
  readonly gameId: string;
  readonly spec: GameSpec;
  readonly specHash: string;
  readonly rtpReports: readonly RtpReport[];
  readonly markets: readonly MarketBuild[];
  readonly healing: readonly { stage: string; attempts: readonly HealingAttempt[] }[];
  readonly failures: readonly StageFailure[];
  readonly provenancePath: string;
  readonly wallClockMs: number;
}

/** Append-only record of every pipeline action, for the compliance package. */
class Provenance {
  readonly #path: string;
  constructor(path: string) {
    this.#path = path;
    mkdirSync(resolve(path, '..'), { recursive: true });
    writeFileSync(path, '');
  }
  get path(): string {
    return this.#path;
  }
  record(entry: Record<string, unknown>): void {
    appendFileSync(this.#path, `${JSON.stringify({ ...entry, seq: this.#seq++ })}\n`);
  }
  #seq = 0;
}

/**
 * Builds one game across its markets.
 *
 * The pipeline is: author → validate → maths (per rtpConfig) → assets → market
 * fan-out → compliance. Maths runs **per `rtpConfig`, not per market**: several
 * markets commonly share a config, and re-tuning per market would produce
 * different strips for the same declared return.
 */
export async function buildGame(options: BuildOptions): Promise<BuildResult> {
  const started = Date.now();
  const outRoot = resolve(options.outRoot);
  const emit = (stage: string, message: string, market?: string): void => {
    options.onEvent?.(market ? { stage, message, market } : { stage, message });
  };

  /* ------------------------------------------------ 1. spec authoring */

  let spec: GameSpec;
  if (options.spec) {
    spec = options.spec;
  } else if (options.brief) {
    spec = authorSpec(options.brief);
  } else {
    throw new Error('buildGame needs either a brief or a spec');
  }

  const gameDir = join(outRoot, spec.id);
  rmSync(gameDir, { recursive: true, force: true });
  mkdirSync(gameDir, { recursive: true });
  const provenance = new Provenance(join(gameDir, 'provenance.jsonl'));
  provenance.record({ stage: 'author', gameId: spec.id, source: options.spec ? 'spec' : 'brief' });
  emit('author', `authored ${spec.id} (${String(spec.symbols.length)} symbols)`);

  /* -------------------------------------------------- 2. validation */

  const validation = validateGameSpec(spec);
  // Only *structural* problems are fatal here. Semantic ones are deferred to the
  // maths stage, which owns the strips and can actually repair them — a spec
  // whose scatter has fallen off too many reels is a strip problem, not a
  // malformed document.
  if (!validation.ok && validation.stage === 'structural') {
    const failures = validation.issues.map(
      (issue): StageFailure => ({
        stage: 'validate',
        check: issue.code,
        location: pointer(issue.path),
        expected: 'a spec that satisfies this rule',
        actual: issue.message,
        suggestedFix: 'correct the brief at this path',
      }),
    );
    provenance.record({ stage: 'validate', ok: false, failures });
    return fail(spec, provenance, failures, started);
  }
  provenance.record({ stage: 'validate', ok: validation.ok, rules: 'structural' });
  emit('validate', validation.ok ? 'spec validates' : 'structural ok; semantic issues deferred to maths');

  /* -------------------------------------------------------- 3. maths */

  const healing: { stage: string; attempts: readonly HealingAttempt[] }[] = [];
  const rtpReports: RtpReport[] = [];
  const crossCheckSpins = options.crossCheckSpins ?? 100_000_000;

  for (const config of spec.math.rtpConfigs) {
    const outcome = await healingLoop<GameSpec>({
      run: async () => {
        // The maths stage owns the strips, so it is where strip-level semantic
        // failures surface and where they are repaired.
        const semantic = validateGameSpec(spec);
        if (!semantic.ok) {
          throw new StageError(
            semantic.issues.map((issue) => ({
              stage: 'math',
              check: issue.code,
              location: pointer(issue.path),
              expected: 'a spec that satisfies this rule',
              actual: issue.message,
              suggestedFix: repairHintFor(issue.code),
            })),
          );
        }

        const tuned = tuneAnalytic(spec, config.id);
        if (!tuned.ok) {
          throw new StageError([
            {
              stage: 'math',
              check: 'analytic-convergence',
              location: `math.rtpConfigs[${config.id}]`,
              expected: `${(tuned.targetBps / 100).toFixed(2)}% +/- ${(tuned.toleranceBps / 100).toFixed(2)}%`,
              actual: `${(tuned.analyticRtpBps / 100).toFixed(4)}%`,
              suggestedFix:
                'the achievable grid does not reach the target: lengthen the strips or ' +
                'widen the paytable spread',
            },
          ]);
        }

        const acc = await simulate(tuned.spec, config.id, 'orchestrator-cross-check', crossCheckSpins);
        const report = buildRtpReport({
          result: tuned,
          crossCheckAccumulator: acc,
          crossCheckSeed: 'orchestrator-cross-check',
        });
        if (!report.crossCheck.agrees) {
          throw new StageError([
            {
              stage: 'math',
              check: 'analytic-vs-simulation',
              location: `math.rtpConfigs[${config.id}]`,
              expected: 'analytic and simulated RTP within 4 sigma',
              actual: `${report.crossCheck.sigmas.toFixed(2)} sigma`,
              suggestedFix: 'the analytic model no longer describes the engine — re-derive it',
            },
          ]);
        }
        if (report.crossCheck.metrics.cappedRounds > 0) {
          throw new StageError([
            {
              stage: 'math',
              check: 'cap-negligible',
              location: `math.rtpConfigs[${config.id}].maxWinCapX`,
              expected: '0 capped rounds (the analytic model excludes capping)',
              actual: `${String(report.crossCheck.metrics.cappedRounds)} capped rounds`,
              suggestedFix: 'raise maxWinCapX, or accept simulation as the RTP source for this config',
            },
          ]);
        }
        rtpReports.push(report);
        return tuned.spec;
      },
      repair: (failures) => {
        // The repair the maths stage knows how to make: a trigger symbol that has
        // fallen off too many reels cannot fire the feature, and putting it back
        // at the design density is a mechanical fix.
        //
        // Deliberately narrow. Repairs that never fire are worse than absent
        // ones — an untested repair path is a liability dressed as resilience —
        // so this handles the failure the pipeline actually produces and returns
        // null for everything else, which ends the loop immediately rather than
        // burning four more attempts reproducing the same error.
        const unreachable = failures.filter(
          (f) => f.check === 'FEATURE_TRIGGER_UNREACHABLE' || f.check === 'FEATURE_RETRIGGER_UNREACHABLE',
        );
        if (unreachable.length === 0) return null;
        const before = spec;
        spec = restoreTriggerDensity(spec, config.id);
        if (spec === before) return null;
        return `restored the trigger symbol on reels that had lost it (${unreachable.map((f) => f.check).join(', ')})`;
      },
      onAttempt: (attempt) => {
        provenance.record({ stage: 'math', config: config.id, ...attempt });
        emit('math', `attempt ${String(attempt.attempt)}: ${attempt.note}`);
      },
    });

    healing.push({ stage: `math:${config.id}`, attempts: outcome.attempts });
    if (!outcome.ok || !outcome.value) {
      provenance.record({ stage: 'math', config: config.id, ok: false });
      return fail(spec, provenance, outcome.failures, started, rtpReports, healing);
    }
    spec = outcome.value;
    const report = rtpReports[rtpReports.length - 1];
    provenance.record({
      stage: 'math',
      config: config.id,
      ok: true,
      rtpBps: report?.analytic.rtpBps,
      sigmas: report?.crossCheck.sigmas,
    });
    emit('math', `${config.id}: ${((report?.analytic.rtpBps ?? 0) / 100).toFixed(4)}%`);
  }

  writeFileSync(join(gameDir, 'spec.json'), `${JSON.stringify(spec, null, 2)}\n`);
  const specHash = hashSpec(spec);

  /* ------------------------------------------------------- 4. assets */

  const assetDir = join(gameDir, 'assets');
  const pack = await buildAssetPack({ spec, outDir: assetDir });
  provenance.record({ stage: 'assets', ok: true, packHash: pack.manifest.packHash, slots: pack.manifest.slots.length });
  emit('assets', `${String(pack.manifest.slots.length)} slots, hash ${pack.manifest.packHash.slice(0, 12)}`);

  /* ------------------------------------------- 5. market fan-out */

  const wanted = options.markets?.length
    ? spec.markets.filter((m) => options.markets!.includes(m.id))
    : spec.markets;

  if (wanted.length === 0) {
    return fail(
      spec,
      provenance,
      [
        {
          stage: 'markets',
          check: 'no-market-selected',
          location: 'markets',
          expected: `one of ${spec.markets.map((m) => m.id).join(', ')}`,
          actual: (options.markets ?? []).join(', ') || '<none>',
          suggestedFix: 'pass --market with a market the spec declares',
        },
      ],
      started,
      rtpReports,
      healing,
    );
  }

  // Markets are independent by construction — they share the spec and the pack
  // and write to separate directories — so they fan out in parallel.
  // Market builds are pure CPU and filesystem work — no awaits inside — so they
  // run in sequence rather than pretending to be concurrent. They remain
  // independent by construction: same spec, same pack, separate directories.
  const markets = wanted.map((market) =>
    buildMarket({ spec, market, gameDir, specHash, packHash: pack.manifest.packHash, emit, provenance }),
  );

  const marketFailures = markets.flatMap((m) =>
    m.gateResults
      .filter((g) => !g.ok)
      .map(
        (g): StageFailure => ({
          stage: `market:${m.market}`,
          check: g.check,
          location: `markets[${m.market}]`,
          expected: 'the market gate to pass',
          actual: g.detail,
          suggestedFix: 'inspect the market build artefacts',
        }),
      ),
  );

  /* -------------------------------------------------- 6. compliance */

  const compliance = {
    packageVersion: 'slotforge-compliance/1' as const,
    gameId: spec.id,
    gameName: spec.name,
    specHash,
    packHash: pack.manifest.packHash,
    builtAtWallClockMs: Date.now() - started,
    rtpReports,
    markets: markets.map((m) => ({
      id: m.market,
      outcomeMode: m.outcomeMode,
      buildHash: m.buildHash,
      poolHash: m.poolHash,
      gates: m.gateResults,
    })),
    healing,
    provenance: 'provenance.jsonl',
  };
  writeFileSync(join(gameDir, 'compliance.json'), `${JSON.stringify(compliance, null, 2)}\n`);
  provenance.record({ stage: 'compliance', ok: marketFailures.length === 0 });
  emit('compliance', `package written for ${String(markets.length)} market(s)`);

  return {
    ok: marketFailures.length === 0,
    gameId: spec.id,
    spec,
    specHash,
    rtpReports,
    markets,
    healing,
    failures: marketFailures,
    provenancePath: provenance.path,
    wallClockMs: Date.now() - started,
  };
}

/* ------------------------------------------------------------ per market */

interface MarketBuildInput {
  readonly spec: GameSpec;
  readonly market: MarketProfile;
  readonly gameDir: string;
  readonly specHash: string;
  readonly packHash: string;
  readonly emit: (stage: string, message: string, market?: string) => void;
  readonly provenance: Provenance;
}

function buildMarket(input: MarketBuildInput): MarketBuild {
  const { spec, market, gameDir, specHash, packHash, emit } = input;
  const dir = join(gameDir, market.id);
  mkdirSync(dir, { recursive: true });

  const gates: { check: string; ok: boolean; detail: string }[] = [];
  const record = (check: string, ok: boolean, detail: string): void => {
    gates.push({ check, ok, detail });
  };

  const game = compileGame(spec, market.rtpConfig);
  const analytic = analyticRtpForSpec(spec, market.rtpConfig);
  const config = getRtpConfig(spec, market.rtpConfig);

  record(
    'rtp-in-tolerance',
    Math.abs(analytic.rtpBps - config.targetRtpBps) <= config.toleranceBps,
    `${(analytic.rtpBps / 100).toFixed(4)}% vs ${(config.targetRtpBps / 100).toFixed(2)}%`,
  );
  record(
    'director-available',
    spec.presentation.directors.includes(market.presentation.director),
    market.presentation.director,
  );

  /* The outcome source is selected here and nowhere else. A live-rng market
     never generates a pool, and a pool market ships one — this is the fork the
     brief calls "tree-shaking the unused OutcomeSource". */
  let poolHash: string | null = null;
  if (market.outcome.mode === 'pool') {
    const pool = generatePool({
      spec,
      rtpConfigId: market.rtpConfig,
      poolId: `${spec.id}-${market.id.toLowerCase()}`,
      ticketCount: market.outcome.poolSize,
    });
    writePool(pool, dir);
    poolHash = pool.manifest.poolHash;

    const report = runPoolGates({ spec, manifest: pool.manifest, ticketBytes: pool.ticketBytes });
    for (const check of report.checks) record(`pool:${check.check}`, check.ok, check.detail);
    input.emit('market', `pool of ${String(market.outcome.poolSize)} tickets`, market.id);
  } else {
    record('outcome-mode', true, 'live-rng: no pool generated');
  }

  const buildBody = {
    gameId: spec.id,
    market: market.id,
    specHash,
    packHash,
    poolHash,
    outcomeMode: market.outcome.mode,
    rtpConfig: market.rtpConfig,
    director: market.presentation.director,
    totalBetMinor: game.totalBet,
    roundScenarioContract: analytic.capExcluded ? 'round-scenario/1.0.0' : 'round-scenario/1.0.0',
  };
  const buildHash = createHash('sha256').update(canonicalJson(buildBody)).digest('hex');

  writeFileSync(
    join(dir, 'build.json'),
    `${JSON.stringify({ ...buildBody, buildHash, gates }, null, 2)}\n`,
  );

  input.provenance.record({ stage: 'market', market: market.id, buildHash, poolHash, gates: gates.length });
  emit('market', `${market.id}: ${gates.filter((g) => g.ok).length}/${String(gates.length)} checks`, market.id);

  return {
    market: market.id,
    outcomeMode: market.outcome.mode,
    dir,
    buildHash,
    poolHash,
    gateResults: gates,
  };
}

/* ---------------------------------------------------------------- helpers */

function repairHintFor(code: string): string {
  switch (code) {
    case 'FEATURE_TRIGGER_UNREACHABLE':
    case 'FEATURE_RETRIGGER_UNREACHABLE':
      return 'place the trigger symbol on enough reels for the feature to fire';
    default:
      return 'correct the spec at this path';
  }
}

/**
 * Puts the feature's trigger symbol back on every reel that lacks it.
 *
 * Replaces the most common symbol on that reel, so the reel keeps its length and
 * the tuner is free to move everything else back to target afterwards. Density
 * matches the reels that still have it, so feature frequency lands where the
 * design intended rather than wherever the repair happened to leave it.
 */
function restoreTriggerDensity(spec: GameSpec, configId: string): GameSpec {
  const feature = spec.features.freeSpins;
  if (!feature) return spec;
  const trigger = feature.triggerSymbolId;

  const fix = (strips: readonly (readonly string[])[]): string[][] => {
    const densities = strips
      .map((strip) => strip.filter((s) => s === trigger).length / strip.length)
      .filter((d) => d > 0);
    const target = densities.length > 0 ? densities.reduce((a, b) => a + b, 0) / densities.length : 0.02;

    return strips.map((strip) => {
      const present = strip.filter((s) => s === trigger).length;
      const wanted = Math.max(1, Math.round(strip.length * target));
      if (present >= wanted) return [...strip];

      const counts = new Map<string, number>();
      for (const symbol of strip) counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
      const donor = [...counts]
        .filter(([id]) => id !== trigger)
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
      if (!donor) return [...strip];

      const next = [...strip];
      let added = present;
      // Spread the insertions rather than clustering them: strip order is part
      // of the maths (ADR-0008).
      const stride = Math.max(1, Math.floor(next.length / (wanted - present + 1)));
      for (let i = 0; i < next.length && added < wanted; i += stride) {
        if (next[i] !== donor) continue;
        next[i] = trigger;
        added++;
      }
      return next;
    });
  };

  const rtpConfigs = spec.math.rtpConfigs.map((config) => {
    if (config.id !== configId) return config;
    return {
      ...config,
      baseStrips: fix(config.baseStrips),
      ...(config.freeSpinStrips ? { freeSpinStrips: fix(config.freeSpinStrips) } : {}),
    };
  });
  return { ...spec, math: { ...spec.math, rtpConfigs } };
}

function fail(
  spec: GameSpec,
  provenance: Provenance,
  failures: readonly StageFailure[],
  started: number,
  rtpReports: readonly RtpReport[] = [],
  healing: readonly { stage: string; attempts: readonly HealingAttempt[] }[] = [],
): BuildResult {
  return {
    ok: false,
    gameId: spec.id,
    spec,
    specHash: hashSpec(spec),
    rtpReports,
    markets: [],
    healing,
    failures,
    provenancePath: provenance.path,
    wallClockMs: Date.now() - started,
  };
}
