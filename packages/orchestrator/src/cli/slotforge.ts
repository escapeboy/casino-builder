import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GameSpecSchema, withGameType } from '@slotforge/spec';
import { buildGame } from '../build';
import { parseBrief } from '../brief';

/**
 * `slotforge build` — brief or spec in, market builds out.
 *
 * Zero prompts. `--fully-autonomous` does not skip anything in the gates; it
 * only suppresses the human art-approval pause, which is off by default anyway.
 */
function usage(): string {
  return [
    'usage:',
    '  slotforge build --brief <brief.md> [--market A,B] [--out <dir>] [--fully-autonomous]',
    '  slotforge build --spec  <spec.json> [--market A,B] [--out <dir>] [--fully-autonomous]',
    '',
    'options:',
    '  --cross-check-spins <n>   rounds for the analytic cross-check (default 1e8)',
    '  --art stub|openai|cached  symbol art source (default stub; openai needs OPENAI_API_KEY)',
    '  --art-cache <dir>         root of the committed art cache (default art-cache)',
    '  --quiet                   only print the summary',
  ].join('\n');
}

function arg(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

async function build(argv: readonly string[]): Promise<number> {
  const briefPath = arg(argv, '--brief');
  const specPath = arg(argv, '--spec');
  if (!briefPath && !specPath) {
    process.stderr.write(`${usage()}\n`);
    return 64;
  }

  const outRoot = arg(argv, '--out') ?? 'games';
  const markets = arg(argv, '--market')
    ?.split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const crossCheckSpins = Number(arg(argv, '--cross-check-spins') ?? '100000000');
  const quiet = argv.includes('--quiet');

  const art = arg(argv, '--art') ?? 'stub';
  if (art !== 'stub' && art !== 'openai' && art !== 'cached') {
    process.stderr.write(`unknown --art mode "${art}"\n${usage()}\n`);
    return 64;
  }
  if (art === 'openai' && !process.env.OPENAI_API_KEY) {
    process.stderr.write('--art openai needs OPENAI_API_KEY in the environment\n');
    return 64;
  }

  const source = briefPath
    ? { brief: parseBrief(readFileSync(resolve(briefPath), 'utf8')) }
    : {
        // Structural parse only. Semantic validation belongs to the pipeline,
        // which can *repair* strip-level problems — rejecting them here would
        // mean the self-healing loop never sees the failures it exists for.
        spec: GameSpecSchema.parse(
          withGameType(JSON.parse(readFileSync(resolve(specPath!), 'utf8')) as unknown),
        ),
      };

  const started = Date.now();
  const result = await buildGame({
    ...source,
    ...(markets ? { markets } : {}),
    outRoot,
    crossCheckSpins,
    art,
    ...(arg(argv, '--art-cache') ? { artCacheRoot: arg(argv, '--art-cache') } : {}),
    fullyAutonomous: argv.includes('--fully-autonomous'),
    onEvent: quiet
      ? undefined
      : (event) =>
          process.stdout.write(
            `  ${event.stage.padEnd(10)} ${event.market ? `[${event.market}] ` : ''}${event.message}\n`,
          ),
  });

  process.stdout.write(
    `\n${result.ok ? 'BUILD OK' : 'BUILD FAILED'}  ${result.gameId}  ` +
      `${((Date.now() - started) / 1000).toFixed(1)}s\n` +
      `  spec       ${result.specHash.slice(0, 16)}\n` +
      `  rtp        ${result.rtpReports
        .map((r) => `${r.rtpConfig.id}=${(r.analytic.rtpBps / 100).toFixed(4)}%`)
        .join(' ')}\n` +
      result.markets
        .map(
          (m) =>
            `  ${m.market.padEnd(10)} ${m.outcomeMode.padEnd(9)} build=${m.buildHash.slice(0, 12)}` +
            `${m.poolHash ? ` pool=${m.poolHash.slice(0, 12)}` : ''} ` +
            `gates ${m.gateResults.filter((g) => g.ok).length}/${String(m.gateResults.length)}\n`,
        )
        .join('') +
      `  provenance ${result.provenancePath}\n`,
  );

  const healed = result.healing.filter((h) => h.attempts.length > 0);
  for (const stage of healed) {
    for (const attempt of stage.attempts) {
      process.stdout.write(
        `  self-heal  ${stage.stage} attempt ${String(attempt.attempt)}: ${attempt.note}\n`,
      );
    }
  }

  if (!result.ok) {
    for (const failure of result.failures) {
      process.stderr.write(`SLOTFORGE_FAILURE ${JSON.stringify(failure)}\n`);
    }
    return 1;
  }
  return 0;
}

const [command, ...rest] = process.argv.slice(2);
const run = command === 'build' ? build(rest) : Promise.resolve(-1);

run
  .then((code) => {
    if (code === -1) {
      process.stderr.write(`${usage()}\n`);
      process.exitCode = 64;
      return;
    }
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `slotforge failed: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exitCode = 70;
  });
