import type { CompiledGame } from './compile';
import type { WinRecord } from './evaluate';

/**
 * Cascading wins.
 *
 * The mechanic is: whatever paid is removed, what is above it drops into the
 * gap, and the gap at the top refills. The only question with any design weight
 * in it is *where the refill comes from*, and this implementation takes it from
 * further up the same strip rather than from a fresh random draw.
 *
 * That single choice is what keeps the round a function of its seed. A cascade
 * consumes no randomness at all — the reel's cursor simply walks up the strip
 * it already landed on — so pools, replay, provenance and the golden corpus
 * need no special case for a cascading game. The cost is paid entirely on the
 * maths side: the second cascade's grid depends on the *whole* first grid, so
 * the per-column factorisation is gone and the return has to be measured
 * (ADR-0014). That is a good trade, because a measured return is a documented
 * inconvenience while a non-reproducible round would be a broken invariant.
 */
export interface CompiledCascade {
  readonly maxCascades: number;
  /** Win multiplier per cascade; the last entry repeats for every cascade past it. */
  readonly ladder: Int32Array;
}

/** The multiplier for a given cascade, with the ladder's last rung repeating. */
export function cascadeMultiplier(cascade: CompiledCascade, cascadeNumber: number): number {
  const index = Math.min(cascadeNumber - 1, cascade.ladder.length - 1);
  return cascade.ladder[Math.max(0, index)] ?? 1;
}

/**
 * Which cells the recorded wins actually paid on.
 *
 * Derived from the win records rather than carried on them, so `WinRecord` — and
 * with it the contract, the golden corpus and every existing consumer — stays
 * exactly as it was. The three win kinds occupy different cells and each is
 * reconstructed from what its record already states:
 *
 * - a **line** win pays the first `count` cells along its payline;
 * - a **ways** win pays every matching cell in the first `count` reels;
 * - a **scatter** win pays every matching cell anywhere on the grid.
 *
 * Wilds are included, because a wild that stood in for the paying symbol is part
 * of the winning combination the player just watched.
 */
export function winningCells(
  g: CompiledGame,
  grid: Int16Array,
  wins: readonly WinRecord[],
): Uint8Array {
  const mask = new Uint8Array(g.cells);
  const n = g.symbolCount;

  for (const win of wins) {
    const target = g.symbolIndex.get(win.symbolId);
    if (target === undefined) continue;

    if (win.kind === 'line') {
      const lineIndex = g.lineIds.indexOf(win.id);
      const line = lineIndex >= 0 ? g.lines[lineIndex] : undefined;
      if (!line) continue;
      for (let col = 0; col < win.count && col < g.cols; col++) {
        const row = line[col] ?? 0;
        mask[col * g.rows + row] = 1;
      }
      continue;
    }

    const lastReel = win.kind === 'scatter' ? g.cols : Math.min(win.count, g.cols);
    for (let col = 0; col < lastReel; col++) {
      for (let row = 0; row < g.rows; row++) {
        const cell = grid[col * g.rows + row] ?? -1;
        if (cell >= 0 && g.matchMask[cell * n + target] === 1) mask[col * g.rows + row] = 1;
      }
    }
  }

  return mask;
}

/**
 * Applies one cascade in place: clears the masked cells, drops what is above
 * them, and refills from the strip.
 *
 * `cursors` carries each reel's position in its strip and is walked *backwards*
 * — upwards, in reel terms — so the symbols that fall in are the ones that were
 * always sitting above the window. The wrap is modular, so a long chain cannot
 * run off the end of a strip; `maxCascades` is what stops it lapping.
 *
 * Returns the cleared positions in `[col, row]` order for the scenario step,
 * because a renderer that had to work out for itself which symbols vanished
 * could get it wrong in a way nothing downstream would catch.
 */
export function applyCascade(
  g: CompiledGame,
  strips: readonly Int16Array[],
  grid: Int16Array,
  mask: Uint8Array,
  cursors: Int32Array,
): [number, number][] {
  const cleared: [number, number][] = [];
  const survivors: number[] = [];

  for (let col = 0; col < g.cols; col++) {
    const strip = strips[col];
    if (!strip) continue;
    const length = strip.length;
    const base = col * g.rows;

    survivors.length = 0;
    for (let row = 0; row < g.rows; row++) {
      if (mask[base + row] === 1) cleared.push([col, row]);
      else survivors.push(grid[base + row] ?? 0);
    }

    const gaps = g.rows - survivors.length;
    if (gaps === 0) continue;

    // The new block enters at the top. Filling it bottom-first means the symbol
    // nearest the survivors is the one that was immediately above the window,
    // which is what a player watching the reel drop would expect to see.
    for (let i = gaps - 1; i >= 0; i--) {
      let cursor = cursors[col] ?? 0;
      cursor = (cursor - 1 + length) % length;
      cursors[col] = cursor;
      grid[base + i] = strip[cursor] ?? 0;
    }
    for (let i = 0; i < survivors.length; i++) {
      grid[base + gaps + i] = survivors[i] ?? 0;
    }
  }

  return cleared;
}

/** True when any cell is marked — i.e. there is something to cascade. */
export function hasClearedCells(mask: Uint8Array): boolean {
  return mask.some((v) => v === 1);
}
