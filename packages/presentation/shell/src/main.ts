import { Application } from 'pixi.js';
import {
  compileGame,
  playRoundCompiled,
  seedFromString,
  type RoundScenario,
} from '@slotforge/engine-core';
import { parseGameSpec, type GameSpec } from '@slotforge/spec';
import specJson from '../../../../examples/classic-5x3.json';
import { loadAssetPack, textureBudget, type TextureBudget } from '../../src/assets';
import { DefaultDirector, directorContextFromSpec, withPresentation } from '../../src/director';
import { PresentationBus, type PresentationEvent } from '../../src/events';
import { ScenarioPlayer, TimeScaledScheduler } from '../../src/player';
import { PixiStage } from '../../src/stage';

/**
 * Canonical visual states.
 *
 * Screenshots are taken by *seeking* — replaying the first N events into the
 * stage with no timing at all — rather than by pausing a running animation.
 * A baseline that depends on catching a tween at the right millisecond is a
 * flaky baseline; this one depends only on which events have been replayed.
 */
export const CANONICAL_STATES = [
  'idle',
  'mid-spin',
  'reels-stopped',
  'line-win',
  'big-win',
  'free-spins-intro',
  'free-spin',
  'settled',
] as const;

export type CanonicalState = (typeof CANONICAL_STATES)[number];

export interface PerfReport {
  readonly frames: number;
  readonly medianFrameMs: number;
  readonly p95FrameMs: number;
  readonly medianFps: number;
  readonly jsHeapBytes: number | null;
  readonly durationMs: number;
}

/** The harness contract. Playwright drives the shell entirely through this. */
export interface SlotForgeHarness {
  readonly version: string;
  ready: boolean;
  done: boolean;
  error: string | null;
  scenario: RoundScenario | null;
  eventLog: PresentationEvent[];
  state: 'loading' | 'idle' | 'playing' | 'settled' | 'error';
  replay: () => Promise<void>;
  /** Replays events `0..index` into the view with no timing. `-1` = idle board. */
  seekTo: (index: number) => void;
  /** Event index for a canonical state, or -1 when this round has no such moment. */
  indexForState: (state: string) => number;
  seekToState: (state: string) => number;
  assetReport: (TextureBudget & { readonly packVersion: string }) | null;
  measurePerf: () => Promise<PerfReport>;
}

declare global {
  interface Window {
    __slotforge: SlotForgeHarness;
  }
}

const harness: SlotForgeHarness = {
  version: '1.1.0',
  ready: false,
  done: false,
  error: null,
  scenario: null,
  eventLog: [],
  state: 'loading',
  replay: () => Promise.resolve(),
  seekTo: () => undefined,
  indexForState: () => -1,
  seekToState: () => -1,
  assetReport: null,
  measurePerf: () => Promise.reject(new Error('shell not ready')),
};
window.__slotforge = harness;

const params = new URLSearchParams(window.location.search);

function fail(error: unknown): never {
  const message =
    error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
  harness.error = message;
  harness.state = 'error';
  harness.done = true;
  const node = document.getElementById('fatal');
  if (node) {
    node.style.display = 'grid';
    node.textContent = message;
  }
  throw error instanceof Error ? error : new Error(message);
}

function decodeScenarioParam(value: string): RoundScenario {
  const json = new TextDecoder().decode(
    Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
  );
  return JSON.parse(json) as RoundScenario;
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
  return sorted[index] ?? 0;
}

