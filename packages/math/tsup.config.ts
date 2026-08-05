import { defineConfig } from 'tsup';

// The simulation worker is the one artifact this package must ship as runnable
// JavaScript: `new Worker(url)` hands the file to Node, which cannot resolve the
// extensionless TypeScript imports the workspace uses (ADR-0001). Workspace
// dependencies are inlined so the bundle has no unresolvable relative imports.
export default defineConfig({
  entry: {
    'simulate-worker': 'src/worker/simulate-worker.ts',
    'tune-cli': 'src/cli/tune-cli.ts',
    'pool-cli': 'src/cli/pool-cli.ts',
  },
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
