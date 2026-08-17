export interface PackInput {
  readonly id: string;
  readonly width: number;
  readonly height: number;
}

export interface PackedRect extends PackInput {
  readonly x: number;
  readonly y: number;
}

export interface PackResult {
  readonly width: number;
  readonly height: number;
  readonly placed: readonly PackedRect[];
  /** Anything that did not fit. Non-empty means the sheet was too small. */
  readonly rejected: readonly PackInput[];
  /** Fraction of sheet area covered by placed rectangles. */
  readonly used: number;
}

interface FreeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * MaxRects bin packing, best-short-side-fit.
 *
 * The free area is kept as a list of maximal rectangles; placing a sprite splits
 * every free rect it overlaps and then prunes any rect contained in another.
 * That pruning is the whole algorithm — without it the list degenerates into
 * thousands of slivers and packing quality collapses.
 *
 * Deterministic: inputs are sorted by area before placement, so the same set of
 * sprites always produces the same sheet. A packer that depended on input order
 * would make every rebuild produce a different texture and break the S6 visual
 * baselines for no reason.
 */
export function packMaxRects(
  inputs: readonly PackInput[],
  width: number,
  height: number,
): PackResult {
  const sorted = [...inputs].sort(
    (a, b) => b.width * b.height - a.width * a.height || (a.id < b.id ? -1 : 1),
  );

  const free: FreeRect[] = [{ x: 0, y: 0, width, height }];
  const placed: PackedRect[] = [];
  const rejected: PackInput[] = [];

  for (const input of sorted) {
    const spot = findBestSpot(free, input);
    if (!spot) {
      rejected.push(input);
      continue;
    }

    placed.push({ ...input, x: spot.x, y: spot.y });
    const used: FreeRect = { x: spot.x, y: spot.y, width: input.width, height: input.height };

    for (let i = free.length - 1; i >= 0; i--) {
      const rect = free[i];
      if (!rect || !intersects(rect, used)) continue;
      free.splice(i, 1, ...split(rect, used));
    }
    prune(free);
  }

  const area = placed.reduce((sum, r) => sum + r.width * r.height, 0);
  return { width, height, placed, rejected, used: area / (width * height) };
}

function findBestSpot(
  free: readonly FreeRect[],
  input: PackInput,
): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bestShort = Number.POSITIVE_INFINITY;
  let bestLong = Number.POSITIVE_INFINITY;

  for (const rect of free) {
    if (rect.width < input.width || rect.height < input.height) continue;
    const leftoverH = rect.width - input.width;
    const leftoverV = rect.height - input.height;
    const short = Math.min(leftoverH, leftoverV);
    const long = Math.max(leftoverH, leftoverV);
    // Ties broken by position so the result cannot depend on list order.
    if (
      short < bestShort ||
      (short === bestShort && long < bestLong) ||
      (short === bestShort &&
        long === bestLong &&
        best !== null &&
        (rect.y < best.y || (rect.y === best.y && rect.x < best.x)))
    ) {
      best = { x: rect.x, y: rect.y };
      bestShort = short;
      bestLong = long;
    }
  }
  return best;
}

function intersects(a: FreeRect, b: FreeRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function split(rect: FreeRect, used: FreeRect): FreeRect[] {
  const out: FreeRect[] = [];
  if (used.x > rect.x)
    out.push({ x: rect.x, y: rect.y, width: used.x - rect.x, height: rect.height });
  if (used.x + used.width < rect.x + rect.width) {
    const x = used.x + used.width;
    out.push({ x, y: rect.y, width: rect.x + rect.width - x, height: rect.height });
  }
  if (used.y > rect.y)
    out.push({ x: rect.x, y: rect.y, width: rect.width, height: used.y - rect.y });
  if (used.y + used.height < rect.y + rect.height) {
    const y = used.y + used.height;
    out.push({ x: rect.x, y, width: rect.width, height: rect.y + rect.height - y });
  }
  return out.filter((r) => r.width > 0 && r.height > 0);
}

/** Drops any free rect wholly contained in another — the step that keeps this working. */
function prune(free: FreeRect[]): void {
  for (let i = free.length - 1; i >= 0; i--) {
    const a = free[i];
    if (!a) continue;
    for (let j = 0; j < free.length; j++) {
      if (i === j) continue;
      const b = free[j];
      if (!b) continue;
      if (
        a.x >= b.x &&
        a.y >= b.y &&
        a.x + a.width <= b.x + b.width &&
        a.y + a.height <= b.y + b.height
      ) {
        free.splice(i, 1);
        break;
      }
    }
  }
}

/**
 * Smallest power-of-two square sheet that fits everything.
 *
 * Power-of-two because some GPUs still fall back to slow paths otherwise, and
 * square because it keeps the search one-dimensional. Returns null when even the
 * largest allowed sheet cannot hold the set, which the caller must treat as a
 * failure rather than silently dropping sprites.
 */
export function packIntoSmallestSheet(
  inputs: readonly PackInput[],
  maxSize = 4096,
): PackResult | null {
  for (let size = 256; size <= maxSize; size *= 2) {
    const result = packMaxRects(inputs, size, size);
    if (result.rejected.length === 0) return result;
  }
  return null;
}
