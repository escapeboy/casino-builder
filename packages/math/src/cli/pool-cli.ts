import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compileRound, PoolSource } from '@slotforge/engine-core';
import {
  asReelSlot,
  parseGameSpec,
  pointer,
  validateGameSpec,
  type ReelSlotSpec,
} from '@slotforge/spec';
import { withinTolerance } from '../metrics';
import { generatePool, writePool } from '../pool/generate';
import { formatPoolGateReport, runPoolGates } from '../pool/gates';
import { loadPool } from '../pool/load';

/**
 * `slotforge-pool` — generate and verify outcome pools.
 *
 * A standalone binary rather than a Vitest case: generating and replaying 10^6
 * tickets holds the event loop for tens of seconds, which starves the test
 * runner's reporter RPC. More importantly this is the tool the orchestrator
 * (S8) actually shells out to, so the gate exercises the shipped path.
 */

function usage(): string {
  return [
    'usage:',
    '  pool-cli generate --spec <path> [--config <id>] --pool-id <id> --count <n> --out <dir>',
    '  pool-cli verify   --spec <path> --manifest <path> [--min-top-win-x <n>]',
  ].join('\n');
}

function arg(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

function loadSpec(path: string): ReelSlotSpec {
  const raw: unknown = JSON.parse(readFileSync(resolve(path), 'utf8'));
  const result = validateGameSpec(raw);
  if (!result.ok) {
    process.stderr.write(`spec failed ${result.stage} validation:\n`);
    for (const issue of result.issues) {
      process.stderr.write(`  ${issue.code} at ${pointer(issue.path)}: ${issue.message}\n`);
    }
    process.exit(2);
  }
  return asReelSlot(parseGameSpec(raw));
}

function cmdGenerate(argv: readonly string[]): number {
  const specPath = arg(argv, '--spec');
  const poolId = arg(argv, '--pool-id');
  const count = Number(arg(argv, '--count') ?? '0');
  const out = arg(argv, '--out');
  if (!specPath || !poolId || !out || !Number.isInteger(count) || count < 1) {
    process.stderr.write(`${usage()}\n`);
    return 64;
  }

  const spec = loadSpec(specPath);
  const configId = arg(argv, '--config') ?? spec.math.defaultRtpConfig;

  const started = Date.now();
  const pool = generatePool({ spec, rtpConfigId: configId, poolId, ticketCount: count });
  const written = writePool(pool, out);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  process.stdout.write(
    `generated ${String(count)} tickets in ${seconds}s\n` +
      `  manifest       ${written.manifestPath}\n` +
      `  tickets        ${written.ticketsPath}\n` +
      `  pool RTP       ${(pool.manifest.aggregate.rtpBps / 100).toFixed(3)}%\n` +
      `  replacements   ${String(pool.manifest.generation.replacements)}\n` +
      `  max win        ${pool.manifest.aggregate.maxWinX.toFixed(1)}x\n` +
      `  poolHash       ${pool.manifest.poolHash}\n`,
  );
  return 0;
}

function cmdVerify(argv: readonly string[]): number {
  const specPath = arg(argv, '--spec');
  const manifestPath = arg(argv, '--manifest');
  if (!specPath || !manifestPath) {
    process.stderr.write(`${usage()}\n`);
    return 64;
  }

  const spec = loadSpec(specPath);
  let loaded;
  try {
    loaded = loadPool(manifestPath);
  } catch (error) {
    emitFailure('pool-load', manifestPath, 'a readable, well-formed pool', String(error));
    return 1;
  }

  const minTopWinX = Number(arg(argv, '--min-top-win-x') ?? '20');
  const report = runPoolGates({
    spec,
    manifest: loaded.manifest,
    ticketBytes: loaded.ticketBytes,
    minTopWinX,
  });
  process.stdout.write(`${formatPoolGateReport(report)}\n`);

  if (!report.ok) {
    for (const check of report.checks) {
      if (check.ok) continue;
      emitFailure(check.check, manifestPath, check.expected ?? '', check.actual ?? '');
    }
    return 1;
  }

  // Independent of the gate's own replay: draw every ticket through PoolSource
  // and reproduce the manifest aggregate exactly.
  const game = compileRound(spec, loaded.manifest.rtpConfigId);
  const source = new PoolSource({ game, pool: loaded.descriptor });
  let replayed = 0n;
  for (let i = 0; i < loaded.tickets.length; i++) {
    replayed += BigInt(source.drawAt(i).totals.win);
  }
  if (replayed.toString() !== loaded.manifest.aggregate.totalWinMinor) {
    emitFailure(
      'aggregate-replay',
      manifestPath,
      loaded.manifest.aggregate.totalWinMinor,
      replayed.toString(),
    );
    return 1;
  }

  const bet = BigInt(loaded.tickets.length) * BigInt(game.totalBet);
  const config = spec.math.rtpConfigs.find((c) => c.id === loaded.manifest.rtpConfigId);
  if (config && !withinTolerance(replayed, bet, config.targetRtpBps, config.toleranceBps)) {
    emitFailure(
      'aggregate-rtp-replay',
      manifestPath,
      `${(config.targetRtpBps / 100).toFixed(2)}% +/- ${(config.toleranceBps / 100).toFixed(2)}%`,
      `${(Number((replayed * 1000000n) / bet) / 10000).toFixed(4)}%`,
    );
    return 1;
  }

  process.stdout.write(
    `PASS  aggregate-replay: ${String(loaded.tickets.length)} tickets replayed to ${replayed.toString()} minor units\n`,
  );
  return 0;
}

/** Structured failure line the S8 self-healing loop parses (ADR-0002). */
function emitFailure(check: string, location: string, expected: string, actual: string): void {
  process.stderr.write(
    `SLOTFORGE_FAILURE ${JSON.stringify({ stage: 's04', check, location, expected, actual })}\n`,
  );
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'generate':
    process.exitCode = cmdGenerate(rest);
    break;
  case 'verify':
    process.exitCode = cmdVerify(rest);
    break;
  default:
    process.stderr.write(`${usage()}\n`);
    process.exitCode = 64;
}
