import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { compileGame } from '@slotforge/engine-core';
import {
  asReelSlot,
  parseGameSpec,
  pointer,
  validateGameSpec,
  type ReelSlotSpec,
} from '@slotforge/spec';
import { tuneAnalytic } from '../analytic/tuner';
import { rtpBpsOf, summarize } from '../metrics';
import { buildRtpReport } from '../report';
import { simulate } from '../worker/pool';

/**
 * `slotforge-tune` — tunes one RTP config and emits the compliance report.
 *
 * The objective is **computed**, not sampled, so the search finishes in
 * milliseconds. Simulation is kept solely as an independent cross-check that
 * the analytic model still describes the engine; it is never the search signal,
 * and the two share no code path — which is the only reason the cross-check
 * means anything (ADR-0009).
 */
interface Args {
  spec: string;
  config?: string;
  out?: string;
  write: boolean;
  crossCheckSpins: number;
  sigmaLimit: number;
  quiet: boolean;
}

function usage(): string {
  return (
    'usage: tune-cli --spec <path> [--config <id>] [--write] [--out <report.json>]\n' +
    '                [--cross-check-spins <n>] [--sigma-limit <n>] [--quiet]'
  );
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = {
    spec: '',
    write: false,
    quiet: false,
    crossCheckSpins: 100_000_000,
    sigmaLimit: 4,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    switch (flag) {
      case '--spec':
        args.spec = value ?? '';
        i++;
        break;
      case '--config':
        args.config = value;
        i++;
        break;
      case '--out':
        args.out = value;
        i++;
        break;
      case '--cross-check-spins':
        args.crossCheckSpins = Number(value);
        i++;
        break;
      case '--sigma-limit':
        args.sigmaLimit = Number(value);
        i++;
        break;
      case '--write':
        args.write = true;
        break;
      case '--quiet':
        args.quiet = true;
        break;
      default:
        if (flag?.startsWith('--')) throw new Error(`unknown flag ${flag}`);
    }
  }
  if (!args.spec) throw new Error(usage());
  return args;
}

function loadSpec(path: string): ReelSlotSpec | number {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const validated = validateGameSpec(raw);
  if (!validated.ok) {
    process.stderr.write(`spec failed ${validated.stage} validation:\n`);
    for (const issue of validated.issues) {
      process.stderr.write(`  ${issue.code} at ${pointer(issue.path)}: ${issue.message}\n`);
    }
    return 2;
  }
  return asReelSlot(validated.spec);
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const specPath = resolve(args.spec);
  const loaded = loadSpec(specPath);
  if (typeof loaded === 'number') return loaded;

  const spec = loaded;
  const configId = args.config ?? spec.math.defaultRtpConfig;

  /* ------------------------------------------------------------- tune */

  const started = Date.now();
  const result = tuneAnalytic(spec, configId, {
    onIteration: args.quiet
      ? undefined
      : (it) => {
          if (!it.accepted) return;
          process.stdout.write(
            `#${String(it.iteration).padStart(3)} ${it.phase.padEnd(7)} ` +
              `tilt=${it.tilt.toFixed(6).padStart(10)} rtp=${(it.rtpBps / 100).toFixed(4)}% ` +
              `delta=${it.deltaBps.toFixed(2)} bps  ${it.stripDelta.slice(0, 70)}\n`,
          );
        },
  });
  process.stdout.write(`\n${result.reason}\n  tuned in ${String(Date.now() - started)} ms\n`);
  if (!result.ok) {
    process.stderr.write(
      `SLOTFORGE_FAILURE ${JSON.stringify({
        stage: 's03',
        check: 'analytic-convergence',
        location: `${spec.id}:${configId}`,
        expected: `${(result.targetBps / 100).toFixed(2)}% +/- ${(result.toleranceBps / 100).toFixed(2)}%`,
        actual: `${(result.analyticRtpBps / 100).toFixed(4)}%`,
      })}\n`,
    );
    return 1;
  }

  /* ------------------------------------------------------- cross-check */

  const crossCheckSeed = 'analytic-cross-check';
  const game = compileGame(result.spec, configId);
  const acc = await simulate(result.spec, configId, crossCheckSeed, args.crossCheckSpins);
  const simulated = rtpBpsOf(acc);
  const metrics = summarize(acc, game.totalBet);
  const standardError = (metrics.volatilityIndex / 1.96 / Math.sqrt(args.crossCheckSpins)) * 10000;
  const delta = result.analyticRtpBps - simulated;
  const sigmas = standardError > 0 ? Math.abs(delta) / standardError : 0;

  process.stdout.write(
    `cross-check: simulated ${(simulated / 100).toFixed(4)}% over ${String(args.crossCheckSpins)} rounds\n` +
      `  delta ${delta.toFixed(2)} bps = ${sigmas.toFixed(2)} sigma (limit ${String(args.sigmaLimit)})\n` +
      `  VI ${metrics.volatilityIndex.toFixed(2)}  hit ${(metrics.hitRate * 100).toFixed(2)}%  ` +
      `feature 1/${metrics.featureFrequency?.toFixed(0) ?? '-'}  ` +
      `maxWin ${metrics.maxWinX.toFixed(0)}x  capped ${String(metrics.cappedRounds)}\n`,
  );

  const report = buildRtpReport({
    result,
    crossCheckAccumulator: acc,
    crossCheckSeed,
    sigmaLimit: args.sigmaLimit,
  });

  if (args.out) {
    mkdirSync(dirname(resolve(args.out)), { recursive: true });
    writeFileSync(resolve(args.out), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`report -> ${args.out}\n`);
  }

  if (!report.crossCheck.agrees) {
    process.stderr.write(
      `SLOTFORGE_FAILURE ${JSON.stringify({
        stage: 's03',
        check: 'analytic-vs-simulation',
        location: `${spec.id}:${configId}`,
        expected: `within ${String(args.sigmaLimit)} sigma (${(args.sigmaLimit * standardError).toFixed(2)} bps)`,
        actual: `${Math.abs(delta).toFixed(2)} bps (${sigmas.toFixed(2)} sigma)`,
      })}\n`,
    );
    return 1;
  }

  // The analytic model omits the max-win cap. Zero capped rounds is what makes
  // that omission harmless; anything else and the figure is an overestimate.
  if (metrics.cappedRounds > 0) {
    process.stderr.write(
      `SLOTFORGE_FAILURE ${JSON.stringify({
        stage: 's03',
        check: 'cap-negligible',
        location: `${spec.id}:${configId}`,
        expected: '0 capped rounds (the analytic model excludes capping)',
        actual: `${String(metrics.cappedRounds)} capped rounds`,
      })}\n`,
    );
    return 1;
  }

  if (args.write) {
    writeFileSync(specPath, `${JSON.stringify(parseGameSpec(result.spec), null, 2)}\n`);
    process.stdout.write(`tuned spec -> ${args.spec}\n`);
  }
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `tune-cli failed: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exitCode = 70;
  });
