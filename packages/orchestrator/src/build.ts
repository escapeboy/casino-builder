import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROUND_SCENARIO_CONTRACT_VERSION, compileRound } from '@slotforge/engine-core';
import { OpenAiImageGenerator, buildAssetPack } from '@slotforge/asset-pipeline';
import {
  buildMeasuredReport,
  buildDrawGameReport,
  buildInstantWinReport,
  certifiedFromReport,
  meetsTolerance,
  tuneMeasured,
  type CertifiedRtp,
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
  asReelSlot,
  canonicalJson,
  pointer,
  rtpTargetOf,
  validateGameSpec,
  type GameSpec,
  type MarketProfile,
  type ReelSlotSpec,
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
  /**
   * Where symbol art comes from. `stub` is the default and the only mode a gate
   * runs; `openai` may call the API for anything missing from `artCacheRoot`,
   * `cached` reads that cache and nothing else.
   */
  readonly art?: 'stub' | 'openai' | 'cached';
  /** Root of the committed art cache. Per-game subdirectories live under it. */
  readonly artCacheRoot?: string;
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

  let authored: GameSpec;
  if (options.spec) {
    authored = options.spec;
  } else if (options.brief) {
    authored = authorSpec(options.brief);
  } else {
    throw new Error('buildGame needs either a brief or a spec');
  }

  let spec: GameSpec = authored;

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
    const failures = validation.issues.map((issue): StageFailure => ({
      stage: 'validate',
      check: issue.code,
      location: pointer(issue.path),
      expected: 'a spec that satisfies this rule',
      actual: issue.message,
      suggestedFix: 'correct the brief at this path',
    }));
    provenance.record({ stage: 'validate', ok: false, failures });
    return fail(spec, provenance, failures, started);
  }
  provenance.record({ stage: 'validate', ok: validation.ok, rules: 'structural' });
  emit(
    'validate',
    validation.ok ? 'spec validates' : 'structural ok; semantic issues deferred to maths',
  );

  /* -------------------------------------------------------- 3. maths */

  const healing: { stage: string; attempts: readonly HealingAttempt[] }[] = [];
  const rtpReports: RtpReport[] = [];
  const crossCheckSpins = options.crossCheckSpins ?? 100_000_000;

  // The one place the pipeline cares what kind of game it is building.
  const needsMeasuring =
    spec.gameType === 'reel-slot' &&
    (spec.features.cascade !== undefined ||
      spec.features.holdAndSpin !== undefined ||
      spec.payMode.kind === 'cluster');

  if (spec.gameType === 'reel-slot' && needsMeasuring) {
    /**
     * A cascading, hold-and-spin or cluster-pays slot cannot be *decomposed*, so
     * the exact tuner of ADR-0009 does not apply — `analyticRtp` refuses all
     * three outright rather than returning a confident wrong number. What runs instead is a
     * measured search over a paytable scale, and then a measured
     * certification.
     *
     * The three-seed split below is the whole substance of ADR-0014 decision 4.
     * Collapsing any two of them would produce a build that passes by having
     * been fitted to the sample it is judged on, which ADR-0006 showed is worth
     * nothing at all.
     */
    let slot = asReelSlot(spec);
    const sample = Math.min(crossCheckSpins, 8_000_000);

    for (const config of slot.math.rtpConfigs) {
      // Three seeds, all different, and the difference is the point (ADR-0006):
      // the tuner fits the first, the certified figure is measured on the
      // second, and the third exists only to contradict the second.
      const tuned = await tuneMeasured({
        spec: slot,
        rtpConfigId: config.id,
        tuningSeed: `tune-${config.id}`,
        // Sized to the tolerance, not picked for speed: a probe noisier than the
        // target band turns every bisection step into a coin flip (ADR-0006).
        roundsPerProbe: Math.min(crossCheckSpins, 4_000_000),
      });
      slot = tuned.spec;
      emit(
        'math',
        `${config.id}: tuned to scale ${tuned.scale.toFixed(4)} over ${String(tuned.iterations)} probes ` +
          `(tuning seed read ${(tuned.tuningRtpBps / 100).toFixed(4)}%, converged=${String(tuned.ok)})`,
      );

      const report = await buildMeasuredReport({
        spec: slot,
        rtpConfigId: config.id,
        certifySeed: `certify-${config.id}`,
        certifyRounds: sample,
        crossCheckSeed: `cross-check-${config.id}`,
        crossCheckRounds: sample,
      });
      rtpReports.push(report);

      if (!report.analytic.inTolerance || !report.crossCheck.agrees) {
        const measured = report.analytic;
        const interval =
          measured.basis === 'measured'
            ? ` (+/-${(measured.confidenceSigmas * measured.standardErrorBps).toFixed(2)} bps over ` +
              `${String(measured.rounds)} rounds; ${measured.roundsRequiredForTolerance.toExponential(1)} ` +
              'would be needed for this tolerance)'
            : '';
        const failure: StageFailure = {
          stage: 'math',
          check: report.analytic.inTolerance ? 'cross-check-disagrees' : 'rtp-out-of-tolerance',
          location: `math.rtpConfigs[${config.id}]`,
          expected: `${(config.targetRtpBps / 100).toFixed(2)}% +/- ${(config.toleranceBps / 100).toFixed(2)}%`,
          actual: `${(report.analytic.rtpBps / 100).toFixed(4)}%${interval}`,
          suggestedFix:
            'a measured game is tuned by scaling its payouts, and this is as close as that got: ' +
            'reshape the strips or the paytable in the brief, widen the tolerance to what the ' +
            'sample supports, or raise the sample size',
        };
        provenance.record({ stage: 'math', config: config.id, ok: false });
        return fail(spec, provenance, [failure], started, rtpReports, healing);
      }

      provenance.record({
        stage: 'math',
        config: config.id,
        ok: true,
        basis: 'measured',
        rtpBps: report.analytic.rtpBps,
        sigmas: report.crossCheck.sigmas,
      });
      emit('math', `${config.id}: ${(report.analytic.rtpBps / 100).toFixed(4)}% (measured)`);
    }

    // The tuner rewrote the paytable, so the spec that ships is the tuned one.
    spec = slot;
  } else if (spec.gameType === 'reel-slot') {
    let slot = asReelSlot(spec);

    for (const config of slot.math.rtpConfigs) {
      const outcome = await healingLoop<ReelSlotSpec>({
        run: async () => {
          // The maths stage owns the strips, so it is where strip-level semantic
          // failures surface and where they are repaired.
          const semantic = validateGameSpec(slot);
          if (!semantic.ok) {
            throw new StageError(
              semantic.issues.map((issue) => ({
                stage: 'math',
                check: issue.code,
                location: pointer(issue.path),
                expected: 'a slot that satisfies this rule',
                actual: issue.message,
                suggestedFix: repairHintFor(issue.code),
              })),
            );
          }

          const tuned = tuneAnalytic(slot, config.id);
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

          const acc = await simulate(
            tuned.spec,
            config.id,
            'orchestrator-cross-check',
            crossCheckSpins,
          );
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
                suggestedFix:
                  'raise maxWinCapX, or accept simulation as the RTP source for this config',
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
            (f) =>
              f.check === 'FEATURE_TRIGGER_UNREACHABLE' ||
              f.check === 'FEATURE_RETRIGGER_UNREACHABLE',
          );
          if (unreachable.length === 0) return null;
          const before = slot;
          slot = asReelSlot(restoreTriggerDensity(slot, config.id));
          if (slot === before) return null;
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
        return fail(slot, provenance, outcome.failures, started, rtpReports, healing);
      }
      slot = outcome.value;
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

    spec = slot;
  } else {
    // Neither a scratch card nor a draw game has anything to tune: the payout
    // distribution is *stated* rather than emergent, so there is no strip to
    // repair and no healing loop to run. What is left is to compute the exact
    // figure and give the cross-check a chance to contradict it.
    //
    // The two differ only in which surface the designer controls — a card's
    // prize weights, a draw's paytable — and that shows up in exactly one
    // place: the repair hint on failure.
    const stated = spec;
    for (const config of stated.math.rtpConfigs) {
      const crossCheckSeed = `orchestrator-cross-check-${config.id}`;
      const crossCheckRounds = Math.min(crossCheckSpins, 2_000_000);
      const report =
        stated.gameType === 'instant-win'
          ? buildInstantWinReport({
              spec: stated,
              rtpConfigId: config.id,
              crossCheckSeed,
              crossCheckRounds,
            })
          : buildDrawGameReport({
              spec: stated,
              rtpConfigId: config.id,
              crossCheckSeed,
              crossCheckRounds,
            });
      rtpReports.push(report);
      if (!report.analytic.inTolerance || !report.crossCheck.agrees) {
        const failure: StageFailure = {
          stage: 'math',
          check: report.analytic.inTolerance ? 'cross-check-disagrees' : 'rtp-out-of-tolerance',
          location: `math.rtpConfigs[${config.id}]`,
          expected: `${(config.targetRtpBps / 100).toFixed(2)}% +/- ${(config.toleranceBps / 100).toFixed(2)}%`,
          actual: `${(report.analytic.rtpBps / 100).toFixed(4)}% at ${report.crossCheck.sigmas.toFixed(2)} sigma`,
          suggestedFix:
            stated.gameType === 'instant-win'
              ? 'solve the losing weight for the target: solveLosingWeight() in @slotforge/math'
              : 'solve the paytable for the target: solvePaytable() in @slotforge/math',
        };
        provenance.record({ stage: 'math', config: config.id, ok: false });
        return fail(spec, provenance, [failure], started, rtpReports, healing);
      }
      provenance.record({
        stage: 'math',
        config: config.id,
        ok: true,
        rtpBps: report.analytic.rtpBps,
        sigmas: report.crossCheck.sigmas,
      });
      emit('math', `${config.id}: ${(report.analytic.rtpBps / 100).toFixed(4)}%`);
    }
  }

  writeFileSync(join(gameDir, 'spec.json'), `${JSON.stringify(spec, null, 2)}\n`);
  const specHash = hashSpec(spec);

  /* ------------------------------------------------------- 4. assets */

  const assetDir = join(gameDir, 'assets');
  const artMode = options.art ?? 'stub';
  const pack = await buildAssetPack({
    spec,
    outDir: assetDir,
    ...(artMode === 'stub'
      ? {}
      : {
          generator: new OpenAiImageGenerator({
            apiKey: process.env.OPENAI_API_KEY ?? '',
            cacheDir: join(options.artCacheRoot ?? 'art-cache', spec.id),
            offline: artMode === 'cached',
            onProgress: (message) => {
              emit('assets', message);
            },
          }),
        }),
  });
  provenance.record({
    stage: 'assets',
    ok: true,
    packHash: pack.manifest.packHash,
    slots: pack.manifest.slots.length,
  });
  emit(
    'assets',
    `${String(pack.manifest.slots.length)} slots, hash ${pack.manifest.packHash.slice(0, 12)}`,
  );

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
    buildMarket({
      spec,
      market,
      rtpReports,
      gameDir,
      specHash,
      packHash: pack.manifest.packHash,
      emit,
      provenance,
    }),
  );

  const marketFailures = markets.flatMap((m) =>
    m.gateResults
      .filter((g) => !g.ok)
      .map((g): StageFailure => ({
        stage: `market:${m.market}`,
        check: g.check,
        location: `markets[${m.market}]`,
        expected: 'the market gate to pass',
        actual: g.detail,
        suggestedFix: 'inspect the market build artefacts',
      })),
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

/**
 * The certified return for one config, taken from the report the maths stage
 * already produced.
 *
 * Read back rather than recomputed, so the figure the market gate checks is
 * *the figure in the compliance package* — error bar included. Recomputing
 * would leave room for the gate and the artefact to disagree, and it would also
 * mean re-simulating a cascading game once per market for an answer that has
 * not changed.
 *
 * The type is `CertifiedRtp` rather than a number because a measured return is
 * an interval (ADR-0014). A bare `number` would have been enough for every
 * game type shipped today, which is exactly the problem: the first measured one
 * would have slipped in behind that signature with its error bar dropped on the
 * way, and been compared against a five basis point tolerance as though it were
 * computed.
 */
function certifiedRtpFor(reports: readonly RtpReport[], rtpConfigId: string): CertifiedRtp {
  const report = reports.find((r) => r.rtpConfig.id === rtpConfigId);
  if (!report) throw new Error(`no rtp report for config "${rtpConfigId}"`);
  return certifiedFromReport(report.analytic);
}

/* ------------------------------------------------------------ per market */

interface MarketBuildInput {
  readonly spec: GameSpec;
  readonly market: MarketProfile;
  /** The reports the maths stage produced, one per rtpConfig. */
  readonly rtpReports: readonly RtpReport[];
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

  // The compiled round is game-type agnostic; only the *figure* behind the gate
  // differs, so the branch produces a number and nothing else. A switch rather
  // than a ternary chain, so a fourth game type fails to compile here instead
  // of silently inheriting whichever branch happened to be last.
  const game = compileRound(spec, market.rtpConfig);
  const certified = certifiedRtpFor(input.rtpReports, market.rtpConfig);
  const { targetRtpBps, toleranceBps } = rtpTargetOf(spec, market.rtpConfig);

  record(
    'rtp-in-tolerance',
    meetsTolerance(certified, targetRtpBps, toleranceBps),
    `${(certified.rtpBps / 100).toFixed(4)}% vs ${(targetRtpBps / 100).toFixed(2)}%` +
      (certified.basis === 'measured'
        ? ` +/-${(certified.confidenceSigmas * certified.standardErrorBps).toFixed(2)} bps (measured)`
        : ' (exact)'),
  );
  record(
    'director-available',
    spec.presentation.directors.includes(market.presentation.director),
    market.presentation.director,
  );

  /* -------------------------------------------- what the market advertises
   *
   * `maxWinCapDisplay` is the figure on the marketing: "WIN UP TO 2500x". It
   * was never checked against anything, and eight of the thirty market builds
   * were advertising a prize the game cannot pay — bone-and-salt promised 500x
   * on a game whose largest possible win is 123x, and kilnwright's pool market
   * promised 10,000x from a pool whose best ticket is 31.5x.
   *
   * A cap is not a prize. `maxWinCapX` bounds a win from above; it says nothing
   * about whether anything reaches it, and for most reel slots nothing does.
   *
   * Only claimed where it can be proved. A draw game and a scratch card have an
   * enumerated space, so the largest prize is exact. A reel slot's maximum is a
   * search over every stop combination and is not known here — so this stays
   * silent for one rather than asserting a bound it cannot compute. The pool
   * check below has no such gap: a pool is a finite list of tickets. */
  const advertised = market.presentation.maxWinCapDisplay;
  const analytic = input.rtpReports.find((r) => r.rtpConfig.id === market.rtpConfig)?.analytic;
  const exactTopX = analytic && 'topPrizeX' in analytic ? analytic.topPrizeX : undefined;
  if (advertised !== undefined && exactTopX !== undefined) {
    record(
      'advertised-top-prize-exists',
      advertised <= exactTopX,
      `advertises ${String(advertised)}x; the largest prize the game enumerates is ${String(exactTopX)}x`,
    );
  }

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

    /* The pool *is* the game for this market: a player draws one of these
       tickets and nothing else exists. So the advertised prize either sits in
       the list or it cannot be won at all — this is exact, and it holds for a
       reel slot too, where the live-rng maximum is unknowable.
       `pool:max-win-presence` next door looks similar and is not: it asserts a
       fixed 20x floor, which every one of the six failing markets cleared. */
    if (advertised !== undefined) {
      const bestX = pool.manifest.aggregate.maxWinMinor / game.totalBet;
      record(
        'pool:advertised-top-prize-reachable',
        bestX >= advertised,
        `advertises ${String(advertised)}x; the best of ${String(market.outcome.poolSize)} tickets pays ${bestX.toFixed(1)}x`,
      );
    }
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
    roundScenarioContract: ROUND_SCENARIO_CONTRACT_VERSION,
  };
  const buildHash = createHash('sha256').update(canonicalJson(buildBody)).digest('hex');

  writeFileSync(
    join(dir, 'build.json'),
    `${JSON.stringify({ ...buildBody, buildHash, gates }, null, 2)}\n`,
  );

  input.provenance.record({
    stage: 'market',
    market: market.id,
    buildHash,
    poolHash,
    gates: gates.length,
  });
  emit(
    'market',
    `${market.id}: ${gates.filter((g) => g.ok).length}/${String(gates.length)} checks`,
    market.id,
  );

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
function restoreTriggerDensity(spec: ReelSlotSpec, configId: string): ReelSlotSpec {
  const feature = spec.features.freeSpins;
  if (!feature) return spec;
  const trigger = feature.triggerSymbolId;

  const fix = (strips: readonly (readonly string[])[]): string[][] => {
    const densities = strips
      .map((strip) => strip.filter((s) => s === trigger).length / strip.length)
      .filter((d) => d > 0);
    const target =
      densities.length > 0 ? densities.reduce((a, b) => a + b, 0) / densities.length : 0.02;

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
