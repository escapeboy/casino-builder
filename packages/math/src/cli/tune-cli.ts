import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseGameSpec, pointer, validateGameSpec } from '@slotforge/spec';
import { buildRtpReport } from '../report';
import { tuneRtp, type TunerIteration } from '../tuner';

/**
 * `slotforge-tune` — tunes one RTP config and emits the compliance report.
 *
 * Built as a standalone bundle because it must run under plain Node (the
 * orchestrator shells out to it in S8, and workers need a real .mjs anyway).
 */
interface Args {
  spec: string;
  config?: string;
  out?: string;
  write: boolean;
  iterationSpins?: number;
  verifySpins?: number;
  quiet: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { spec: '', write: false, quiet: false };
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
      case '--iteration-spins':
        args.iterationSpins = Number(value);
        i++;
        break;
      case '--verify-spins':
        args.verifySpins = Number(value);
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
  if (!args.spec) throw new Error('usage: tune-cli --spec <path> [--config <id>] [--write] [--out <report.json>]');
  return args;
}

function formatIteration(it: TunerIteration): string {
  return (
    `#${String(it.iteration).padStart(2)} ${it.phase.padEnd(7)} ` +
    `tilt=${it.tilt.toFixed(5).padStart(9)} n=${(it.spins / 1e6).toFixed(0).padStart(4)}M ` +
    `rtp=${(it.rtpBps / 100).toFixed(3)}% delta=${(it.deltaBps / 100).toFixed(3)}% ` +
    `+/-${(it.standardErrorBps / 100).toFixed(3)}% ${it.accepted ? 'ACCEPT' : '      '} ` +
    it.stripDelta.slice(0, 100)
  );
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const specPath = resolve(args.spec);
  const raw: unknown = JSON.parse(readFileSync(specPath, 'utf8'));

  const validated = validateGameSpec(raw);
  if (!validated.ok) {
    process.stderr.write(`spec failed ${validated.stage} validation:\n`);
    for (const issue of validated.issues) {
      process.stderr.write(`  ${issue.code} at ${pointer(issue.path)}: ${issue.message}\n`);
    }
    return 2;
  }

  const spec = validated.spec;
  const configId = args.config ?? spec.math.defaultRtpConfig;
  const iterationSpins = args.iterationSpins ?? 10_000_000;

  const result = await tuneRtp(spec, configId, {
    iterationSpins,
    ...(args.verifySpins ? { verifySpins: args.verifySpins } : {}),
    onIteration: args.quiet ? undefined : (it) => process.stdout.write(`${formatIteration(it)}\n`),
  });

  const report = buildRtpReport({
    result,
    iterationSpins,
    tuningSeed: 'slotforge-tune',
    verificationSeed: 'slotforge-verify',
  });

  if (args.out) {
    mkdirSync(dirname(resolve(args.out)), { recursive: true });
    writeFileSync(resolve(args.out), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`report -> ${args.out}\n`);
  }

  if (args.write) {
    // Round-trip through the parser so a written spec is always a valid spec.
    writeFileSync(specPath, `${JSON.stringify(parseGameSpec(result.spec), null, 2)}\n`);
    process.stdout.write(`tuned spec -> ${args.spec}\n`);
  }

  process.stdout.write(`\n${result.reason}\n`);
  return result.ok ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`tune-cli failed: ${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 70;
  });
