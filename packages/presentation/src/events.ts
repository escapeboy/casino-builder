import type { WinTier } from '@slotforge/engine-core';

/**
 * The structured event log.
 *
 * Constitution #5: the render layer emits these, and a contract test asserts the
 * log matches the `RoundScenario` exactly. This is the machine replacement for
 * "does the game look right" — so every event carries the `stepIndex` it belongs
 * to, and every amount is the amount the scenario decided, never one the
 * presentation computed.
 */
export type PresentationEvent =
  | { readonly type: 'round:started'; readonly roundId: string; readonly bet: number }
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
      readonly type: 'cap:applied';
      readonly stepIndex: number;
      readonly rawWin: number;
      readonly cappedWin: number;
    }
  | { readonly type: 'round:settled'; readonly roundId: string; readonly win: number };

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
