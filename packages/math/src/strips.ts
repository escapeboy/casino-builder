import type { ReelSlotSpec, RtpConfig } from '@slotforge/spec';

/** Symbol id -> how many cells it occupies on one reel. */
export type ReelCounts = Record<string, number>;

/**
 * Builds a reel strip from symbol counts.
 *
 * Order matters: the visible window is `rows` *consecutive* strip cells, so a
 * clumped strip changes the joint distribution across rows even though the
 * per-symbol frequency is unchanged. Occurrences are therefore spread by
 * fractional rank, with a per-symbol phase offset so equal-count symbols do not
 * stack in the same positions. Fully deterministic — same counts, same strip.
 */
export function buildStrip(counts: ReelCounts): string[] {
  const slots: { symbol: string; key: number }[] = [];
  for (const [symbol, count] of Object.entries(counts)) {
    if (count <= 0) continue;
    const phase = (fnv1a32(symbol) % 1000) / 1000;
    for (let i = 0; i < count; i++) {
      slots.push({ symbol, key: (i + phase) / count });
    }
  }
  slots.sort((a, b) => a.key - b.key || (a.symbol < b.symbol ? -1 : 1));
  return slots.map((s) => s.symbol);
}

function fnv1a32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

export function stripToCounts(strip: readonly string[]): ReelCounts {
  const counts: ReelCounts = {};
  for (const symbol of strip) counts[symbol] = (counts[symbol] ?? 0) + 1;
  return counts;
}

export function countsOf(strips: readonly (readonly string[])[]): ReelCounts[] {
  return strips.map(stripToCounts);
}

export function stripsFrom(counts: readonly ReelCounts[]): string[][] {
  return counts.map(buildStrip);
}

