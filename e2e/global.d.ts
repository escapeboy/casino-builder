import type { RoundScenario } from '@slotforge/engine-core';
import type { PresentationEvent } from '../packages/presentation/src/events';

/**
 * The shell's harness surface, redeclared for the Playwright side.
 * Kept in step with `SlotForgeHarness` in `shell/src/main.ts`; the e2e suite
 * fails loudly if the shape drifts, because every read goes through it.
 */
declare global {
  interface Window {
    __slotforge: {
      readonly version: string;
      ready: boolean;
      done: boolean;
      error: string | null;
      scenario: RoundScenario | null;
      eventLog: PresentationEvent[];
      state: 'loading' | 'idle' | 'playing' | 'settled' | 'error';
      replay: () => Promise<void>;
    };
  }
}

export {};
