import type { WinRecord } from './evaluate';

/**
 * The versioned contract between math and presentation (constitution #4).
 *
 * A `RoundScenario` is the *whole* truth about one round: every spin, every
 * win, every feature transition, and the totals. Clients replay it. They never
 * compute an outcome, which is why the presentation contract test in S5 can
 * assert a 1:1 correspondence between what was rendered and what was decided.
 */
export const ROUND_SCENARIO_CONTRACT_VERSION = 'round-scenario/2.0.0' as const;

/**
 * Which engine produced this round, and therefore which step kinds may appear.
 *
 * The envelope below — version, ids, provenance, totals — is the same for every
 * kind of game. Only `steps` differs, so the game type is the discriminator for
 * that union rather than a new contract per game.
 */
export type GameTypeId = 'reel-slot' | 'instant-win' | 'draw-game';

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

/* ------------------------------------------------------------ instant win */

/**
 * The whole of an instant-win round: one card, already decided.
 *
 * The prize is drawn first and the panels are then filled to display it — the
 * reverse of a slot, where the grid is drawn and the win falls out of it. That
 * inversion is the reason this game type is worth having: it proves the
 * contract carries an outcome the presentation merely *shows*, rather than one
 * the presentation could have recomputed from the symbols.
 */
export interface CardRevealStep {
  readonly kind: 'card-reveal';
  readonly index: number;
  /** `panels[col][row]` symbol ids. */
  readonly panels: readonly (readonly string[])[];
  /** The symbol whose match paid, or `null` on a losing card. */
  readonly matchSymbolId: string | null;
  /** Positions of the matching panels, `[col, row]`. Empty on a losing card. */
  readonly matched: readonly (readonly [number, number])[];
  readonly prizeId: string | null;
  readonly win: number;
}

/**
 * One cascade: what was cleared, what fell in, and what the refilled grid paid.
 *
 * A separate kind from `base-spin` rather than a flag on it, because the two
 * carry different facts. A spin has stops; a cascade has none — it consumes no
 * randomness at all, which is the property that keeps a cascading round a
 * function of its seed. What it has instead is `cleared`: the cells the
 * previous step's wins removed, without which a renderer would have to work out
 * for itself which symbols vanished, and could get it wrong in a way no other
 * check would catch.
 */
export interface CascadeStep {
  readonly kind: 'cascade';
  readonly index: number;
  /** 1-based position in the cascade chain. */
  readonly cascadeNumber: number;
  /** Cells cleared by the previous step's wins, as `[col, row]`. */
  readonly cleared: readonly (readonly [number, number])[];
  /** `grid[col][row]` after the drop and refill. */
  readonly grid: readonly (readonly string[])[];
  readonly wins: readonly WinRecord[];
  /** Multiplier this cascade paid at, from the ladder. */
  readonly multiplier: number;
  /** Minor units won on this cascade, multiplier already applied. */
  readonly win: number;
}

/**
 * One respin of a hold-and-spin feature: what is stuck, and what just landed.
 *
 * Non-awarding on purpose. The feature pays **once**, at the end, and splitting
 * the money out into `hold-award` rather than dribbling it across the respins
 * is what keeps `rawWinOf` from double-counting a value that is restated on
 * every subsequent board.
 */
export interface HoldRespinStep {
  readonly kind: 'hold-respin';
  readonly index: number;
  /** 1-based position in the respin sequence. */
  readonly respinNumber: number;
  readonly respinsRemaining: number;
  /** `grid[col][row]` after the respin. */
  readonly grid: readonly (readonly string[])[];
  /** Every locked cell and what it holds, including the ones that just landed. */
  readonly locked: readonly {
    readonly position: readonly [number, number];
    readonly multiplierX: number;
  }[];
  /** Positions that landed on *this* respin; empty when nothing new stuck. */
  readonly landed: readonly (readonly [number, number])[];
}

/** The single award a hold-and-spin feature pays, once the respins are done. */
export interface HoldAwardStep {
  readonly kind: 'hold-award';
  readonly index: number;
  readonly lockedCount: number;
  /** True when every cell filled, which ends the feature early. */
  readonly filledGrid: boolean;
  readonly win: number;
}

/* -------------------------------------------------------------- draw game */

