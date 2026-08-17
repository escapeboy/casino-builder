import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pointer, validateGameSpec } from '@slotforge/spec';
import { OpenAiImageGenerator } from '../openai-generator';
import { AssetPipelineError, buildAssetPack } from '../pipeline';
import type { AssetGenerator } from '../types';

/**
 * `slotforge-pack` — generates and validates a game's asset pack.
 *
 * `--art` defaults to the offline stub, which is the only mode a gate ever runs
 * (constitution #7). The other two are opt-in and split the network step away
 * from the build step:
 *
 *   openai  may call the API for any slot missing from the art cache
 *   cached  reads that cache and nothing else — offline, and reproducible
 *
 * So art is bought once with `openai`, committed, and every build after it is
 * `cached`: same bytes, no network, no spend.
 */
function usage(): string {
  return [
    'usage: pack-cli --spec <path> --out <dir> [--no-sheet]',
    '                [--art stub|openai|cached] [--art-cache <dir>]',
    '',
    '  --art openai needs OPENAI_API_KEY in the environment.',
  ].join('\n');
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

  const art = arg(argv, '--art') ?? 'stub';
  if (art !== 'stub' && art !== 'openai' && art !== 'cached') {
    process.stderr.write(`unknown --art mode "${art}"\n${usage()}\n`);
    return 64;
  }

  let generator: AssetGenerator | undefined;
  if (art !== 'stub') {
    const apiKey = process.env.OPENAI_API_KEY ?? '';
    if (art === 'openai' && !apiKey) {
      process.stderr.write('--art openai needs OPENAI_API_KEY in the environment\n');
      return 64;
    }
    generator = new OpenAiImageGenerator({
      apiKey,
      cacheDir: arg(argv, '--art-cache') ?? resolve('art-cache', validated.spec.id),
      offline: art === 'cached',
      onProgress: (message) => process.stdout.write(`  art  ${message}\n`),
    });
  }

  try {
    const result = await buildAssetPack({
      spec: validated.spec,
      outDir,
      packSheet: !argv.includes('--no-sheet'),
      ...(generator ? { generator } : {}),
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
