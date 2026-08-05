import type { CompiledGame } from './compile';
import { runRound } from './round';
import { createRng } from './rng';
import type { RoundScenario } from './scenario';
import type { OutcomeSource } from './source';

/**
 * One pre-drawn outcome.
 *
 * A ticket stores the seed rather than the materialised scenario. The scenario
 * is a pure function of the seed (constitution #1), so storing it as well would
 * be redundant *and* weaker: replaying the seed and comparing against the
 * recorded `win` detects tampering that a stored-blob pool could only catch
 * with an outer hash. See ADR-0007.
 */
export interface PoolTicket {
  readonly seed: string;
  /** Round win in minor units, as recorded at generation time. */
  readonly win: number;
}

export interface PoolDescriptor {
  readonly poolId: string;
  readonly poolHash: string;
  readonly gameId: string;
  readonly rtpConfigId: string;
  readonly tickets: readonly PoolTicket[];
}

export class PoolIntegrityError extends Error {
  readonly ticketIndex: number;
  readonly expected: number;
  readonly actual: number;

  constructor(poolId: string, ticketIndex: number, expected: number, actual: number) {
    super(
      `pool "${poolId}" ticket ${String(ticketIndex)} replayed to ${String(actual)} but the pool records ${String(expected)} — ` +
        'the pool, the spec, or the engine has changed since generation',
    );
    this.name = 'PoolIntegrityError';
    this.ticketIndex = ticketIndex;
    this.expected = expected;
    this.actual = actual;
  }
}

export class PoolExhaustedError extends Error {
  constructor(poolId: string, size: number) {
    super(`pool "${poolId}" has no tickets left (all ${String(size)} drawn)`);
    this.name = 'PoolExhaustedError';
  }
}

export interface PoolSourceOptions {
  readonly game: CompiledGame;
  readonly pool: PoolDescriptor;
  /**
   * Draw order. Omit for sequential (audit/replay). Supply a seed for a
   * deterministic shuffle — the Class II model, where tickets come out in an
   * unpredictable but fixed and reproducible order.
   */
  readonly drawSeed?: string;
  /** Wrap around when the pool is exhausted instead of throwing. Default false. */
  readonly recycle?: boolean;
}

/**
 * Draws pre-generated outcomes. Every scenario it returns carries `pool`
 * provenance, so a client can never confuse a pooled round with a live-RNG one.
 */
export class PoolSource implements OutcomeSource {
  readonly mode = 'pool' as const;
  readonly #game: CompiledGame;
  readonly #pool: PoolDescriptor;
  readonly #order: Int32Array;
  readonly #recycle: boolean;
  #cursor = 0;

  constructor(options: PoolSourceOptions) {
    this.#game = options.game;
    this.#pool = options.pool;
    this.#recycle = options.recycle ?? false;
    this.#order = options.drawSeed
      ? shuffledOrder(options.pool.tickets.length, options.drawSeed)
      : sequentialOrder(options.pool.tickets.length);
  }

  get size(): number {
    return this.#pool.tickets.length;
  }

  get drawn(): number {
    return this.#cursor;
  }

  get remaining(): number {
    return this.#pool.tickets.length - this.#cursor;
  }

  /** Materialises ticket `index` without disturbing the draw cursor. */
  drawAt(index: number): RoundScenario {
    const ticket = this.#pool.tickets[index];
    if (!ticket) {
      throw new RangeError(
        `ticket index ${String(index)} is outside pool "${this.#pool.poolId}" (${String(this.size)} tickets)`,
      );
    }

    const scenario = runRound(this.#game, createRng(ticket.seed), {
      roundId: `${this.#pool.poolId}-${String(index)}`,
      provenance: {
        mode: 'pool',
        poolId: this.#pool.poolId,
        ticketIndex: index,
        poolHash: this.#pool.poolHash,
      },
    });

    // The pool's recorded win is the claim; the replay is the evidence.
    if (scenario.totals.win !== ticket.win) {
      throw new PoolIntegrityError(this.#pool.poolId, index, ticket.win, scenario.totals.win);
    }
    return scenario;
  }

  nextRound(): RoundScenario {
    if (this.#cursor >= this.#order.length) {
      if (!this.#recycle) throw new PoolExhaustedError(this.#pool.poolId, this.size);
      this.#cursor = 0;
    }
    const index = this.#order[this.#cursor] ?? 0;
    this.#cursor++;
    return this.drawAt(index);
  }
}

function sequentialOrder(size: number): Int32Array {
  const order = new Int32Array(size);
  for (let i = 0; i < size; i++) order[i] = i;
  return order;
}

/** Fisher-Yates driven by the deterministic engine RNG. */
function shuffledOrder(size: number, seed: string): Int32Array {
  const order = sequentialOrder(size);
  const rng = createRng(seed);
  for (let i = size - 1; i > 0; i--) {
    const j = rng.nextBelow(i + 1);
    const a = order[i] ?? 0;
    order[i] = order[j] ?? 0;
    order[j] = a;
  }
  return order;
}
