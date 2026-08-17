import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import minimalJson from '../../../examples/minimal-3x3.json';
import { compileGame, type CompiledGame } from '../src/compile';
import { compileRound, type CompiledRound } from '../src/engine';

// JSON is imported rather than read from disk: engine-core compiles with
// `"types": []` (constitution #2 — no Node built-ins), so it has no `fs`.

export const CLASSIC: ReelSlotSpec = asReelSlot(parseGameSpec(classicJson));
export const MINIMAL: ReelSlotSpec = asReelSlot(parseGameSpec(minimalJson));

export function classicGame(): CompiledGame {
  return compileGame(CLASSIC, 'standard-9650');
}

export function minimalGame(): CompiledGame {
  return compileGame(MINIMAL, 'standard-9400');
}

/** A ways-mode variant of the classic spec — nothing else exercises that branch. */
export function waysGame(): CompiledGame {
  const raw = structuredClone(classicJson) as unknown as Record<string, unknown>;
  raw.payMode = { kind: 'ways', betUnits: 25 };
  return compileGame(asReelSlot(parseGameSpec(raw)), 'standard-9650');
}

/**
 * Builds a grid from symbol ids, column-major: `columns[col][row]`.
 * Lets evaluation tests state the board they mean instead of deriving it from a seed.
 */
export function makeGrid(g: CompiledGame, columns: readonly (readonly string[])[]): Int16Array {
  const grid = new Int16Array(g.cells);
  columns.forEach((column, col) => {
    column.forEach((id, row) => {
      const index = g.symbolIndex.get(id);
      if (index === undefined) throw new Error(`unknown symbol "${id}" in test grid`);
      grid[col * g.rows + row] = index;
    });
  });
  return grid;
}

/** Fills every cell with `id`, then overrides the given column. */
export function gridOf(g: CompiledGame, fill: string, overrides: Record<number, string[]> = {}) {
  const columns = Array.from(
    { length: g.cols },
    (_, col) => overrides[col] ?? Array.from({ length: g.rows }, () => fill),
  );
  return makeGrid(g, columns);
}

/** The same game seen through the engine façade, for the outcome sources. */
export function classicRound(): CompiledRound {
  return compileRound(CLASSIC, 'standard-9650');
}
