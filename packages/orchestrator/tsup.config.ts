import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    cli: 'src/cli/slotforge.ts',
    // Every bundle that simulates ships its own worker: once math is inlined
    // here, the copy in packages/math/dist is no longer on a path this file can
    // resolve. `resolveWorkerUrl` looks for a sibling first, so this lands.
    'simulate-worker': '../math/src/worker/simulate-worker.ts',
  },
  outDir: 'dist',
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  noExternal: [/^@slotforge\//],
  // The rasteriser loads a platform-specific .node binary by dynamic require,
  // which cannot be bundled. Node resolves it from node_modules at runtime.
  external: ['@resvg/resvg-js'],
  outExtension: () => ({ js: '.mjs' }),
  clean: true,
  dts: false,
  sourcemap: true,
});
