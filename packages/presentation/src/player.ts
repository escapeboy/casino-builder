import {
  isSpinStep,
  type PresentationStepScript,
  type RoundScenario,
} from '@slotforge/engine-core';
import { PresentationBus, type PresentationEvent } from './events';

export class PresentationContractError extends Error {
  constructor(message: string) {
    super(
      `${message}\n` +
        'The presentation layer replays a decided round; it must never compute or invent an outcome.',
    );
    this.name = 'PresentationContractError';
  }
}

export interface Scheduler {
  sleep(ms: number): Promise<void>;
}

/** Real time, scaled. `timeScale: 0` collapses the round for contract tests. */
export class TimeScaledScheduler implements Scheduler {
  readonly #scale: number;

  constructor(timeScale = 1) {
    this.#scale = Math.max(0, timeScale);
  }

  sleep(ms: number): Promise<void> {
    const delay = ms * this.#scale;
    if (delay <= 0) return Promise.resolve();
    return new Promise((done) => setTimeout(done, delay));
  }
}

export interface ScenarioPlayerOptions {
  readonly scenario: RoundScenario;
  readonly bus?: PresentationBus;
  readonly scheduler?: Scheduler;
}

/**
 * Walks a `RoundScenario` and emits the structured event log.
 *
 * Every value it emits is read out of the scenario. There is no branch here
 * that decides an outcome — and where a value *could* be derived (a win amount,
 * a symbol), the player asserts instead of computing, so a drift between the
 * script and the scenario is a thrown error rather than a plausible-looking
 * screen (constitution #5).
 */
export class ScenarioPlayer {
  readonly #scenario: RoundScenario;
  readonly #bus: PresentationBus;
  readonly #scheduler: Scheduler;

  constructor(options: ScenarioPlayerOptions) {
    this.#scenario = options.scenario;
    this.#bus = options.bus ?? new PresentationBus();
    this.#scheduler = options.scheduler ?? new TimeScaledScheduler(1);
    this.#assertScriptMatchesScenario();
  }

  get bus(): PresentationBus {
    return this.#bus;
  }

  get log(): readonly PresentationEvent[] {
    return this.#bus.log;
  }

  #assertScriptMatchesScenario(): void {
    const script = this.#scenario.presentation;
    if (!script) {
      throw new PresentationContractError(
        'the scenario has no presentation script — run a PresentationDirector over it first',
      );
    }
    if (script.steps.length !== this.#scenario.steps.length) {
      throw new PresentationContractError(
        `the script has ${String(script.steps.length)} steps but the scenario has ${String(this.#scenario.steps.length)}`,
      );
    }
    script.steps.forEach((step, i) => {
      if (step.stepIndex !== i) {
        throw new PresentationContractError(
          `script step ${String(i)} claims stepIndex ${String(step.stepIndex)}`,
        );
      }
    });
  }

  #scriptFor(index: number): PresentationStepScript {
    const step = this.#scenario.presentation?.steps[index];
    if (!step) throw new PresentationContractError(`no script for step ${String(index)}`);
    return step;
  }

  async play(): Promise<readonly PresentationEvent[]> {
    const scenario = this.#scenario;
    this.#bus.emit({
      type: 'round:started',
      roundId: scenario.roundId,
      bet: scenario.totals.bet,
    });

    for (const step of scenario.steps) {
      const script = this.#scriptFor(step.index);

      if (isSpinStep(step)) {
        this.#bus.emit({
          type: 'spin:started',
          stepIndex: step.index,
          kind: step.kind === 'base-spin' ? 'base' : 'free',
        });

        const delays = script.reelStopDelaysMs ?? [];
        if (delays.length !== step.stops.length) {
          throw new PresentationContractError(
            `step ${String(step.index)} has ${String(step.stops.length)} reels but ${String(delays.length)} stop delays`,
          );
        }

        let elapsed = 0;
        for (let reel = 0; reel < step.stops.length; reel++) {
          await this.#scheduler.sleep((delays[reel] ?? 0) - elapsed);
          elapsed = delays[reel] ?? 0;
          this.#bus.emit({
            type: 'reel:stopped',
            stepIndex: step.index,
            reel,
            stop: step.stops[reel] ?? 0,
            symbols: step.grid[reel] ?? [],
          });
        }

        // Wins are presented in scenario order, with the amounts the scenario
        // decided — the script may only choose how long each is held.
        const scripted = script.wins ?? [];
        if (scripted.length !== step.wins.length) {
          throw new PresentationContractError(
            `step ${String(step.index)} has ${String(step.wins.length)} wins but the script presents ${String(scripted.length)}`,
          );
        }
        for (let i = 0; i < step.wins.length; i++) {
          const win = step.wins[i];
          const presentation = scripted[i];
          if (!win || !presentation) continue;
          if (presentation.winId !== win.id || presentation.amount !== win.amount) {
            throw new PresentationContractError(
              `step ${String(step.index)} win ${String(i)}: scenario says ${win.id}=${String(win.amount)}, ` +
                `script says ${presentation.winId}=${String(presentation.amount)}`,
            );
          }
          await this.#scheduler.sleep(presentation.durationMs);
          this.#bus.emit({
            type: 'win:presented',
            stepIndex: step.index,
            lineId: win.id,
            amount: win.amount,
            tier: presentation.tier,
          });
        }
        continue;
      }

      await this.#scheduler.sleep(script.durationMs);

      switch (step.kind) {
        case 'feature-enter':
          this.#bus.emit({
            type: 'feature:entered',
            stepIndex: step.index,
            featureId: step.featureId,
            spinsAwarded: step.spinsAwarded,
          });
          break;
        case 'feature-retrigger':
          this.#bus.emit({
            type: 'feature:retriggered',
            stepIndex: step.index,
            featureId: step.featureId,
            spinsAwarded: step.spinsAwarded,
          });
          break;
        case 'feature-exit':
          this.#bus.emit({
            type: 'feature:exited',
            stepIndex: step.index,
            featureId: step.featureId,
            featureWin: step.featureWin,
          });
          break;
        case 'cascade':
          this.#bus.emit({
            type: 'cascade:stepped',
            stepIndex: step.index,
            cascadeNumber: step.cascadeNumber,
            cleared: step.cleared,
            grid: step.grid,
            multiplier: step.multiplier,
            amount: step.win,
          });
          break;
        case 'hold-respin':
          this.#bus.emit({
            type: 'hold:respun',
            stepIndex: step.index,
            respinNumber: step.respinNumber,
            respinsRemaining: step.respinsRemaining,
            grid: step.grid,
            locked: step.locked,
            landed: step.landed,
          });
          break;
        case 'hold-award':
          this.#bus.emit({
            type: 'hold:awarded',
            stepIndex: step.index,
            lockedCount: step.lockedCount,
            filledGrid: step.filledGrid,
            amount: step.win,
          });
          break;
        case 'cap-applied':
          this.#bus.emit({
            type: 'cap:applied',
            stepIndex: step.index,
            rawWin: step.rawWin,
            cappedWin: step.cappedWin,
          });
          break;
      }
    }

    this.#bus.emit({
      type: 'round:settled',
      roundId: scenario.roundId,
      win: scenario.totals.win,
    });

    return this.#bus.log;
  }
}
