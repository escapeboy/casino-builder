import type { CompiledGame } from './compile';
import { gridToSymbols } from './spin';
import type { Rng } from './rng';
import type { HoldAwardStep, HoldRespinStep, RoundStep } from './scenario';
import type { RoundMachine } from './machine';

/**
 * Hold and spin.
 *
 * Enough of one symbol lands, those cells lock, and every other cell respins
 * until the respins run out or the grid fills. Each locked cell carries a value
 * drawn from a ladder, and the feature pays their sum, once, at the end.
 *
 * Two things separate it from a cascade, and both are visible in the code:
 *
 * - **It consumes fresh randomness.** Every empty cell is redrawn and every
 *   landing symbol takes a value. A cascade reads no new randomness at all.
 *   Both stay functions of their seed; this one simply reads more of the
 *   stream.
 * - **It pays once.** Locked values are restated on every subsequent board, so
 *   awarding per respin would count the same money as many times as the feature
 *   lasted. `hold-respin` carries no `win` at all, and only `hold-award` does.
 */
export interface CompiledHoldAndSpin {
  readonly triggerSymbol: number;
  readonly minTrigger: number;
  readonly respins: number;
  /** Value ladder in weight order, with the running total that selects an entry. */
  readonly values: readonly { readonly multiplierX: number; readonly upTo: number }[];
  readonly weightTotal: number;
}

interface Locked {
  readonly col: number;
  readonly row: number;
  readonly multiplierX: number;
}

/** Draws one value from the ladder. One `nextBelow` per landed symbol, in cell order. */
function drawValue(hold: CompiledHoldAndSpin, rng: Rng): number {
  const roll = rng.nextBelow(hold.weightTotal);
  const chosen = hold.values.find((v) => roll < v.upTo) ?? hold.values[hold.values.length - 1];
  return chosen?.multiplierX ?? 0;
}

/**
 * Runs the feature and appends its steps. Returns the minor units it awarded.
 *
 * Takes the grid **as it stands**, so the symbols the player is looking at are
 * the ones that lock — a second draw here would have meant the board that
 * triggered the feature was not the board that carried into it.
 *
 * "As it stands" is precise rather than loose. `runRound` calls this *after* the
 * cascade chain, so a game declaring both mechanics locks whatever the last
 * cascade left behind, not the original spin. That combination is legal, exotic,
 * and currently exercised by no brief; the order is stated here so it is a
 * decision rather than a consequence of call order.
 */
export function runHoldAndSpin(
  g: CompiledGame,
  grid: Int16Array,
  rng: Rng,
  steps: RoundStep[],
  machine: RoundMachine,
): number {
  const hold = g.holdAndSpin;
  if (!hold) return 0;

  const locked: Locked[] = [];
  for (let col = 0; col < g.cols; col++) {
    for (let row = 0; row < g.rows; row++) {
      if (grid[col * g.rows + row] === hold.triggerSymbol) {
        locked.push({ col, row, multiplierX: drawValue(hold, rng) });
      }
    }
  }
  if (locked.length < hold.minTrigger) return 0;

  const isLocked = new Uint8Array(g.cells);
  for (const cell of locked) isLocked[cell.col * g.rows + cell.row] = 1;

  // Hold-and-spin *is* a feature, so it enters `feature` and each respin runs
  // the ordinary `spinning -> evaluating -> presenting` cycle from there. It
  // must not borrow the cascade's `cascading` state: that state means "drew
  // nothing", and a respin redraws every unlocked cell.
  machine.to('feature');

  let respinsRemaining = hold.respins;
  let respinNumber = 0;

  while (respinsRemaining > 0 && locked.length < g.cells) {
    machine.to('spinning');
    respinNumber++;
    respinsRemaining--;

    const landed: [number, number][] = [];
    for (let col = 0; col < g.cols; col++) {
      const strip = g.baseStrips[col];
      if (!strip) continue;
      for (let row = 0; row < g.rows; row++) {
        const at = col * g.rows + row;
        if (isLocked[at] === 1) continue;
        const symbol = strip[rng.nextBelow(strip.length)] ?? 0;
        grid[at] = symbol;
        if (symbol === hold.triggerSymbol) {
          isLocked[at] = 1;
          locked.push({ col, row, multiplierX: drawValue(hold, rng) });
          landed.push([col, row]);
        }
      }
    }

    // A landing resets the whole allowance rather than adding one — the
    // mechanic players know. It also means `respins` alone does **not** bound
    // this loop. What bounds it is the grid: a cell can only be filled once, so
    // there are at most `cells` resets and the sequence cannot exceed
    // `respins × (cells + 1)`. Loose, but finite, and asserted in the tests
    // rather than left as reasoning (constitution #6).
    if (landed.length > 0) respinsRemaining = hold.respins;

    machine.to('evaluating');
    machine.to('presenting');
    const step: HoldRespinStep = {
      kind: 'hold-respin',
      index: steps.length,
      respinNumber,
      respinsRemaining,
      grid: gridToSymbols(g, grid),
      locked: locked.map((cell) => ({
        position: [cell.col, cell.row] as const,
        multiplierX: cell.multiplierX,
      })),
      landed,
    };
    steps.push(step);
    machine.to('feature');
  }

  // Each cell rounded to its own cash prize, then summed — not the sum of the
  // multipliers rounded once at the end.
  //
  // A hold-and-spin cell *is* a prize: the board shows four amounts and pays
  // their total, and a player adds them up. Rounding the sum instead left the
  // paid figure a minor unit away from the four numbers on screen, which is a
  // board that disagrees with the round it is showing. The difference is at
  // most a fraction of a unit per cell and the measured RTP is re-derived from
  // the engine, so the certified figure follows the change rather than drifting
  // from it.
  const win = locked.reduce((sum, cell) => sum + Math.round(cell.multiplierX * g.totalBet), 0);
  const award: HoldAwardStep = {
    kind: 'hold-award',
    index: steps.length,
    lockedCount: locked.length,
    filledGrid: locked.length >= g.cells,
    win,
  };
  steps.push(award);

  return win;
}
