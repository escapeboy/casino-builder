import { Application } from 'pixi.js';
import {
  compileGame,
  playRoundCompiled,
  seedFromString,
  type RoundScenario,
} from '@slotforge/engine-core';
import { parseGameSpec, type GameSpec } from '@slotforge/spec';
import specJson from '../../../../examples/classic-5x3.json';
import { loadAssetPack } from '../../src/assets';
import {
  DefaultDirector,
  directorContextFromSpec,
  withPresentation,
} from '../../src/director';
import { PresentationBus, type PresentationEvent } from '../../src/events';
import { ScenarioPlayer, TimeScaledScheduler } from '../../src/player';
import { PixiStage } from '../../src/stage';

/**
 * The harness contract.
 *
 * Playwright drives the shell entirely through this object: it waits for
 * `done`, reads `eventLog`, and compares it against the `scenario` the round
 * was built from. Nothing in the harness scrapes the DOM or the canvas for
 * outcome data — that is what makes the S5 test a *contract* test.
 */
export interface SlotForgeHarness {
  readonly version: string;
  ready: boolean;
  done: boolean;
  error: string | null;
  scenario: RoundScenario | null;
  eventLog: PresentationEvent[];
  state: 'loading' | 'idle' | 'playing' | 'settled' | 'error';
  replay: () => Promise<void>;
}

declare global {
  interface Window {
    __slotforge: SlotForgeHarness;
  }
}

const harness: SlotForgeHarness = {
  version: '1.0.0',
  ready: false,
  done: false,
  error: null,
  scenario: null,
  eventLog: [],
  state: 'loading',
  replay: () => Promise.resolve(),
};
window.__slotforge = harness;

const params = new URLSearchParams(window.location.search);

function fail(error: unknown): never {
  const message = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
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

async function main(): Promise<void> {
  const spec: GameSpec = parseGameSpec(specJson);
  const rtpConfigId = params.get('config') ?? spec.math.defaultRtpConfig;
  const game = compileGame(spec, rtpConfigId);

  // Outcome source: an explicit scenario, or a seed replayed through the engine.
  // The shell never decides an outcome itself.
  const scenarioParam = params.get('scenario');
  const seedParam = params.get('seed');
  const base: RoundScenario = scenarioParam
    ? decodeScenarioParam(scenarioParam)
    : playRoundCompiled(game, seedParam && seedParam.length === 64 ? seedParam : seedFromString(seedParam ?? 'shell-default'));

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
    // Deterministic pixels matter for S6's visual regression.
    resolution: 1,
    autoDensity: false,
    preference: 'webgl',
  });
  document.getElementById('stage')?.appendChild(app.canvas);

  const pack = await loadAssetPack(params.get('pack') ?? `/${spec.id}`);
  const stage = new PixiStage({ app, spec, pack });

  // Idle state: show the first spin's board without playing it.
  const first = scenario.steps.find((step) => step.kind === 'base-spin');
  if (first && 'grid' in first) stage.showGrid(first.grid);

  const headlessFast = params.get('headlessFast') === '1';
  const bus = new PresentationBus();
  stage.attach(bus, scenario);
  bus.on((event) => harness.eventLog.push(event));

  const play = async (): Promise<void> => {
    bus.clear();
    harness.eventLog = [];
    harness.done = false;
    harness.state = 'playing';
    const player = new ScenarioPlayer({
      scenario,
      bus,
      scheduler: new TimeScaledScheduler(headlessFast ? 0 : 1),
    });
    await player.play();
    harness.state = 'settled';
    harness.done = true;
  };

  harness.replay = play;
  harness.ready = true;
  harness.state = 'idle';

  if (params.get('autoplay') !== '0') await play();
}

main().catch(fail);
