import type { RoundScenario } from '@slotforge/engine-core';
import type { PresentationEvent } from '../packages/presentation/src/events';
import type { TextureBudget } from '../packages/presentation/src/assets';

export interface PerfReport {
  readonly frames: number;
  readonly medianFrameMs: number;
  readonly p95FrameMs: number;
  readonly medianFps: number;
  readonly jsHeapBytes: number | null;
  readonly durationMs: number;
}

/**
 * The shell's harness surface, redeclared for the Playwright side.
 * Kept in step with `SlotForgeHarness` in `shell/src/main.ts`; every read the
 * e2e suite makes goes through this, so drift surfaces as a type error.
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
      seekTo: (index: number) => void;
      indexForState: (state: string) => number;
      seekToState: (state: string) => number;
      assetReport: (TextureBudget & { readonly packVersion: string }) | null;
      measurePerf: () => Promise<PerfReport>;
    };
  }
}

export {};
