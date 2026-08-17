import { parentPort, workerData } from 'node:worker_threads';
import { compileGame } from '@slotforge/engine-core';
import { asReelSlot, parseGameSpec } from '@slotforge/spec';
import { createAccumulator } from '../metrics';
import { runShard, type ShardRange } from '../simulate';

export interface SimulateWorkerData {
  readonly spec: unknown;
  readonly rtpConfigId: string;
  readonly shards: readonly ShardRange[];
}

const data = workerData as SimulateWorkerData;
const game = compileGame(asReelSlot(parseGameSpec(data.spec)), data.rtpConfigId);

const acc = createAccumulator();
for (const shard of data.shards) {
  runShard(game, shard.seed, shard.rounds, acc);
}

// bigint survives structured clone, so the accumulator crosses the thread
// boundary without a lossy string round-trip.
parentPort?.postMessage(acc);
