import {
  createRng,
  isSpinStep,
  seedFromString,
  type PresentationScript,
  type PresentationStepScript,
  type RoundScenario,
  type WinPresentation,
  type WinTier,
} from '@slotforge/engine-core';
import { betUnits, getRtpConfig, type ReelSlotSpec } from '@slotforge/spec';

/**
 * Everything a director is allowed to know. Deliberately small: a director makes
 * *timing and emphasis* choices, and giving it the whole compiled game would
 * invite it to start reasoning about outcomes it must never compute.
 */
export interface DirectorContext {
  readonly totalBet: number;
  readonly maxWinCapX: number;
  readonly triggerSymbolId?: string;
  readonly triggerMinCount?: number;
}

export function directorContextFromSpec(spec: ReelSlotSpec, rtpConfigId: string): DirectorContext {
  const config = getRtpConfig(spec, rtpConfigId);
  const feature = spec.features.freeSpins;
  const minCount = feature
    ? Math.min(...Object.keys(feature.awards).map(Number).filter(Number.isFinite))
    : undefined;

  return {
    totalBet: spec.bet.betPerUnit * betUnits(spec),
    maxWinCapX: config.maxWinCapX,
    ...(feature ? { triggerSymbolId: feature.triggerSymbolId, triggerMinCount: minCount } : {}),
  };
}

/**
 * Turns a decided round into a playable timeline.
 *
 * A director may choose *when* and *how emphatically* something is shown. It may
 * never choose *what* — every amount, symbol and transition comes from the
 * scenario. That separation is what makes the S5 contract test possible.
 */
export interface PresentationDirector {
  readonly id: string;
  readonly version: string;
  direct(scenario: RoundScenario, context: DirectorContext): PresentationScript;
}

const REEL_BASE_DELAY_MS = 420;
const REEL_STAGGER_MS = 160;
const REEL_JITTER_MS = 90;
const ANTICIPATION_EXTRA_MS = 900;

const TIER_DURATION_MS: Record<WinTier, number> = {
  small: 600,
  medium: 1100,
  big: 2000,
  max: 3500,
};

export const DEFAULT_DIRECTOR_ID = 'default';

/**
 * The stock director.
 *
 * Every choice it makes is drawn from a generator seeded by `roundId`, so the
 * same scenario always plays back identically — which the S5 gate asserts by
 * running the shell twice and diffing. Nothing here reads a clock or
 * `Math.random`.
 */
export class DefaultDirector implements PresentationDirector {
  readonly id = DEFAULT_DIRECTOR_ID;
  readonly version = '1.0.0';

  direct(scenario: RoundScenario, context: DirectorContext): PresentationScript {
    const rng = createRng(seedFromString(`${this.id}:${this.version}:${scenario.roundId}`));
    const steps: PresentationStepScript[] = [];

    for (const step of scenario.steps) {
      if (isSpinStep(step)) {
        const anticipationReels = this.#anticipationReels(step.grid, context);
        const delays: number[] = [];
        let elapsed = 0;
        for (let reel = 0; reel < step.stops.length; reel++) {
          elapsed +=
            (reel === 0 ? REEL_BASE_DELAY_MS : REEL_STAGGER_MS) +
            rng.nextBelow(REEL_JITTER_MS) +
            (anticipationReels.includes(reel) ? ANTICIPATION_EXTRA_MS : 0);
          delays.push(elapsed);
        }

        const wins: WinPresentation[] = step.wins.map((win) => {
          const tier = this.#tierFor(win.amount, context);
          return { winId: win.id, amount: win.amount, tier, durationMs: TIER_DURATION_MS[tier] };
        });

        steps.push({
          stepIndex: step.index,
          durationMs: elapsed + wins.reduce((sum, w) => sum + w.durationMs, 0) + 250,
          reelStopDelaysMs: delays,
          ...(anticipationReels.length > 0 ? { anticipationReels } : {}),
          ...(wins.length > 0 ? { wins } : {}),
        });
        continue;
      }

      steps.push({
        stepIndex: step.index,
        durationMs: durationForTransition(step.kind),
      });
    }

    return { directorId: this.id, version: this.version, steps };
  }

  /**
   * Reels that get a build-up: the trigger symbol has already landed on enough
   * earlier reels that one more would fire the feature. Derived from the grid
   * the scenario already contains — the director is reading a decided outcome,
   * not predicting one.
   */
  #anticipationReels(grid: readonly (readonly string[])[], context: DirectorContext): number[] {
    const { triggerSymbolId, triggerMinCount } = context;
    if (!triggerSymbolId || !triggerMinCount) return [];

    const reels: number[] = [];
    let landed = 0;
    for (let reel = 0; reel < grid.length; reel++) {
      if (landed >= triggerMinCount - 1 && grid.length - reel <= triggerMinCount) {
        reels.push(reel);
      }
      landed += (grid[reel] ?? []).filter((id) => id === triggerSymbolId).length;
    }
    return reels;
  }

  #tierFor(amount: number, context: DirectorContext): WinTier {
    const multiple = context.totalBet === 0 ? 0 : amount / context.totalBet;
    if (multiple >= context.maxWinCapX * 0.5) return 'max';
    if (multiple >= 20) return 'big';
    if (multiple >= 5) return 'medium';
    return 'small';
  }
}

function durationForTransition(kind: string): number {
  switch (kind) {
    case 'feature-enter':
      return 2200;
    case 'feature-retrigger':
      return 1400;
    case 'feature-exit':
      return 1800;
    case 'cap-applied':
      return 2600;
    default:
      return 300;
  }
}

/** Attaches a script to a scenario without mutating it. */
export function withPresentation(
  scenario: RoundScenario,
  director: PresentationDirector,
  context: DirectorContext,
): RoundScenario {
  return { ...scenario, presentation: director.direct(scenario, context) };
}