/**
 * The whole of a draw round: what was drawn, what it was measured against, and
 * what that outcome pays.
 *
 * Deliberately shaped to cover more than one draw kind. Keno fills all three
 * lists — twenty drawn, ten picked, the intersection matched. A wheel fills
 * only `drawn`, with the single segment that landed. A reader that wants to
 * know what happened reads `outcomeId`; the lists are what the presentation
 * needs to *show* it happening, which is exactly the split the contract exists
 * to enforce.
 *
 * `picked` is drawn from the round's own seed rather than supplied by the
 * player, and that is sound rather than a shortcut: a hypergeometric return
 * depends only on *how many* numbers are held, never on which, so the certified
 * figure is identical either way. It is what keeps `playRound(game, seed)`
 * whole, and with it pools, replay and the seek-based baselines.
 */
export interface DrawRevealStep {
  readonly kind: 'draw-reveal';
  readonly index: number;
  /** What the draw produced, in reveal order. */
  readonly drawn: readonly string[];
  /** What the round was measured against. Empty where the draw needs no selection. */
  readonly picked: readonly string[];
  /** The intersection, in `drawn` order. */
  readonly matched: readonly string[];
  /** Which enumerated outcome this round landed on. */
  readonly outcomeId: string;
  readonly win: number;
  /**
   * How `drawn` divides between the parties dealt to, where there is more than
   * one. Absent for every draw that deals to nobody — a wheel, a keno board.
   *
   * Baccarat is why this exists. `drawn` is six values in deal order, and the
   * fifth is the player's third card or the banker's, depending on a rule the
   * *engine* applied. A renderer that split the row itself would be re-running
   * the drawing rules to decide what it is looking at, and could disagree with
   * the hand that was actually paid — so the engine says, and the contract
   * checks that what the renderer was told is what the round dealt.
   */
  readonly hands?: readonly DealtHand[];
}

/** One party's cards and the total they count to. */
export interface DealtHand {
  readonly label: string;
  readonly cards: readonly string[];
  readonly total: number;
}

export type RoundStep =
  | BaseSpinStep
  | FreeSpinStep
  | FeatureEnterStep
  | FeatureRetriggerStep
  | FeatureExitStep
  | CapAppliedStep
  | CardRevealStep
  | DrawRevealStep
  | CascadeStep
  | HoldRespinStep
  | HoldAwardStep;

export type SpinStep = BaseSpinStep | FreeSpinStep;

export function isSpinStep(step: RoundStep): step is SpinStep {
  return step.kind === 'base-spin' || step.kind === 'free-spin';
}

/**
 * Steps that award money.
 *
 * `rawWinOf` sums these, and it must not know what a reel is — a game type
 * whose rounds are not spins still has to total up. Every step kind carrying a
 * `win` belongs here, and a parity test in `scenario.test.ts` fails if one is
 * added to the union without being listed, because the omission would silently
 * under-count a round rather than break anything loudly.
 */
export type AwardingStep = SpinStep | CardRevealStep | DrawRevealStep | CascadeStep | HoldAwardStep;

export function isAwardingStep(step: RoundStep): step is AwardingStep {
  return (
    isSpinStep(step) ||
    step.kind === 'card-reveal' ||
    step.kind === 'draw-reveal' ||
    step.kind === 'cascade' ||
    step.kind === 'hold-award'
  );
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
  /** Discriminates `steps`. See {@link GameTypeId}. */
  readonly gameType: GameTypeId;
  readonly gameId: string;
  readonly roundId: string;
  readonly provenance: Provenance;
  readonly steps: readonly RoundStep[];
  /** Minor units. `win` is post-cap; a `cap-applied` step records the clipping. */
  readonly totals: { readonly bet: number; readonly win: number };
  readonly presentation?: PresentationScript;
}

/** Sum of every awarding step's win — the pre-cap total. */
export function rawWinOf(scenario: RoundScenario): number {
  let total = 0;
  for (const step of scenario.steps) {
    if (isAwardingStep(step)) total += step.win;
  }
  return total;
}

/** Replays the steps to the totals the scenario claims. Used by S2's property tests and S4's pool gate. */
export function replayTotalWin(scenario: RoundScenario, maxWin: number): number {
  return Math.min(rawWinOf(scenario), maxWin);
}
