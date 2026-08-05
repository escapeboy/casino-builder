import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  ROUND_SCENARIO_CONTRACT_VERSION,
  compileGame,
  createRng,
  runRound,
  seedFromString,
  type CompiledGame,
} from '@slotforge/engine-core';
import { canonicalJson, getRtpConfig, type GameSpec } from '@slotforge/spec';
import { hashSpec, sha256Hex } from '../hash';
import { SHARD_COUNT, planShards } from '../simulate';
import {
  POOL_FORMAT_VERSION,
  POOL_RECORD_BYTES,
  PoolManifestSchema,
  SealedPoolManifestSchema,
  encodeTickets,
  type PoolManifest,
  type TicketRecord,
} from './format';

export interface GeneratePoolOptions {
  readonly spec: GameSpec;
  readonly rtpConfigId: string;
  readonly poolId: string;
  readonly ticketCount: number;
  readonly baseSeed?: string;
  /**
   * Balance the finished pool onto its RTP target by replacing tickets
   * (default true). See the note on `balancing` below for why a pool that is
   * merely *sampled* cannot satisfy an RTP tolerance.
   */
  readonly balance?: boolean;
  /** Replacement budget. Exceeding it is a hard failure, never a silent pass. */
  readonly maxReplacements?: number;
}

export class PoolBalanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PoolBalanceError';
  }
}

export interface GeneratedPool {
  readonly manifest: PoolManifest;
  readonly tickets: TicketRecord[];
  readonly ticketBytes: Uint8Array;
}

/**
 * Seals a manifest: the hash covers the canonical manifest *including*
 * `ticketsSha256`, so one hash protects both files. Changing a byte of the
 * ticket table changes `ticketsSha256`, which changes `poolHash`.
 */
export function sealManifest(body: unknown): PoolManifest {
  const parsed = PoolManifestSchema.parse(body);
  const poolHash = sha256Hex(canonicalJson(parsed));
  return SealedPoolManifestSchema.parse({ ...parsed, poolHash });
}

/**
 * Materialises a pool by playing live-RNG rounds offline through the *same*
 * engine the client replays with. Ticket seeds come from the same fixed-shard
 * scheme the simulator uses, so a pool is reproducible from its base seed
 * independently of how many threads generated it.
 */
export function generatePool(options: GeneratePoolOptions): GeneratedPool {
  const { spec, rtpConfigId, poolId, ticketCount } = options;
  const baseSeed = options.baseSeed ?? `pool:${spec.id}:${rtpConfigId}:${poolId}`;
  const game: CompiledGame = compileGame(spec, rtpConfigId);

  const tickets: TicketRecord[] = [];
  let totalWin = 0n;
  let hits = 0;
  let featureTickets = 0;
  let cappedTickets = 0;
  let maxWin = 0;

  for (const shard of planShards(baseSeed, ticketCount, SHARD_COUNT)) {
    const rng = createRng(shard.seed);
    for (let i = 0; i < shard.rounds; i++) {
      // Each ticket gets its own standalone seed so it replays without the pool.
      const seed = nextTicketSeed(rng);
      const scenario = runRound(game, createRng(seed), {
        roundId: `${poolId}-draft`,
        provenance: { mode: 'live-rng', seed },
      });

      const win = scenario.totals.win;
      let featureEntered = false;
      let capped = false;
      for (const step of scenario.steps) {
        if (step.kind === 'feature-enter') featureEntered = true;
        else if (step.kind === 'cap-applied') capped = true;
      }

      tickets.push({ seed, win, featureEntered, capped });
      totalWin += BigInt(win);
      if (win > 0) hits++;
      if (featureEntered) featureTickets++;
      if (capped) cappedTickets++;
      if (win > maxWin) maxWin = win;
    }
  }

  /* ------------------------------------------------------------ balancing */

  const totalBet = BigInt(tickets.length) * BigInt(game.totalBet);
  const config = getRtpConfig(spec, rtpConfigId);
  let replacements = 0;

  if (options.balance !== false) {
    const outcome = balanceToTarget({
      tickets,
      game,
      totalBet,
      totalWin,
      targetBps: config.targetRtpBps,
      toleranceBps: config.toleranceBps,
      seed: `${baseSeed}:balance`,
      maxReplacements: options.maxReplacements ?? Math.max(5000, Math.floor(ticketCount / 20)),
    });
    totalWin = outcome.totalWin;
    replacements = outcome.replacements;

    // Recount the stats the replacements touched rather than trusting the
    // pre-balance figures — a manifest that reports stale statistics is exactly
    // what the `manifest-stats` pool gate exists to catch.
    hits = 0;
    featureTickets = 0;
    cappedTickets = 0;
    maxWin = 0;
    for (const ticket of tickets) {
      if (ticket.win > 0) hits++;
      if (ticket.featureEntered) featureTickets++;
      if (ticket.capped) cappedTickets++;
      if (ticket.win > maxWin) maxWin = ticket.win;
    }
  }

  const ticketBytes = encodeTickets(tickets);

  const manifest = sealManifest({
    formatVersion: POOL_FORMAT_VERSION,
    poolId,
    gameId: spec.id,
    rtpConfigId,
    specHash: hashSpec(spec),
    roundScenarioContract: ROUND_SCENARIO_CONTRACT_VERSION,
    ticketCount: tickets.length,
    recordBytes: POOL_RECORD_BYTES,
    ticketsFile: `${poolId}.tickets.bin`,
    ticketsSha256: sha256Hex(ticketBytes),
    generation: {
      baseSeed,
      shardCount: SHARD_COUNT,
      engineVersion: ROUND_SCENARIO_CONTRACT_VERSION,
      replacements,
    },
    aggregate: {
      totalBetMinor: totalBet.toString(),
      totalWinMinor: totalWin.toString(),
      rtpBps: totalBet === 0n ? 0 : Number((totalWin * 1000000n) / totalBet) / 100,
      hitRate: tickets.length === 0 ? 0 : hits / tickets.length,
      featureTickets,
      cappedTickets,
      maxWinMinor: maxWin,
      maxWinX: maxWin / game.totalBet,
    },
  });

  return { manifest, tickets, ticketBytes };
}

