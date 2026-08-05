#!/usr/bin/env node
// Thin launcher. The real CLI lives in ../dist/cli.js and is produced by `pnpm --filter @slotforge/orchestrator build`.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const entry = new URL('../dist/cli.mjs', import.meta.url);

if (!existsSync(fileURLToPath(entry))) {
  process.stderr.write(
    'slotforge: CLI bundle not built. Run: pnpm --filter @slotforge/orchestrator build\n',
  );
  process.exit(70);
}

await import(entry.href);