async function main(): Promise<void> {
  const spec: GameSpec = parseGameSpec(specJson);
  const rtpConfigId = params.get('config') ?? spec.math.defaultRtpConfig;
  const game = compileGame(spec, rtpConfigId);

  const scenarioParam = params.get('scenario');
  const seedParam = params.get('seed');
  const base: RoundScenario = scenarioParam
    ? decodeScenarioParam(scenarioParam)
    : playRoundCompiled(
        game,
        seedParam && seedParam.length === 64 ? seedParam : seedFromString(seedParam ?? 'shell-default'),
      );

  const director = new DefaultDirector();
  const scenario = base.presentation
    ? base
    : withPresentation(base, director, directorContextFromSpec(spec, rtpConfigId));
  harness.scenario = scenario;

  const app = new Application();
  await app.init({
    width: 1280,
    height: 720,
    background: spec.art.palette.background,
    antialias: true,
    resolution: 1,
    autoDensity: false,
    preference: 'webgl',
  });
  document.getElementById('stage')?.appendChild(app.canvas);

  const pack = await loadAssetPack(params.get('pack') ?? `/${spec.id}`);
  harness.assetReport = { ...textureBudget(pack), packVersion: pack.manifest.packVersion };

  const stage = new PixiStage({ app, spec, pack });

  const firstSpin = scenario.steps.find((step) => step.kind === 'base-spin');
  if (firstSpin && 'grid' in firstSpin) stage.showGrid(firstSpin.grid);

  // The stage listens to a *view* bus. Live playback forwards into it, and
  // seeking re-emits a prefix of the log into it — the stage cannot tell the
  // difference, which is exactly why seeking produces a faithful frame.
  const viewBus = new PresentationBus();
  stage.attach(viewBus, scenario);

  const headlessFast = params.get('headlessFast') === '1';

  const runPlayer = async (timeScale: number): Promise<PresentationEvent[]> => {
    const bus = new PresentationBus();
    const forward = bus.on((event) => viewBus.emit(event));
    stage.reset();
    const player = new ScenarioPlayer({
      scenario,
      bus,
      scheduler: new TimeScaledScheduler(timeScale),
    });
    await player.play();
    forward();
    return [...bus.log];
  };

  const play = async (): Promise<void> => {
    harness.done = false;
    harness.state = 'playing';
    harness.eventLog = await runPlayer(headlessFast ? 0 : 1);
    harness.state = 'settled';
    harness.done = true;
  };

  harness.seekTo = (index: number): void => {
    stage.reset();
    viewBus.clear();
    for (let i = 0; i <= index && i < harness.eventLog.length; i++) {
      const event = harness.eventLog[i];
      if (event) viewBus.emit(event);
    }
    app.render();
  };

  harness.indexForState = (state: string): number => {
    const log = harness.eventLog;
    const find = (predicate: (e: PresentationEvent) => boolean): number =>
      log.findIndex(predicate);

    switch (state) {
      case 'idle':
        return -1;
      case 'mid-spin': {
        // Two reels landed, the rest still spinning — the shape a player sees
        // for most of a spin, and the state a "reels never settle" bug breaks.
        const stops = log
          .map((e, i) => ({ e, i }))
          .filter(({ e }) => e.type === 'reel:stopped' && e.stepIndex === 0);
        return stops[1]?.i ?? -1;
      }
      case 'reels-stopped': {
        const stops = log
          .map((e, i) => ({ e, i }))
          .filter(({ e }) => e.type === 'reel:stopped' && e.stepIndex === 0);
        return stops[stops.length - 1]?.i ?? -1;
      }
      case 'line-win':
        return find(
          (e) => e.type === 'win:presented' && (e.tier === 'small' || e.tier === 'medium'),
        );
      case 'big-win':
        return find((e) => e.type === 'win:presented' && (e.tier === 'big' || e.tier === 'max'));
      case 'free-spins-intro':
        return find((e) => e.type === 'feature:entered');
      case 'free-spin': {
        const freeSpin = log
          .map((e, i) => ({ e, i }))
          .filter(({ e }) => e.type === 'reel:stopped')
          .filter(({ i }) => {
            for (let j = i; j >= 0; j--) {
              const prior = log[j];
              if (prior?.type === 'spin:started') return prior.kind === 'free';
            }
            return false;
          });
        return freeSpin[freeSpin.length - 1]?.i ?? -1;
      }
      case 'settled':
        return log.length - 1;
      default:
        return -1;
    }
  };

  harness.seekToState = (state: string): number => {
    const index = harness.indexForState(state);
    if (index >= -1) harness.seekTo(index);
    return index;
  };

  /**
   * Frame timing during a real-time playback. Sampled in-page with rAF rather
   * than read from CDP: CDP reports the renderer's aggregate, which stays
   * healthy even when *this* canvas is dropping frames.
   */
  harness.measurePerf = async (): Promise<PerfReport> => {
    const deltas: number[] = [];
    let previous = performance.now();
    let sampling = true;
    const tick = (): void => {
      const now = performance.now();
      deltas.push(now - previous);
      previous = now;
      if (sampling) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    const started = performance.now();
    await runPlayer(1);
    const durationMs = performance.now() - started;
    sampling = false;

    // Drop the first two frames: they include the first render after reset.
    const sorted = [...deltas.slice(2)].sort((a, b) => a - b);
    const median = percentile(sorted, 0.5);
    const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;

    return {
      frames: sorted.length,
      medianFrameMs: median,
      p95FrameMs: percentile(sorted, 0.95),
      medianFps: median > 0 ? 1000 / median : 0,
      jsHeapBytes: memory?.usedJSHeapSize ?? null,
      durationMs,
    };
  };

  harness.replay = play;
  harness.ready = true;
  harness.state = 'idle';

  if (params.get('autoplay') !== '0') await play();

  // Seek last: the visual gate wants a specific frame, not the final one.
  const state = params.get('state');
  if (state) harness.seekToState(state);
}

main().catch(fail);
