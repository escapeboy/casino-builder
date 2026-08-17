import type { CompiledGame } from './compile';

export type WinKind = 'line' | 'ways' | 'scatter';

export interface WinRecord {
  /** Stable identity for the presentation event log: a payline id, `WAYS:<sym>` or `SCATTER:<sym>`. */
  readonly id: string;
  readonly kind: WinKind;
  readonly symbolId: string;
  readonly count: number;
  /** Number of ways this win pays on. Always 1 for line and scatter wins. */
  readonly ways: number;
  /** Minor units, with any feature multiplier already applied. */
  readonly amount: number;
}

export interface EvalResult {
  /** Set to `[]` to record individual wins, or `null` to only accumulate the total. */
  wins: WinRecord[] | null;
  win: number;
  /** Occurrences of the feature trigger symbol on the grid. 0 when the game has no feature. */
  triggerCount: number;
}

export function createEvalResult(record: boolean): EvalResult {
  return { wins: record ? [] : null, win: 0, triggerCount: 0 };
}

export function resetEvalResult(out: EvalResult): void {
  if (out.wins) out.wins.length = 0;
  out.win = 0;
  out.triggerCount = 0;
}

/**
 * Grid layout is column-major: `grid[col * rows + row]`. Reels are the unit of
 * everything here (strips, stops, left-to-right runs), so keeping a reel
 * contiguous keeps every inner loop sequential.
 */
export function gridCell(g: CompiledGame, grid: Int16Array, col: number, row: number): number {
  return grid[col * g.rows + row] ?? -1;
}

/**
 * Evaluates one spin into `out`. Recording and non-recording callers share this
 * single implementation — a fast simulator path that computed wins differently
 * from the scenario path would be a determinism bug waiting to happen.
 */
export function evaluateSpin(
  g: CompiledGame,
  grid: Int16Array,
  multiplier: number,
  out: EvalResult,
): void {
  resetEvalResult(out);

  if (g.payMode === 'lines') evaluateLines(g, grid, multiplier, out);
  else if (g.payMode === 'cluster') evaluateCluster(g, grid, multiplier, out);
  else evaluateWays(g, grid, multiplier, out);

  evaluateTotalPays(g, grid, multiplier, out);
  countTrigger(g, grid, out);
}

function evaluateLines(
  g: CompiledGame,
  grid: Int16Array,
  multiplier: number,
  out: EvalResult,
): void {
  const { rows, cols, symbolCount: n, matchMask, payouts, isWild, isScatter } = g;
  const stride = g.payoutStride;

  for (let li = 0; li < g.lines.length; li++) {
    const line = g.lines[li];
    if (!line) continue;

    const first = grid[0 * rows + (line[0] ?? 0)] ?? -1;
    if (first < 0 || isScatter[first] === 1) continue;

    // A left-to-right run is decided by at most two candidate symbols: the
    // leading symbol itself, and — when it is wild — the first non-wild symbol
    // further along the line, which is the only other symbol the run could be.
    const candidateA = first;
    let candidateB = -1;
    if (isWild[first] === 1) {
      for (let col = 1; col < cols; col++) {
        const cell = grid[col * rows + (line[col] ?? 0)] ?? -1;
        if (cell < 0 || isWild[cell] === 1) continue;
        if (isScatter[cell] === 0 && matchMask[first * n + cell] === 1) candidateB = cell;
        break;
      }
    }

    let bestAmount = 0;
    let bestSymbol = -1;
    let bestCount = 0;

    for (let c = 0; c < 2; c++) {
      const target = c === 0 ? candidateA : candidateB;
      if (target < 0) continue;

      let count = 0;
      for (let col = 0; col < cols; col++) {
        const cell = grid[col * rows + (line[col] ?? 0)] ?? -1;
        if (cell < 0 || matchMask[cell * n + target] !== 1) break;
        count++;
      }
      if (count === 0) continue;

      const coins = payouts[target * stride + count] ?? 0;
      if (coins === 0) continue;
      const amount = coins * g.betPerUnit * multiplier;
      if (amount > bestAmount) {
        bestAmount = amount;
        bestSymbol = target;
        bestCount = count;
      }
    }

    if (bestAmount > 0) {
      out.win += bestAmount;
      out.wins?.push({
        id: g.lineIds[li] ?? `L${String(li + 1)}`,
        kind: 'line',
        symbolId: g.symbolIds[bestSymbol] ?? '?',
        count: bestCount,
        ways: 1,
        amount: bestAmount,
      });
    }
  }
}

/**
 * Cluster pays: every orthogonally-connected group of `minCluster` or more
 * matching cells pays, wherever it sits on the grid.
 *
 * A flood fill per starting cell, with a `seen` mask so each cell joins exactly
 * one cluster for a given symbol. Two properties are worth stating because
 * neither is obvious and both would produce a plausible wrong number:
 *
 * - **A cell may belong to one cluster per *symbol*, not one overall.** A wild
 *   substitutes for several symbols, so it legitimately counts inside a cluster
 *   of hearts and again inside a cluster of bells. `seen` is therefore reset
 *   per target rather than shared.
 * - **A cluster of pure wilds is not a win.** It has no symbol to be a cluster
 *   *of*, and paying it would pay the same cells once per substitutable symbol.
 *   A group must contain at least one non-wild cell of the target.
 */
