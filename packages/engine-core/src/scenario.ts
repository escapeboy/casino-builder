import type { WinRecord } from './evaluate';

/**
 * The versioned contract between math and presentation (constitution #4).
 *
 * A `RoundScenario` is the *whole* truth about one round: every spin, every
 * win, every feature transition, and the totals. Clients replay it. They never
 * compute an outcome, which is why the presentation contract test in S5 can
 * assert a 1:1 correspondence between what was rendered and what was decided.
 */
export const ROUND_SCENARIO_CONTRACT_VERSION = 'round-scenario/1.0.0' as const;

export type Provenance =
  | { readonly mode: 'live-rng'; readonly seed: string }
  | {
      readonly mode: 'pool';
      readonly poolId: string;
      readonly ticketIndex: number;
      readonly poolHash: string;
    };

interface SpinStepFields {
  /** Position of this step in `RoundScenario.steps`. Carried in-band so the
   *  presentation event log can be correlated without positional guessing. */
  readonly index: number;
  readonly stops: readonly number[];
  /** `grid[col][row]` symbol ids. */
  readonly grid: readonly (readonly string[])[];
  readonly wins: readonly WinRecord[];
  /** Minor units won on this spin, multiplier already applied. */
  readonly win: number;
}

export interface BaseSpinStep extends SpinStepFields {
  readonly kind: 'base-spin';
}

export interface FreeSpinStep extends SpinStepFields {
  readonly kind: 'free-spin';
  /** 1-based position within the feature. */
  readonly spinNumber: number;
  readonly spinsRemaining: number;
  readonly multiplier: number;
}

export interface FeatureEnterStep {
  readonly kind: 'feature-enter';
  readonly index: number;
  readonly featureId: 'free-spins';
  readonly triggerCount: number;
  readonly spinsAwarded: number;
}

export interface FeatureRetriggerStep {
  readonly kind: 'feature-retrigger';
  readonly index: number;
  readonly featureId: 'free-spins';
  readonly triggerCount: number;
  readonly spinsAwarded: number;
  /** Spins awarded across the whole feature so far, after this retrigger. */
  readonly totalSpins: number;
}

export interface FeatureExitStep {
  readonly kind: 'feature-exit';
  readonly index: number;
  readonly featureId: 'free-spins';
  readonly spinsPlayed: number;
  readonly featureWin: number;
}

/**
 * Emitted only when the round's raw win exceeded the configured cap. Recording
 * it as a step rather than mutating totals silently keeps the clipping visible
 * to the player, to the compliance trail, and to the presentation layer.
 */
export interface CapAppliedStep {
  readonly kind: 'cap-applied';
  readonly index: number;
  readonly rawWin: number;
  readonly cappedWin: number;
  readonly capX: number;
}

export type RoundStep =
  | BaseSpinStep
  | FreeSpinStep
  | FeatureEnterStep
  | FeatureRetriggerStep
  | FeatureExitStep
  | CapAppliedStep;

export type SpinStep = BaseSpinStep | FreeSpinStep;

export function isSpinStep(step: RoundStep): step is SpinStep {
  return step.kind === 'base-spin' || step.kind === 'free-spin';
}

/* ------------------------------------------------------------- presentation */

export type WinTier = 'small' | 'medium' | 'big' | 'max';

export interface WinPresentation {
  readonly winId: string;
  readonly amount: number;
  readonly tier: WinTier;
  readonly durationMs: number;
}

export interface PresentationStepScript {
  readonly stepIndex: number;
  readonly durationMs: number;
  /** Per-reel stop delay, in reel order. Present only for spin steps. */
  readonly reelStopDelaysMs?: readonly number[];
  /** Reel indices that get an anticipation build-up. */
  readonly anticipationReels?: readonly number[];
  readonly wins?: readonly WinPresentation[];
}

/**
 * Timing and emphasis choices for one round. Produced by a `PresentationDirector`
 * (S5) from the scenario alone, deterministically seeded from `roundId` — so the
 * same scenario always plays the same way.
 */
export interface PresentationScript {
  readonly directorId: string;
  readonly version: string;
  readonly steps: readonly PresentationStepScript[];
}

/* ------------------------------------------------------------------- round */

export interface RoundScenario {
  readonly contractVersion: string;
  readonly gameId: string;
  readonly roundId: string;
  readonly provenance: Provenance;
  readonly steps: readonly RoundStep[];
  /** Minor units. `win` is post-cap; a `cap-applied` step records the clipping. */
  readonly totals: { readonly bet: number; readonly win: number };
  readonly presentation?: PresentationScript;
}

/** Sum of every spin step's win — the pre-cap total. */
export function rawWinOf(scenario: RoundScenario): number {
  let total = 0;
  for (const step of scenario.steps) {
    if (isSpinStep(step)) total += step.win;
  }
  return total;
}

/** Replays the steps to the totals the scenario claims. Used by S2's property tests and S4's pool gate. */
export function replayTotalWin(scenario: RoundScenario, maxWin: number): number {
  return Math.min(rawWinOf(scenario), maxWin);
}