interface BalanceInput {
  readonly tickets: TicketRecord[];
  readonly game: CompiledGame;
  readonly totalBet: bigint;
  readonly totalWin: bigint;
  readonly targetBps: number;
  readonly toleranceBps: number;
  readonly seed: string;
  readonly maxReplacements: number;
}

/**
 * Replaces tickets until the pool's aggregate return sits on its target.
 *
 * A pool is not a sample, it is a **fixed, finite set of outcomes**, and an
 * operator's obligation is about the pool's actual return — not about the
 * return of the process that drew it. This matters concretely: 10^6 tickets
 * drawn from a game with volatility index ~10 carry roughly 51 bps of sampling
 * spread, so a merely-sampled pool misses a +/-5 bps tolerance about nine times
 * out of ten. Real Class II pools are constructed, and so is this one.
 *
 * Each replacement swaps one ticket for a freshly drawn one and is kept only if
 * it moves the aggregate closer to target, so the procedure is monotone and
 * terminates. Replacement count is recorded in the manifest.
 */
function balanceToTarget(input: BalanceInput): { totalWin: bigint; replacements: number } {
  const { tickets, game, totalBet, targetBps, toleranceBps, maxReplacements } = input;

  const targetWin = (BigInt(targetBps) * totalBet) / 10000n;
  // Aim for half the tolerance so the pool has margin, not a hairline pass.
  const allowance = (BigInt(Math.max(1, Math.floor(toleranceBps / 2))) * totalBet) / 10000n;

  let totalWin = input.totalWin;
  let delta = totalWin - targetWin;
  if (abs(delta) <= allowance) return { totalWin, replacements: 0 };

  const rng = createRng(seedFromString(input.seed));
  // Replacing a ticket that is already on the helpful side of the mean mostly
  // moves the aggregate the wrong way, so those positions are skipped. Without
  // this the walk accepts only the minority of draws that happen to help, and a
  // 250k-ticket pool exhausted its budget while still 487 bps of a ticket short.
  const meanWin = Number(input.totalWin) / Math.max(1, tickets.length);
  let replacements = 0;
  let position = 0;
  let scanned = 0;

  while (abs(delta) > allowance) {
    if (replacements >= maxReplacements) {
      throw new PoolBalanceError(
        `pool balancing exhausted its budget of ${String(maxReplacements)} replacements; ` +
          `aggregate is still ${String(delta)} minor units from target ` +
          `(allowance ${String(allowance)}). The game's win distribution may be too coarse ` +
          'for this pool size.',
      );
    }

    const index = position % tickets.length;
    position++;
    const existing = tickets[index];
    if (!existing) continue;

    // Need more win -> replace a below-average ticket, and vice versa.
    const needMore = delta < 0n;
    if (scanned < tickets.length && (needMore ? existing.win > meanWin : existing.win < meanWin)) {
      scanned++;
      continue;
    }
    scanned = 0;

    const seed = nextTicketSeed(rng);
    const scenario = runRound(game, createRng(seed), {
      roundId: 'balance-candidate',
      provenance: { mode: 'live-rng', seed },
    });
    const win = scenario.totals.win;
    const nextDelta = delta + BigInt(win) - BigInt(existing.win);
    if (abs(nextDelta) >= abs(delta)) continue;

    let featureEntered = false;
    let capped = false;
    for (const step of scenario.steps) {
      if (step.kind === 'feature-enter') featureEntered = true;
      else if (step.kind === 'cap-applied') capped = true;
    }

    tickets[index] = { seed, win, featureEntered, capped };
    totalWin += BigInt(win) - BigInt(existing.win);
    delta = nextDelta;
    replacements++;
  }

  return { totalWin, replacements };
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/** Draws a fresh 256-bit seed from the shard generator. */
function nextTicketSeed(rng: { nextUint32(): number }): string {
  let seed = '';
  for (let i = 0; i < 8; i++) seed += rng.nextUint32().toString(16).padStart(8, '0');
  return /^0{64}$/.test(seed) ? seedFromString('degenerate-ticket-seed') : seed;
}

export interface WrittenPool {
  readonly manifestPath: string;
  readonly ticketsPath: string;
  readonly manifest: PoolManifest;
}

export function writePool(pool: GeneratedPool, outDir: string): WrittenPool {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const manifestPath = join(dir, `${pool.manifest.poolId}.manifest.json`);
  const ticketsPath = join(dir, pool.manifest.ticketsFile);
  mkdirSync(dirname(ticketsPath), { recursive: true });

  writeFileSync(ticketsPath, pool.ticketBytes);
  writeFileSync(manifestPath, `${JSON.stringify(pool.manifest, null, 2)}\n`);

  return { manifestPath, ticketsPath, manifest: pool.manifest };
}
