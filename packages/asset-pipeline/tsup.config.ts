import { defineConfig } from 'tsup';

// `pack-cli` is the binary the S7 gate and the S8 orchestrator both run, so it
// ships as a real bundle for the same reason the math CLIs do (ADR-0001).
export default defineConfig({
  entry: { 'pack-cli': 'src/cli/pack-cli.ts' },
  outDir: 'dist',
  format: ['esm'],
  outExtension: () => ({ js: '.mjs' }),
  platform: 'node',
  target: 'node22',
  noExternal: [/^@slotforge\//],
  clean: true,
  dts: false,
  sourcemap: true,
});
