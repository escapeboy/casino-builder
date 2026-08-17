import type { DealtHand, WinTier } from '@slotforge/engine-core';

/**
 * The structured event log, grouped by the game type that emits it.
 *
 * Constitution #5: the render layer emits these, and a contract test asserts the
 * log matches the `RoundScenario` exactly. This is the machine replacement for
 * "does the game look right" — so every event carries the `stepIndex` it belongs
 * to, and every amount is the amount the scenario decided, never one the
 * presentation computed.
 *
 * The grouping is by who actually emits what **today**, not by what might be
 * shared later. `win:presented` sits with the reel slot because a card carries
 * its win inside `card:revealed`; moving it to the core set would claim a
 * generality nothing exercises.
 */

/** Events every game emits: a round opened, a round settled. */
export type CoreEvent =
  | { readonly type: 'round:started'; readonly roundId: string; readonly bet: number }
  | { readonly type: 'round:settled'; readonly roundId: string; readonly win: number };

export type ReelSlotEvent =
  | { readonly type: 'spin:started'; readonly stepIndex: number; readonly kind: 'base' | 'free' }
  | {
      readonly type: 'reel:stopped';
      readonly stepIndex: number;
      readonly reel: number;
      readonly stop: number;
      readonly symbols: readonly string[];
    }
  | {
      readonly type: 'win:presented';
      readonly stepIndex: number;
      readonly lineId: string;
      readonly amount: number;
      readonly tier: WinTier;
    }
  | {
      readonly type: 'feature:entered';
      readonly stepIndex: number;
      readonly featureId: string;
      readonly spinsAwarded: number;
    }
  | {
      readonly type: 'feature:retriggered';
      readonly stepIndex: number;
      readonly featureId: string;
      readonly spinsAwarded: number;
    }
  | {
      readonly type: 'feature:exited';
      readonly stepIndex: number;
      readonly featureId: string;
      readonly featureWin: number;
    }
  | {
      /**
       * One cascade: what was cleared, and what the refilled grid paid.
       *
       * Carries the grid because the player is watching symbols fall — a
       * renderer given only the win would have to work out for itself which
       * cells vanished, and could get it wrong in a way no other check catches.
       */
      readonly type: 'cascade:stepped';
      readonly stepIndex: number;
      readonly cascadeNumber: number;
      readonly cleared: readonly (readonly [number, number])[];
      readonly grid: readonly (readonly string[])[];
      readonly multiplier: number;
      readonly amount: number;
    }
  | {
      /** One respin. Non-awarding — the feature's money arrives in `hold:awarded`. */
      readonly type: 'hold:respun';
      readonly stepIndex: number;
      readonly respinNumber: number;
      readonly respinsRemaining: number;
      readonly grid: readonly (readonly string[])[];
      readonly locked: readonly {
        readonly position: readonly [number, number];
        readonly multiplierX: number;
      }[];
      readonly landed: readonly (readonly [number, number])[];
    }
  | {
      readonly type: 'hold:awarded';
      readonly stepIndex: number;
      readonly lockedCount: number;
      readonly filledGrid: boolean;
      readonly amount: number;
    }
  | {
      readonly type: 'cap:applied';
      readonly stepIndex: number;
      readonly rawWin: number;
      readonly cappedWin: number;
    };

export type InstantWinEvent = {
  /**
   * One instant-win card, revealed. Carries the whole layout because that
   * is what the step decided — a renderer that received only the win would
   * have to invent the panels, which is the failure the contract exists to
   * catch.
   */
  readonly type: 'card:revealed';
  readonly stepIndex: number;
  readonly panels: readonly (readonly string[])[];
  readonly matchSymbolId: string | null;
  readonly matched: readonly (readonly [number, number])[];
  readonly prizeId: string | null;
  readonly win: number;
};

export type DrawGameEvent = {
  /**
   * One draw, revealed. Carries the whole board for the same reason a card
   * carries its panels: a renderer given only the win would have to invent
   * which numbers came up, and inventing them is exactly the failure the
   * contract exists to catch. For keno that means a board a player can
   * count; for a wheel, the one segment that landed.
   */
  readonly type: 'draw:revealed';
  readonly stepIndex: number;
  readonly drawn: readonly string[];
  readonly picked: readonly string[];
  readonly matched: readonly string[];
  readonly outcomeId: string;
  readonly win: number;
  /** Present only where the draw dealt to more than one party. */
  readonly hands?: readonly DealtHand[];
};

/** The whole vocabulary. One bus carries every game type's events. */
export type PresentationEvent = CoreEvent | ReelSlotEvent | InstantWinEvent | DrawGameEvent;

export type PresentationEventType = PresentationEvent['type'];

export type EventListener = (event: PresentationEvent) => void;

/**
 * Minimal typed emitter. Deliberately not an `EventTarget` — the log is the
 * product here, and an append-only array that the harness can read back is
 * exactly what the S5/S6 contract tests need.
 */
export class PresentationBus {
  readonly #listeners = new Set<EventListener>();
  readonly #log: PresentationEvent[] = [];

  get log(): readonly PresentationEvent[] {
    return this.#log;
  }

  on(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(event: PresentationEvent): void {
    this.#log.push(event);
    for (const listener of this.#listeners) listener(event);
  }

  clear(): void {
    this.#log.length = 0;
  }
}
