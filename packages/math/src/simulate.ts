import { createRng, runRound, seedFromString, type CompiledGame } from '@slotforge/engine-core';
import { bucketFor, createAccumulator, type Accumulator } from './metrics';

/**
 * Shard count is **fixed**, not derived from the worker count.
 *
 * A simulation must produce the same numbers on a 4-core CI box as on a 14-core
 * laptop, or an RTP report means nothing. Rounds are partitioned into a constant
 * number of shards, each with its own deterministic seed; workers then take
 * whole shards. Change the machine, change the scheduling — never the result.
 */
export const SHARD_COUNT = 64;

export interface ShardRange {
  readonly shard: number;
  readonly rounds: number;
  readonly seed: string;
}

export function shardSeed(baseSeed: string, shard: number): string {
  return seedFromString(`${baseSeed}#${String(shard)}`);
}

/** Splits `rounds` across `SHARD_COUNT` shards, remainder to the earliest shards. */
export function planShards(baseSeed: string, rounds: number, shards = SHARD_COUNT): ShardRange[] {
  const base = Math.floor(rounds / shards);
  const extra = rounds % shards;
  const plan: ShardRange[] = [];
  for (let shard = 0; shard < shards; shard++) {
    const count = base + (shard < extra ? 1 : 0);
    if (count === 0) continue;
    plan.push({ shard, rounds: count, seed: shardSeed(baseSeed, shard) });
  }
  return plan;
}

/**
 * Simulates one shard into `acc`.
 *
 * Rounds are played through `runRound` — the same function the scenario player
 * and the pool generator use. There is no "simulation mode" evaluation.
 */
export function runShard(g: CompiledGame, seed: string, rounds: number, acc: Accumulator): void {
  const rng = createRng(seed);
  const bet = g.totalBet;
  const betBig = BigInt(bet);
  const provenance = { mode: 'live-rng', seed } as const;

  let totalWin = 0n;
  let sumWinSq = 0n;
  let hits = 0;
  let featureRounds = 0;
  let featureSpins = 0;
  let capped = 0;
  let maxWin = 0;
  const histogram = acc.histogram;

  for (let i = 0; i < rounds; i++) {
    const scenario = runRound(g, rng, { roundId: 'sim', provenance });
    const win = scenario.totals.win;

    const winBig = BigInt(win);
    totalWin += winBig;
    sumWinSq += winBig * winBig;
    if (win > 0) hits++;
    if (win > maxWin) maxWin = win;

    let spins = 0;
    let entered = false;
    for (const step of scenario.steps) {
      if (step.kind === 'free-spin') spins++;
      else if (step.kind === 'feature-enter') entered = true;
      else if (step.kind === 'cap-applied') capped++;
    }
    if (entered) {
      featureRounds++;
      featureSpins += spins;
    }

    const bucket = bucketFor(win, bet);
    histogram[bucket] = (histogram[bucket] ?? 0) + 1;
  }

  acc.rounds += BigInt(rounds);
  acc.totalBet += BigInt(rounds) * betBig;
  acc.totalWin += totalWin;
  acc.sumWinSq += sumWinSq;
  acc.hits += BigInt(hits);
  acc.featureRounds += BigInt(featureRounds);
  acc.featureSpins += BigInt(featureSpins);
  acc.cappedRounds += BigInt(capped);
  acc.maxWin = Math.max(acc.maxWin, maxWin);
}

/** Single-threaded simulation. Used by tests and as the worker-pool fallback path. */
export function simulateSync(g: CompiledGame, baseSeed: string, rounds: number): Accumulator {
  const acc = createAccumulator();
  for (const shard of planShards(baseSeed, rounds)) {
    runShard(g, shard.seed, shard.rounds, acc);
  }
  return acc;
}
