import type { CompiledGame } from '@slotforge/engine-core';
import { matchProbabilities, symbolMarginals, wildProbabilities } from './distributions';

/**
 * Expected win from the pay pattern (lines or ways) for one spin, in minor
 * units, before any feature multiplier.
 *
 * **Every payline has the same expectation.** A reel's stop is uniform over the
 * strip, so the cell a line takes from that reel is uniform over the strip too —
 * whichever row the line uses. The lines differ in *which cells they read*, never
 * in the distribution of what they read, so the total is simply
 * `lineCount × E[one line]`. That is what keeps this `O(cols² · symbols)` for the
 * whole grid instead of per line.
 */
export function expectedPatternWin(g: CompiledGame, strips: readonly Int16Array[]): number {
  return g.payMode === 'lines' ? expectedLinesWin(g, strips) : expectedWaysWin(g, strips);
}

function payout(g: CompiledGame, symbol: number, count: number): number {
  if (count < 1 || count > g.cols) return 0;
  return g.payouts[symbol * g.payoutStride + count] ?? 0;
}

/* ------------------------------------------------------------------- lines */

function expectedLinesWin(g: CompiledGame, strips: readonly Int16Array[]): number {
  const marginals = symbolMarginals(g, strips);
  const match = matchProbabilities(g, marginals);
  const wild = wildProbabilities(g, marginals);
  const first = marginals[0];
  if (!first) return 0;

  let perLine = 0;
  for (let c0 = 0; c0 < g.symbolCount; c0++) {
    const p0 = first[c0] ?? 0;
    if (p0 === 0) continue;
    // A scatter never heads a line — mirrors `evaluateLines`.
    if (g.isScatter[c0] === 1) continue;

    perLine +=
      p0 *
      (g.isWild[c0] === 1
        ? wildHeadedLine(g, c0, marginals, match, wild)
        : plainLine(g, c0, match));
  }

  return perLine * g.lines.length * g.betPerUnit;
}

/**
 * First cell is an ordinary symbol: it is the only candidate, and the run is the
 * leading stretch of cells that match it. Returns coins, not money.
 */
function plainLine(g: CompiledGame, target: number, match: readonly Float64Array[]): number {
  let expected = 0;
  let reachHere = 1; // P(cells 1..i-1 all matched)

  for (let k = 1; k <= g.cols; k++) {
    if (k === g.cols) {
      expected += reachHere * payout(g, target, k);
      break;
    }
    const m = match[k]?.[target] ?? 0;
    expected += reachHere * (1 - m) * payout(g, target, k);
    reachHere *= m;
    if (reachHere === 0) break;
  }
  return expected;
}

/**
 * First cell is wild. Condition on `j`, the index of the first non-wild cell,
 * and on the symbol sitting there — the two candidates the engine considers are
 * then fully determined, and the win is the better of them.
 */
function wildHeadedLine(
  g: CompiledGame,
  wildSymbol: number,
  marginals: readonly Float64Array[],
  match: readonly Float64Array[],
  wild: Float64Array,
): number {
  const n = g.symbolCount;
  let expected = 0;
  let allWildSoFar = 1; // P(cells 1..j-1 are all wild)

  for (let j = 1; j <= g.cols; j++) {
    if (j === g.cols) {
      // Every cell wild: the wild run is the full line.
      expected += allWildSoFar * payout(g, wildSymbol, g.cols);
      break;
    }

    const pj = marginals[j];
    if (!pj) break;

    for (let t = 0; t < n; t++) {
      if (g.isWild[t] === 1) continue; // handled by extending `allWildSoFar`
      const pt = pj[t] ?? 0;
      if (pt === 0) continue;

      const wildPay = payout(g, wildSymbol, j);
      const weight = allWildSoFar * pt;

      // The wild can only stand in for `t` if it substitutes it and `t` is not a
      // scatter — exactly the condition `evaluateLines` applies to candidate B.
      const substitutable = g.isScatter[t] === 0 && g.matchMask[wildSymbol * n + t] === 1;
      if (!substitutable) {
        expected += weight * wildPay;
        continue;
      }

      // Run for `t`: j wild cells + this one, then however far it continues.
      let reachHere = 1;
      for (let extra = 0; j + 1 + extra <= g.cols; extra++) {
        const runLength = j + 1 + extra;
        const nextReel = j + 1 + extra;
        const best = Math.max(wildPay, payout(g, t, runLength));
        if (nextReel >= g.cols) {
          expected += weight * reachHere * best;
          break;
        }
        const m = match[nextReel]?.[t] ?? 0;
        expected += weight * reachHere * (1 - m) * best;
        reachHere *= m;
        if (reachHere === 0) break;
      }
    }

    allWildSoFar *= wild[j] ?? 0;
    if (allWildSoFar === 0) break;
  }

  return expected;
}

/**
 * The reel-height cases to average over: one per declared height for a megaways
 * grid, or the single fixed height otherwise.
 */
export function heightCases(g: CompiledGame): { rows: number; probability: number }[] {
  const table = g.heights;
  if (!table) return [{ rows: g.rows, probability: 1 }];
  return [...table.rows].map((rows, i) => ({
    rows,
    probability: ((table.upTo[i] ?? 0) - (i > 0 ? (table.upTo[i - 1] ?? 0) : 0)) / table.total,
  }));
}

/* -------------------------------------------------------------------- ways */

/**
 * Ways pays multiply the per-reel hit counts. Reels are independent, so
 *
 *   E[Π_{r<k} h_r · 1{h_k = 0}] = (Π_{r<k} E[h_r]) · P(h_k = 0)
 *
 * because the `h_r = 0` term contributes nothing to `E[h_r · 1{h_r>0}]`. Each
 * reel's hit-count distribution comes from enumerating its stops, so the
 * correlation between rows *within* a reel is handled exactly.
 */
function expectedWaysWin(g: CompiledGame, strips: readonly Int16Array[]): number {
  const n = g.symbolCount;
  let expected = 0;

  for (const target of g.runSymbols) {
    const meanHits: number[] = [];
    const missProb: number[] = [];

    for (const strip of strips) {
      const length = strip.length;
      let mean = 0;
      let miss = 0;

      // Averaged over the reel's height distribution. A fixed grid is the
      // one-entry case, so this is the same arithmetic it always was.
      //
      // Averaging *per reel* is exactly what keeps the decomposition valid: the
      // ways identity needs `E[h_r]` and `P(h_r = 0)` and nothing more, and a
      // reel's height is independent of every other reel's. A mechanic whose
      // shape coupled two columns — cluster pays — could not be folded in this
      // way, which is why it needs ADR-0014's measured method and this does not.
      for (const { rows, probability } of heightCases(g)) {
        let sum = 0;
        let misses = 0;
        for (let stop = 0; stop < length; stop++) {
          let hits = 0;
          for (let row = 0; row < rows; row++) {
            const cell = strip[(stop + row) % length] ?? -1;
            if (cell >= 0 && g.matchMask[cell * n + target] === 1) hits++;
          }
          sum += hits;
          if (hits === 0) misses++;
        }
        mean += probability * (sum / length);
        miss += probability * (misses / length);
      }

      meanHits.push(mean);
      missProb.push(miss);
    }

    let product = 1;
    for (let k = 1; k <= g.cols; k++) {
      product *= meanHits[k - 1] ?? 0;
      if (product === 0) break;
      const coins = payout(g, target, k);
      if (coins === 0) continue;
      const stopsHere = k === g.cols ? 1 : (missProb[k] ?? 0);
      expected += product * stopsHere * coins;
    }
  }

  return expected * g.betPerUnit;
}