export function totalCells(counts: ReelCounts): number {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

/* --------------------------------------------------------------- tuning knob */

export interface TiltModel {
  /** Symbols the tuner may move cells between (regulars — never scatter or wild). */
  readonly tunable: readonly string[];
  /** Normalised log-value in [-1, 1]: -1 = cheapest symbol, +1 = dearest. */
  readonly value: ReadonlyMap<string, number>;
}

/**
 * Builds the tilt model from the paytable.
 *
 * Scatter and wild counts are held **fixed** during tuning. Scatter frequency
 * is what sets how often the feature triggers, and wild frequency is a large
 * part of how the game *feels*; both are design decisions the RTP tuner has no
 * business quietly rewriting. It moves cells between the regular symbols only.
 */
export function buildTiltModel(spec: ReelSlotSpec): TiltModel {
  const kindOf = new Map(spec.symbols.map((s) => [s.id, s.kind]));
  const tunable: string[] = [];
  const rawValue = new Map<string, number>();

  for (const entry of spec.paytable) {
    if (kindOf.get(entry.symbolId) !== 'regular') continue;
    const top = Math.max(...Object.values(entry.payouts));
    if (top <= 0) continue;
    tunable.push(entry.symbolId);
    rawValue.set(entry.symbolId, top);
  }
  tunable.sort();

  const logs = tunable.map((id) => Math.log(rawValue.get(id) ?? 1));
  const min = Math.min(...logs);
  const max = Math.max(...logs);
  const mid = (min + max) / 2;
  const half = (max - min) / 2 || 1;

  const value = new Map<string, number>(
    tunable.map((id) => [id, (Math.log(rawValue.get(id) ?? 1) - mid) / half]),
  );

  return { tunable, value };
}

/**
 * Re-weights the tunable symbols on every reel by `exp(tilt * value)`, keeping
 * each reel's total cell count exactly as it was.
 *
 * Positive tilt makes dear symbols more common (RTP up), negative makes them
 * rarer (RTP down). Monotone in `tilt`, which is what lets the tuner bisect.
 */
export function applyTilt(
  base: readonly ReelCounts[],
  model: TiltModel,
  tilt: number,
): ReelCounts[] {
  return base.map((reel) => {
    const present = model.tunable.filter((id) => (reel[id] ?? 0) > 0);
    if (present.length === 0) return { ...reel };

    const budget = present.reduce((sum, id) => sum + (reel[id] ?? 0), 0);
    const weights = present.map(
      (id) => (reel[id] ?? 0) * Math.exp(tilt * (model.value.get(id) ?? 0)),
    );
    const allocated = largestRemainder(present, weights, budget);

    const out: ReelCounts = { ...reel };
    for (const id of present) out[id] = allocated.get(id) ?? 1;
    return out;
  });
}

/**
 * Distributes `budget` cells across `keys` in proportion to `weights`, with a
 * floor of 1 per key. Largest-remainder rounding, ties broken by key so the
 * result never depends on iteration order.
 */
export function largestRemainder(
  keys: readonly string[],
  weights: readonly number[],
  budget: number,
): Map<string, number> {
  const out = new Map<string, number>();
  if (keys.length === 0) return out;
  if (budget < keys.length) {
    // Cannot honour the floor; spread what there is, deterministically.
    keys.forEach((key, i) => out.set(key, i < budget ? 1 : 0));
    return out;
  }

  const total = weights.reduce((a, b) => a + b, 0) || 1;
  // Reserve the floor first, then allocate the remainder proportionally.
  const spare = budget - keys.length;
  const exact = weights.map((w) => (w / total) * spare);
  const floors = exact.map(Math.floor);
  let assigned = floors.reduce((a, b) => a + b, 0);

  const order = keys
    .map((key, i) => ({ key, i, frac: (exact[i] ?? 0) - (floors[i] ?? 0) }))
    .sort((a, b) => b.frac - a.frac || (a.key < b.key ? -1 : 1));

  const extra = new Map<string, number>();
  for (const { key } of order) {
    if (assigned >= spare) break;
    extra.set(key, (extra.get(key) ?? 0) + 1);
    assigned++;
  }

  keys.forEach((key, i) => out.set(key, 1 + (floors[i] ?? 0) + (extra.get(key) ?? 0)));
  return out;
}

/* ------------------------------------------------------------ spec rewriting */

/** Returns a copy of `spec` with new strips on one RTP config. Never mutates the input. */
export function withStripArrays(
  spec: ReelSlotSpec,
  rtpConfigId: string,
  baseStrips: readonly (readonly string[])[],
  featureStrips: readonly (readonly string[])[] | null,
): ReelSlotSpec {
  const rtpConfigs = spec.math.rtpConfigs.map((config): RtpConfig => {
    if (config.id !== rtpConfigId) return config;
    return {
      ...config,
      baseStrips: baseStrips.map((s) => [...s]),
      ...(featureStrips && config.freeSpinStrips
        ? { freeSpinStrips: featureStrips.map((s) => [...s]) }
        : {}),
    };
  });
  return { ...spec, math: { ...spec.math, rtpConfigs } };
}

/** Convenience wrapper for callers that hold counts rather than strips. */
export function withStrips(
  spec: ReelSlotSpec,
  rtpConfigId: string,
  baseCounts: readonly ReelCounts[],
  featureCounts: readonly ReelCounts[] | null,
): ReelSlotSpec {
  return withStripArrays(
    spec,
    rtpConfigId,
    stripsFrom(baseCounts),
    featureCounts ? stripsFrom(featureCounts) : null,
  );
}

/**
 * Human-readable diff of two strip sets.
 *
 * Reports cell moves as well as count changes: two strips with identical
 * symbol counts but different ordering are *different games* (the visible
 * window is `rows` consecutive cells), and a diff that called that "no change"
 * is how a 17 bps RTP shift went unexplained during S3.
 */
export function describeStripDelta(
  before: readonly (readonly string[])[],
  after: readonly (readonly string[])[],
): string {
  const counts = describeCountDelta(countsOf(before), countsOf(after));
  if (counts !== '(no change)') return counts;

  let movedCells = 0;
  after.forEach((strip, i) => {
    const prev = before[i] ?? [];
    for (let c = 0; c < strip.length; c++) if (strip[c] !== prev[c]) movedCells++;
  });
  if (movedCells === 0) return '(no change)';
  return `(same counts, ${String(movedCells)} cell(s) reordered)`;
}

/** Human-readable diff of two count sets, e.g. `r0:H1+2,J-2 r3:A+1,Q-1`. */
export function describeCountDelta(
  before: readonly ReelCounts[],
  after: readonly ReelCounts[],
): string {
  const parts: string[] = [];
  after.forEach((reel, i) => {
    const prev = before[i] ?? {};
    const changes = Object.keys({ ...prev, ...reel })
      .sort()
      .map((id) => ({ id, delta: (reel[id] ?? 0) - (prev[id] ?? 0) }))
      .filter((c) => c.delta !== 0)
      .map((c) => `${c.id}${c.delta > 0 ? '+' : ''}${String(c.delta)}`);
    if (changes.length > 0) parts.push(`r${String(i)}:${changes.join(',')}`);
  });
  return parts.length > 0 ? parts.join(' ') : '(no change)';
}
