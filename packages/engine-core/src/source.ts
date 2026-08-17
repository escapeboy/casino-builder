import type { CompiledRound } from './engine';
import { createRng, type Rng } from './rng';
import { roundIdForSeed } from './round';
import type { RoundScenario } from './scenario';

/**
 * Where rounds come from.
 *
 * A market build picks exactly one implementation — live RNG or a
 * pre-generated pool — and tree-shakes the other (S8). Everything downstream
 * consumes `RoundScenario`, so nothing but this interface knows the difference.
 */
export interface OutcomeSource {
  readonly mode: 'live-rng' | 'pool';
  /** Produces the next round. Deterministic given the source's own construction. */
  nextRound(): RoundScenario;
}

export interface LiveRngSourceOptions {
  readonly game: CompiledRound;
  /** Master seed. Per-round seeds are derived from it, so one seed replays a whole session. */
  readonly seed: string;
}

/**
 * Live RNG. The master seed drives a generator whose output *is* the next
 * round's seed, so:
 *   - a session replays exactly from its master seed, and
 *   - each round still carries a standalone seed in its provenance, replayable
 *     on its own without the session it came from.
 */
export class LiveRngSource implements OutcomeSource {
  readonly mode = 'live-rng' as const;
  readonly #game: CompiledRound;
  readonly #master: Rng;
  #roundsProduced = 0;

  constructor(options: LiveRngSourceOptions) {
    this.#game = options.game;
    this.#master = createRng(options.seed);
  }

  get roundsProduced(): number {
    return this.#roundsProduced;
  }

  /** Master generator position — enough to resume a session mid-stream. */
  state(): string {
    return this.#master.state();
  }

  nextSeed(): string {
    let seed = '';
    for (let i = 0; i < 8; i++) {
      seed += this.#master.nextUint32().toString(16).padStart(8, '0');
    }
    // A derived seed of all zeroes is astronomically unlikely and still invalid.
    return /^0{64}$/.test(seed) ? `${'0'.repeat(63)}1` : seed;
  }

  nextRound(): RoundScenario {
    this.#roundsProduced++;
    const seed = this.nextSeed();
    // The id is derived from the seed, not from a counter: a round has to
    // replay identically from its own provenance with no session around it,
    // and a counter would make the id depend on how many rounds came before.
    return this.#game.playRound(createRng(seed), {
      roundId: roundIdForSeed(seed),
      provenance: { mode: 'live-rng', seed },
    });
  }
}
