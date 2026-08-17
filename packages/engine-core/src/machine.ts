/**
 * The round state machine.
 *
 * `idle -> spinning -> evaluating -> presenting -> (cascading | feature) -> settled`,
 * with free spins as nested cycles inside `feature` and cascades as nested
 * cycles through `cascading`. The machine carries no round data — it exists so
 * that an illegal ordering (evaluating before spinning, settling twice, spinning
 * after settle) is a thrown error at the point of the mistake rather than a
 * subtly wrong scenario.
 *
 * `cascading` is a state of its own rather than a reuse of `spinning`, and the
 * distinction is load-bearing: a cascade consumes no randomness. Letting it
 * pass through `spinning` would have made "the round drew from the RNG here"
 * stop being true of that state, which is the one fact this machine exists to
 * keep honest.
 */
export type RoundState =
  'idle' | 'spinning' | 'evaluating' | 'presenting' | 'cascading' | 'feature' | 'settled';

export const ROUND_STATES: readonly RoundState[] = [
  'idle',
  'spinning',
  'evaluating',
  'presenting',
  'cascading',
  'feature',
  'settled',
];

const LEGAL_TRANSITIONS: Readonly<Record<RoundState, readonly RoundState[]>> = {
  idle: ['spinning'],
  spinning: ['evaluating'],
  evaluating: ['presenting'],
  // A presented spin cascades, opens the feature, or ends the round.
  presenting: ['cascading', 'feature', 'settled'],
  // A cascade clears and refills, then goes straight back to evaluation. It
  // never re-enters `spinning`, because it draws nothing.
  cascading: ['evaluating'],
  // Inside a feature: spin again, leave once the spins are exhausted, or hand
  // straight over to the *next* feature. A round may carry more than one — a
  // hold-and-spin that fills the grid and then a free-spins trigger from the
  // same base board — and `feature -> feature` is that handover rather than a
  // loophole.
  feature: ['spinning', 'feature', 'settled'],
  settled: [],
};

export class IllegalTransitionError extends Error {
  readonly from: RoundState;
  readonly to: RoundState;

  constructor(from: RoundState, to: RoundState) {
    const legal = LEGAL_TRANSITIONS[from];
    super(
      `illegal round transition ${from} -> ${to}` +
        (legal.length > 0
          ? ` (from "${from}" only ${legal.join(', ')} are legal)`
          : ` ("${from}" is terminal)`),
    );
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

export class RoundMachine {
  #state: RoundState = 'idle';
  readonly #history: RoundState[] = ['idle'];

  get state(): RoundState {
    return this.#state;
  }

  /** Every state entered, in order. Useful in tests and in failure reports. */
  get history(): readonly RoundState[] {
    return this.#history;
  }

  can(to: RoundState): boolean {
    return LEGAL_TRANSITIONS[this.#state].includes(to);
  }

  to(next: RoundState): void {
    if (!this.can(next)) throw new IllegalTransitionError(this.#state, next);
    this.#state = next;
    this.#history.push(next);
  }

  assertSettled(): void {
    if (this.#state !== 'settled') {
      throw new Error(`round did not settle — stuck in "${this.#state}"`);
    }
  }
}

/** All ordered state pairs that the machine must reject. Drives the gate's negative test. */
export function illegalTransitionPairs(): [RoundState, RoundState][] {
  const pairs: [RoundState, RoundState][] = [];
  for (const from of ROUND_STATES) {
    for (const to of ROUND_STATES) {
      if (!LEGAL_TRANSITIONS[from].includes(to)) pairs.push([from, to]);
    }
  }
  return pairs;
}
