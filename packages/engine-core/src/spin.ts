import { asReelSlot, type GameSpec } from '@slotforge/spec';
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
 * Draws one stop per reel — and, on a megaways grid, one height per reel first.
 *
 * This is the *only* place the round consumes randomness. The order is fixed
 * and part of the replay contract: for each reel, height then stop. Putting the
 * height second would have been just as arbitrary and would have silently
 * invalidated every recorded seed the day it changed.
 */
export function drawStops(
  strips: readonly Int16Array[],
  rng: Rng,
  stops: Int32Array,
  heights?: { readonly table: CompiledGame['heights']; readonly out: Int32Array },
): void {
  const table = heights?.table;
  for (let col = 0; col < strips.length; col++) {
    if (table && heights) {
      const roll = rng.nextBelow(table.total);
      let pick = table.rows.length - 1;
      for (let i = 0; i < table.upTo.length; i++) {
        if (roll < (table.upTo[i] ?? 0)) {
          pick = i;
          break;
        }
      }
      heights.out[col] = table.rows[pick] ?? 1;
    }
    stops[col] = rng.nextBelow(strips[col]?.length ?? 1);
  }
}

/**
 * Materialises the visible window: reel `col` shows its height in cells from
 * its stop, wrapping.
 *
 * Cells past a reel's height are written as `-1`, not left stale. Every reader
 * already skips negatives — `evaluateWays` guards `cell >= 0` and
 * `evaluateTotalPays` compares against a non-negative symbol index — which is
 * why a ragged grid needed no change to the evaluators at all. Leaving the tail
 * stale instead would have paid on symbols from the previous spin.
 */
export function fillGrid(
  g: CompiledGame,
  strips: readonly Int16Array[],
  stops: Int32Array,
  grid: Int16Array,
  heights?: Int32Array,
): void {
  for (let col = 0; col < g.cols; col++) {
    const strip = strips[col];
    if (!strip) continue;
    const len = strip.length;
    const stop = stops[col] ?? 0;
    const base = col * g.rows;
    const visible = heights ? (heights[col] ?? g.rows) : g.rows;
    for (let row = 0; row < g.rows; row++) {
      grid[base + row] = row < visible ? (strip[(stop + row) % len] ?? 0) : -1;
    }
  }
}

/** Column-major symbol ids. Columns are ragged when the grid is. */
export function gridToSymbols(g: CompiledGame, grid: Int16Array): string[][] {
  const out: string[][] = [];
  for (let col = 0; col < g.cols; col++) {
    const column: string[] = [];
    for (let row = 0; row < g.rows; row++) {
      const cell = grid[col * g.rows + row] ?? -1;
      if (cell < 0) break;
      column.push(g.symbolIds[cell] ?? '?');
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
    compiled = compileGame(asReelSlot(spec), rtpConfigId);
    byConfig.set(rtpConfigId, compiled);
  }
  return compiled;
}

/** `spin(spec, rtpConfig, rng)` — a single base spin, as named in the brief. */
export function spin(spec: GameSpec, rtpConfigId: string, rng: Rng): SpinOutcome {
  const g = compiledFor(spec, rtpConfigId);
  return spinCompiled(g, g.baseStrips, rng);
}
