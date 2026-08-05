import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pointer, validateGameSpec } from '@slotforge/spec';
import { AssetPipelineError, buildAssetPack } from '../pipeline';

/**
 * `slotforge-pack` — generates and validates a game's asset pack.
 *
 * Only the offline stub generator is reachable here. The network-backed adapter
 * is opt-in and is never wired into a CLI a gate can run (constitution #7).
 */
function usage(): string {
  return 'usage: pack-cli --spec <path> --out <dir> [--no-sheet]';
}

function arg(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const specPath = arg(argv, '--spec');
  const outDir = arg(argv, '--out');
  if (!specPath || !outDir) {
    process.stderr.write(`${usage()}\n`);
    return 64;
  }

  const raw: unknown = JSON.parse(readFileSync(resolve(specPath), 'utf8'));
  const validated = validateGameSpec(raw);
  if (!validated.ok) {
    process.stderr.write(`spec failed ${validated.stage} validation:\n`);
    for (const issue of validated.issues) {
      process.stderr.write(`  ${issue.code} at ${pointer(issue.path)}: ${issue.message}\n`);
    }
    return 2;
  }

  try {
    const result = await buildAssetPack({
      spec: validated.spec,
      outDir,
      packSheet: !argv.includes('--no-sheet'),
    });
    const sheet = result.manifest.sheets[0];
    process.stdout.write(
      `pack -> ${result.outDir}\n` +
        `  slots      ${String(result.manifest.slots.length)}\n` +
        `  generator  ${result.manifest.generator} (network: ${String(result.manifest.generatorRequiresNetwork)})\n` +
        `  scorer     ${result.manifest.scorer} (real judgement: ${String(result.manifest.scorerIsRealJudgement)})\n` +
        (sheet
          ? `  sheet      ${String(sheet.width)}x${String(sheet.height)}, ${(sheet.used * 100).toFixed(1)}% used\n`
          : '') +
        `  packHash   ${result.manifest.packHash}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof AssetPipelineError) {
      process.stderr.write(`${error.message}\n`);
      for (const issue of error.issues) {
        process.stderr.write(
          `SLOTFORGE_FAILURE ${JSON.stringify({
            stage: 's07',
            check: issue.code,
            location: `art.assetSlots[${issue.slotId}]`,
            expected: issue.expected,
            actual: issue.actual,
          })}\n`,
        );
      }
      return 1;
    }
    throw error;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `pack-cli failed: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exitCode = 70;
  });
