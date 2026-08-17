import { createReadStream, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Serves the factory's output tree at `/games/<id>/...` so the shell can run a
 * generated game via `?game=<id>`. It sits outside `publicDir` on purpose:
 * `games/` is build output, not a committed asset pack, and mounting it here
 * keeps the two apart instead of copying artefacts into the shell.
 */
function generatedGames(root: string): Plugin {
  const types: Record<string, string> = {
    '.json': 'application/json',
    '.png': 'image/png',
  };
  return {
    name: 'slotforge-generated-games',
    configureServer(server) {
      server.middlewares.use('/games', (req, res, next) => {
        const path = resolve(root, `.${(req.url ?? '/').split('?')[0] ?? '/'}`);
        // Path traversal: a request for `/games/../../etc/passwd` must not escape.
        if (!path.startsWith(`${root}/`) || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
          next();
          return;
        }
        res.setHeader('content-type', types[path.slice(path.lastIndexOf('.'))] ?? 'text/plain');
        createReadStream(path).pipe(res);
      });
    },
  };
}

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
  plugins: [generatedGames(resolve(import.meta.dirname, '../../games'))],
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
