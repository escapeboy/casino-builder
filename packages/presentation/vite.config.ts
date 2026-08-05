import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * The game shell.
 *
 * `publicDir` points at the **generated** asset packs (S7), so
 * `assets/<gameId>/*` is served at `/<gameId>/*`. The packs are byte-reproducible
 * output of `pack-cli`, committed so the shell runs without a build step; a
 * different pack is one `?pack=` away and nothing in the shell changes.
 */
export default defineConfig({
  root: resolve(import.meta.dirname, 'shell'),
  publicDir: resolve(import.meta.dirname, 'assets'),
  build: {
    outDir: resolve(import.meta.dirname, 'dist-shell'),
    emptyOutDir: true,
    // Deterministic output helps the S6 visual baselines stay stable.
    sourcemap: true,
    target: 'es2022',
  },
  // Bound to 127.0.0.1 explicitly: `localhost` resolves IPv6-first on Node 17+,
  // and the Playwright gate polls 127.0.0.1. Leaving it implicit made the gate
  // time out waiting for a server that was already up on ::1.
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: true,
  },
});
