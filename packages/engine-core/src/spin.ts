import type { GameSpec } from '@slotforge/spec';
import { compileGame, type CompiledGame } from './compile';
import { createEvalResult, evaluateSpin, type EvalResult, type WinRecord } from './evaluate';
import type { Rng } from './rng';

export interface SpinOutcome {
  /** Strip index landed on each reel; the top visible row. */
  readonly stops: readonly number[];
  /** `grid[col][row]` symbol ids — the shape a client renders. */
  readonly grid: readonly (readonly string[])[];
  readonly wins: readonly WinRecord[];
  readonly win: number;
  /** Occurrences of the feature trigger symbol; 0 when the game has no feature. */
  readonly triggerCount: number;
}

/**
 * Draws one stop per reel. This is the *only* place the round consumes
 * randomness, and it consumes exactly one draw per reel in reel order — the
 * property every replay depends on.
 */
export function drawStops(strips: readonly Int16Array[], rng: Rng, stops: Int32Array): void {
  for (let col = 0; col < strips.length; col++) {
    stops[col] = rng.nextBelow(strips[col]?.length ?? 1);
  }
}

/** Materialises the visible window: reel `col` shows `rows` cells from its stop, wrapping. */
export function fillGrid(
  g: CompiledGame,
  strips: readonly Int16Array[],
  stops: Int32Array,
  grid: Int16Array,
): void {
  for (let col = 0; col < g.cols; col++) {
    const strip = strips[col];
    if (!strip) continue;
    const len = strip.length;
    const stop = stops[col] ?? 0;
    const base = col * g.rows;
    for (let row = 0; row < g.rows; row++) {
      grid[base + row] = strip[(stop + row) % len] ?? 0;
    }
  }
}

export function gridToSymbols(g: CompiledGame, grid: Int16Array): string[][] {
  const out: string[][] = [];
  for (let col = 0; col < g.cols; col++) {
    const column: string[] = [];
    for (let row = 0; row < g.rows; row++) {
      column.push(g.symbolIds[grid[col * g.rows + row] ?? 0] ?? '?');
    }
    out.push(column);
  }
  return out;
}

/** One spin against a compiled game, allocating a readable outcome. */
export function spinCompiled(
  g: CompiledGame,
  strips: readonly Int16Array[],
  rng: Rng,
  multiplier = 1,
  scratch?: { stops: Int32Array; grid: Int16Array; result: EvalResult },
): SpinOutcome {
  const stops = scratch?.stops ?? new Int32Array(g.cols);
  const grid = scratch?.grid ?? new Int16Array(g.cells);
  const result = scratch?.result ?? createEvalResult(true);

  drawStops(strips, rng, stops);
  fillGrid(g, strips, stops, grid);
  evaluateSpin(g, grid, multiplier, result);

  return {
    stops: Array.from(stops),
    grid: gridToSymbols(g, grid),
    wins: result.wins ? [...result.wins] : [],
    win: result.win,
    triggerCount: result.triggerCount,
  };
}

/**
 * Compiled games are cached per (spec, rtpConfig) so the convenience API below
 * does not re-flatten strips on every call. Keyed weakly on the spec object, so
 * a discarded spec takes its compilations with it.
 */
const compileCache = new WeakMap<GameSpec, Map<string, CompiledGame>>();

export function compiledFor(spec: GameSpec, rtpConfigId: string): CompiledGame {
  let byConfig = compileCache.get(spec);
  if (!byConfig) {
    byConfig = new Map();
    compileCache.set(spec, byConfig);
  }
  let compiled = byConfig.get(rtpConfigId);
  if (!compiled) {
    compiled = compileGame(spec, rtpConfigId);
    byConfig.set(rtpConfigId, compiled);
  }
  return compiled;
}

/** `spin(spec, rtpConfig, rng)` — a single base spin, as named in the brief. */
export function spin(spec: GameSpec, rtpConfigId: string, rng: Rng): SpinOutcome {
  const g = compiledFor(spec, rtpConfigId);
  return spinCompiled(g, g.baseStrips, rng);
}