function evaluateCluster(
  g: CompiledGame,
  grid: Int16Array,
  multiplier: number,
  out: EvalResult,
): void {
  const { rows, cols, symbolCount: n, matchMask, payouts, isWild } = g;
  const stride = g.payoutStride;
  const seen = new Uint8Array(g.cells);
  const stack: number[] = [];

  for (const target of g.runSymbols) {
    seen.fill(0);

    for (let start = 0; start < g.cells; start++) {
      if (seen[start] === 1) continue;
      const first = grid[start] ?? -1;
      if (first < 0 || matchMask[first * n + target] !== 1) continue;

      let size = 0;
      let hasReal = false;
      stack.length = 0;
      stack.push(start);
      seen[start] = 1;

      while (stack.length > 0) {
        const at = stack.pop() ?? 0;
        const cell = grid[at] ?? -1;
        size++;
        if (isWild[cell] !== 1) hasReal = true;

        const col = Math.floor(at / rows);
        const row = at % rows;
        const neighbours = [
          row > 0 ? at - 1 : -1,
          row + 1 < rows ? at + 1 : -1,
          col > 0 ? at - rows : -1,
          col + 1 < cols ? at + rows : -1,
        ];
        for (const next of neighbours) {
          if (next < 0 || seen[next] === 1) continue;
          const value = grid[next] ?? -1;
          if (value < 0 || matchMask[value * n + target] !== 1) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }

      if (!hasReal || size < g.minCluster) continue;

      // Clamped to the table's own width, which for a cluster game is the cell
      // count rather than the reel count — see `payoutStride`. Clamping to
      // `cols` here would have paid a fifteen-cell cluster like a five-cell one.
      const coins = bestAtOrBelow(payouts, target * stride, Math.min(size, stride - 1));
      if (coins === 0) continue;

      const amount = coins * g.betPerUnit * multiplier;
      out.win += amount;
      out.wins?.push({
        id: `CLUSTER:${g.symbolIds[target] ?? '?'}:${String(size)}`,
        kind: 'ways',
        symbolId: g.symbolIds[target] ?? '?',
        count: size,
        ways: 1,
        amount,
      });
    }
  }
}

function evaluateWays(
  g: CompiledGame,
  grid: Int16Array,
  multiplier: number,
  out: EvalResult,
): void {
  const { rows, cols, symbolCount: n, matchMask, payouts } = g;
  const stride = g.payoutStride;

  for (const target of g.runSymbols) {
    let ways = 1;
    let count = 0;
    for (let col = 0; col < cols; col++) {
      let hits = 0;
      const base = col * rows;
      for (let row = 0; row < rows; row++) {
        const cell = grid[base + row] ?? -1;
        if (cell >= 0 && matchMask[cell * n + target] === 1) hits++;
      }
      if (hits === 0) break;
      ways *= hits;
      count++;
    }
    if (count === 0) continue;

    const coins = payouts[target * stride + count] ?? 0;
    if (coins === 0) continue;

    const amount = coins * g.betPerUnit * ways * multiplier;
    out.win += amount;
    out.wins?.push({
      id: `WAYS:${g.symbolIds[target] ?? '?'}`,
      kind: 'ways',
      symbolId: g.symbolIds[target] ?? '?',
      count,
      ways,
      amount,
    });
  }
}

/** Scatter-style pays: counted anywhere on the grid, paid off the total bet. */
function evaluateTotalPays(
  g: CompiledGame,
  grid: Int16Array,
  multiplier: number,
  out: EvalResult,
): void {
  const stride = g.payoutStride;
  for (const target of g.totalPaySymbols) {
    let count = 0;
    for (let i = 0; i < g.cells; i++) if (grid[i] === target) count++;
    if (count === 0) continue;

    const coins = bestAtOrBelow(g.payouts, target * stride, Math.min(count, g.cols));
    if (coins === 0) continue;

    const amount = coins * g.totalBet * multiplier;
    out.win += amount;
    out.wins?.push({
      id: `SCATTER:${g.symbolIds[target] ?? '?'}`,
      kind: 'scatter',
      symbolId: g.symbolIds[target] ?? '?',
      count,
      ways: 1,
      amount,
    });
  }
}

/**
 * Highest declared award at or below `count`, reading a row that starts at
 * `offset`. Scatters can land on more cells than there are reels, and a
 * paytable need not declare every intermediate count — "the best award you have
 * actually earned" is the only reading that is both safe and unsurprising.
 */
export function bestAtOrBelow(table: Int32Array, offset: number, count: number): number {
  for (let c = count; c >= 0; c--) {
    const value = table[offset + c] ?? 0;
    if (value > 0) return value;
  }
  return 0;
}

function countTrigger(g: CompiledGame, grid: Int16Array, out: EvalResult): void {
  const feature = g.feature;
  if (!feature) return;
  let count = 0;
  for (let i = 0; i < g.cells; i++) if (grid[i] === feature.triggerSymbol) count++;
  out.triggerCount = count;
}
