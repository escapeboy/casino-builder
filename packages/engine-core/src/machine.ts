/**
 * The round state machine.
 *
 * `idle -> spinning -> evaluating -> presenting -> (feature) -> settled`, with
 * free spins as nested cycles inside `feature`. The machine carries no round
 * data — it exists so that an illegal ordering (evaluating before spinning,
 * settling twice, spinning after settle) is a thrown error at the point of the
 * mistake rather than a subtly wrong scenario.
 */
export type RoundState = 'idle' | 'spinning' | 'evaluating' | 'presenting' | 'feature' | 'settled';

export const ROUND_STATES: readonly RoundState[] = [
  'idle',
  'spinning',
  'evaluating',
  'presenting',
  'feature',
  'settled',
];

const LEGAL_TRANSITIONS: Readonly<Record<RoundState, readonly RoundState[]>> = {
  idle: ['spinning'],
  spinning: ['evaluating'],
  evaluating: ['presenting'],
  // A presented spin either opens the feature or ends the round.
  presenting: ['feature', 'settled'],
  // Inside the feature: spin again, or leave once the spins are exhausted.
  feature: ['spinning', 'settled'],
  settled: [],
};

export class IllegalTransitionError extends Error {
  readonly from: RoundState;
  readonly to: RoundState;

  constructor(from: RoundState, to: RoundState) {
    const legal = LEGAL_TRANSITIONS[from];
    super(
      `illegal round transition ${from} -> ${to}` +
        (legal.length > 0 ? ` (from "${from}" only ${legal.join(', ')} are legal)` : ` ("${from}" is terminal)`),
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
