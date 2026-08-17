import type { CompiledGame } from '@slotforge/engine-core';
import { heightCases } from './lines';

/**
 * Per-reel probability that a given payline cell shows each symbol.
 *
 * Stops are uniform over the strip and a payline takes exactly one cell per
 * reel, so the marginal is simply the symbol's frequency on that reel —
 * the same whichever row the line uses.
 *
 * `marginals[reel][symbol]`.
 */
export function symbolMarginals(g: CompiledGame, strips: readonly Int16Array[]): Float64Array[] {
  return strips.map((strip) => {
    const p = new Float64Array(g.symbolCount);
    for (const symbol of strip) p[symbol] = (p[symbol] ?? 0) + 1;
    for (let s = 0; s < g.symbolCount; s++) p[s] = (p[s] ?? 0) / strip.length;
    return p;
  });
}

/**
 * `match[reel][target]` — probability that reel `reel`'s payline cell counts
 * towards a run of `target`, i.e. it is `target` itself or a wild that
 * substitutes for it.
 */
export function matchProbabilities(
  g: CompiledGame,
  marginals: readonly Float64Array[],
): Float64Array[] {
  const n = g.symbolCount;
  return marginals.map((p) => {
    const m = new Float64Array(n);
    for (let target = 0; target < n; target++) {
      let total = 0;
      for (let cell = 0; cell < n; cell++) {
        if (g.matchMask[cell * n + target] === 1) total += p[cell] ?? 0;
      }
      m[target] = total;
    }
    return m;
  });
}

/** Probability that a reel's payline cell is a wild. */
export function wildProbabilities(
  g: CompiledGame,
  marginals: readonly Float64Array[],
): Float64Array {
  const out = new Float64Array(marginals.length);
  marginals.forEach((p, reel) => {
    let total = 0;
    for (let s = 0; s < g.symbolCount; s++) if (g.isWild[s] === 1) total += p[s] ?? 0;
    out[reel] = total;
  });
  return out;
}

/**
 * Distribution of how many times `symbol` appears in one reel's **visible
 * window**, obtained by enumerating every stop.
 *
 * This is why the count cannot be modelled as independent draws: the window is
 * `rows` *consecutive* strip cells, so occurrences within a reel are correlated.
 * Enumerating all `L` stops sidesteps the correlation entirely rather than
 * approximating around it.
 *
 * Returns `dist[count]` for count in `0..rows`.
 */
export function windowCountDistribution(
  strip: Int16Array,
  rows: number,
  symbol: number,
): Float64Array {
  const dist = new Float64Array(rows + 1);
  const length = strip.length;
  for (let stop = 0; stop < length; stop++) {
    let count = 0;
    for (let row = 0; row < rows; row++) {
      if (strip[(stop + row) % length] === symbol) count++;
    }
    dist[count] = (dist[count] ?? 0) + 1;
  }
  for (let c = 0; c <= rows; c++) dist[c] = (dist[c] ?? 0) / length;
  return dist;
}

/**
 * Distribution of the total count of `symbol` across the whole grid.
 *
 * Reels are independent (independent stops), so the grid-wide distribution is
 * the convolution of the per-reel window distributions. Exact.
 */
export function gridCountDistribution(
  g: CompiledGame,
  strips: readonly Int16Array[],
  symbol: number,
): Float64Array {
  let dist = new Float64Array(1);
  dist[0] = 1;

  for (const strip of strips) {
    // One reel's count distribution, averaged over its height cases. A fixed
    // grid has a single case, so this is unchanged arithmetic for every game
    // that is not megaways — and the convolution still runs over `g.rows`,
    // which is the *maximum* height and therefore a safe upper bound.
    const reelDist = new Float64Array(g.rows + 1);
    for (const { rows, probability } of heightCases(g)) {
      const atHeight = windowCountDistribution(strip, rows, symbol);
      for (let b = 0; b <= rows; b++) {
        reelDist[b] = (reelDist[b] ?? 0) + probability * (atHeight[b] ?? 0);
      }
    }

    const next = new Float64Array(dist.length + g.rows);
    for (let a = 0; a < dist.length; a++) {
      const pa = dist[a] ?? 0;
      if (pa === 0) continue;
      for (let b = 0; b <= g.rows; b++) {
        const pb = reelDist[b] ?? 0;
        if (pb === 0) continue;
        next[a + b] = (next[a + b] ?? 0) + pa * pb;
      }
    }
    dist = next;
  }
  return dist;
}
