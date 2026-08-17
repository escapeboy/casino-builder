/**
 * The structured failure every stage speaks (constitution #6).
 *
 * Deliberately the same shape the spec validator, the pool gates and the asset
 * pipeline already produce, so nothing has to be translated on its way into the
 * repair loop.
 */
export interface StageFailure {
  readonly stage: string;
  readonly check: string;
  /** Where in the spec or the artefact — a path a repair can act on. */
  readonly location: string;
  readonly expected: string;
  readonly actual: string;
  readonly suggestedFix: string;
}

export interface HealingAttempt {
  readonly attempt: number;
  readonly failures: readonly StageFailure[];
  readonly repaired: boolean;
  readonly note: string;
}

export interface HealingResult<T> {
  readonly ok: boolean;
  readonly value: T | null;
  readonly attempts: readonly HealingAttempt[];
  readonly failures: readonly StageFailure[];
}

export const MAX_HEALING_ATTEMPTS = 5;

export class StageError extends Error {
  readonly failures: readonly StageFailure[];
  constructor(failures: readonly StageFailure[]) {
    super(
      failures.length === 0
        ? 'stage failed with no reported failures'
        : failures
            .map(
              (f) =>
                `${f.stage}/${f.check} at ${f.location}\n    expected: ${f.expected}\n    actual:   ${f.actual}\n    fix:      ${f.suggestedFix}`,
            )
            .join('\n'),
    );
    this.name = 'StageError';
    this.failures = failures;
  }
}

export interface HealingOptions<T> {
  readonly maxAttempts?: number;
  /** Runs the stage. Throws `StageError` with localized failures on rejection. */
  run: (attempt: number) => Promise<T>;
  /**
   * Attempts a repair from the failures. Returns a note describing what it did,
   * or null when it does not know how to fix this — which ends the loop
   * immediately rather than burning the remaining attempts on a repeat.
   */
  repair: (
    failures: readonly StageFailure[],
    attempt: number,
  ) => Promise<string | null> | (string | null);
  readonly onAttempt?: (attempt: HealingAttempt) => void;
}

/**
 * Runs a stage, repairing and retrying on failure.
 *
 * Two rules make this a loop rather than a gamble:
 *
 * 1. **Bounded** — at most `maxAttempts` (5 by default), then a hard failure
 *    carrying the full chain. It never loops silently.
 * 2. **Gives up on repeats** — if the repair step says it does not know how to
 *    fix a failure, the loop stops there. Retrying an unrepaired stage just
 *    reproduces the same failure more slowly, and burning five attempts to do it
 *    hides which failure was actually fatal.
 */
export async function healingLoop<T>(options: HealingOptions<T>): Promise<HealingResult<T>> {
  const maxAttempts = options.maxAttempts ?? MAX_HEALING_ATTEMPTS;
  const attempts: HealingAttempt[] = [];
  let lastFailures: readonly StageFailure[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const value = await options.run(attempt);
      return { ok: true, value, attempts, failures: [] };
    } catch (error) {
      if (!(error instanceof StageError)) throw error;
      lastFailures = error.failures;

      if (attempt === maxAttempts) {
        const record: HealingAttempt = {
          attempt,
          failures: error.failures,
          repaired: false,
          note: 'attempt budget exhausted',
        };
        attempts.push(record);
        options.onAttempt?.(record);
        break;
      }

      const note = await options.repair(error.failures, attempt);
      const record: HealingAttempt = {
        attempt,
        failures: error.failures,
        repaired: note !== null,
        note: note ?? 'no repair available for these failures',
      };
      attempts.push(record);
      options.onAttempt?.(record);
      if (note === null) break;
    }
  }

  return { ok: false, value: null, attempts, failures: lastFailures };
}

/** Parses `SLOTFORGE_FAILURE {json}` lines emitted by the CLIs (ADR-0002). */
export function parseFailureLines(output: string, stage: string): StageFailure[] {
  const failures: StageFailure[] = [];
  for (const line of output.split('\n')) {
    const marker = line.indexOf('SLOTFORGE_FAILURE ');
    if (marker < 0) continue;
    try {
      const parsed = JSON.parse(
        line.slice(marker + 'SLOTFORGE_FAILURE '.length),
      ) as Partial<StageFailure>;
      failures.push({
        stage: parsed.stage ?? stage,
        check: parsed.check ?? 'unknown',
        location: parsed.location ?? '<unknown>',
        expected: parsed.expected ?? '',
        actual: parsed.actual ?? '',
        suggestedFix: parsed.suggestedFix ?? '',
      });
    } catch {
      // A malformed marker line is itself worth reporting rather than dropping.
      failures.push({
        stage,
        check: 'malformed-failure-line',
        location: '<stdout>',
        expected: 'SLOTFORGE_FAILURE followed by json',
        actual: line.trim().slice(0, 200),
        suggestedFix: 'fix the emitting tool',
      });
    }
  }
  return failures;
}
