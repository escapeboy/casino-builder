import { availableParallelism } from 'node:os';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { asReelSlot, type GameSpec } from '@slotforge/spec';
import { createAccumulator, mergeAccumulators, type Accumulator } from '../metrics';
import { SHARD_COUNT, planShards, type ShardRange } from '../simulate';

/**
 * The worker is a **built** bundle, not a source file: Node cannot load the
 * extensionless TypeScript imports the packages use (ADR-0001). Build it with
 * `pnpm --filter @slotforge/math build`.
 *
 * Two call sites resolve it from different places — this module runs from
 * `src/worker/` under Vitest and from `dist/` inside the bundled CLI — so the
 * candidates are tried in order rather than assumed.
 */
const WORKER_CANDIDATES = [
  // bundled: dist/tune-cli.mjs -> dist/simulate-worker.mjs
  new URL('./simulate-worker.mjs', import.meta.url),
  // from source: src/worker/pool.ts -> dist/simulate-worker.mjs
  new URL('../../dist/simulate-worker.mjs', import.meta.url),
];

export function resolveWorkerUrl(): URL {
  for (const candidate of WORKER_CANDIDATES) {
    if (existsSync(fileURLToPath(candidate))) return candidate;
  }
  throw new WorkerBundleMissingError(
    WORKER_CANDIDATES.map((c) => fileURLToPath(c)).join('\n  or '),
  );
}

export class WorkerBundleMissingError extends Error {
  constructor(path: string) {
    super(
      `simulation worker bundle not found at ${path}\n` +
        'Build it first:  pnpm --filter @slotforge/math build',
    );
    this.name = 'WorkerBundleMissingError';
  }
}

export interface SimulateOptions {
  /** Defaults to `availableParallelism() - 2`, clamped to [1, shard count]. */
  readonly workers?: number;
  readonly workerUrl?: URL;
  /** Forces the in-process path. Results are identical — shards are fixed. */
  readonly singleThreaded?: boolean;
}

export function defaultWorkerCount(): number {
  const cores = availableParallelism();
  return Math.max(1, Math.min(SHARD_COUNT, cores - 2));
}

/** Round-robin so every worker gets a comparable mix, whatever the shard sizes. */
function partition(shards: readonly ShardRange[], workers: number): ShardRange[][] {
  const buckets: ShardRange[][] = Array.from({ length: workers }, () => []);
  shards.forEach((shard, i) => {
    buckets[i % workers]?.push(shard);
  });
  return buckets.filter((b) => b.length > 0);
}

function runWorker(url: URL, spec: GameSpec, rtpConfigId: string, shards: ShardRange[]) {
  return new Promise<Accumulator>((resolve, reject) => {
    const worker = new Worker(url, {
      workerData: { spec, rtpConfigId, shards },
    });
    let settled = false;
    worker.once('message', (acc: Accumulator) => {
      settled = true;
      resolve(acc);
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`simulation worker exited with code ${String(code)}`));
    });
  });
}

/**
 * Runs `rounds` rounds across worker threads and returns the merged accumulator.
 *
 * The result does not depend on the worker count: shards are fixed at
 * {@link SHARD_COUNT} and merging is associative, so this returns exactly what
 * `simulateSync` would.
 */
export async function simulate(
  spec: GameSpec,
  rtpConfigId: string,
  baseSeed: string,
  rounds: number,
  options: SimulateOptions = {},
): Promise<Accumulator> {
  const shards = planShards(baseSeed, rounds);
  if (shards.length === 0) return createAccumulator();

  if (options.singleThreaded) {
    const { compileGame } = await import('@slotforge/engine-core');
    const { runShard } = await import('../simulate');
    const game = compileGame(asReelSlot(spec), rtpConfigId);
    const acc = createAccumulator();
    for (const shard of shards) runShard(game, shard.seed, shard.rounds, acc);
    return acc;
  }

  const url = options.workerUrl ?? resolveWorkerUrl();
  const workers = Math.max(1, Math.min(options.workers ?? defaultWorkerCount(), shards.length));
  const results = await Promise.all(
    partition(shards, workers).map((slice) => runWorker(url, spec, rtpConfigId, slice)),
  );

  return results.reduce<Accumulator>(
    (acc, result) => mergeAccumulators(acc, result),
    createAccumulator(),
  );
}
