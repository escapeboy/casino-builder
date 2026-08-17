import type { CompiledCascade } from './cascade';
import type { CompiledHoldAndSpin } from './hold-and-spin';
import {
  betUnits,
  featureStrips as featureStripsFor,
  getRtpConfig,
  paylines,
  totalBetMinor,
  type ReelSlotSpec,
  type RtpConfig,
} from '@slotforge/spec';

/**
 * A reel-slot spec flattened into typed arrays and integer indices.
 *
 * Compilation happens once per (spec, rtpConfig). Everything the hot path
 * touches — strips, paytable, match rules, paylines — is a `TypedArray` keyed
 * by symbol index, so a spin does integer lookups instead of map lookups and
 * string comparisons. The simulator drives this 10^8 times; the scenario player
 * drives it once. Both use the same code, which is what keeps them honest with
 * each other.
 */
export interface CompiledGame {
  readonly spec: ReelSlotSpec;
  readonly rtpConfigId: string;
  readonly config: RtpConfig;

  readonly rows: number;
  readonly cols: number;
  readonly cells: number;

  /** Symbol index -> id, and the inverse. Index order follows `spec.symbols`. */
  readonly symbolIds: readonly string[];
  readonly symbolIndex: ReadonlyMap<string, number>;
  readonly symbolCount: number;

  readonly isWild: Uint8Array;
  readonly isScatter: Uint8Array;
  /** `matchMask[cell * symbolCount + target]` — can `cell` count towards a run of `target`? */
  readonly matchMask: Uint8Array;

  /**
   * `payouts[symbol * payoutStride + count]` — coin multiplier, 0 when that
   * count does not pay.
   *
   * The stride is `cols + 1` for every pay mode that counts symbols along reels.
   * Cluster pays counts *cells*, and a cluster can be larger than the grid is
   * wide, so there the table runs to `cells + 1`. Hardcoding `cols + 1` at the
   * read sites would have silently clamped a fifteen-cell cluster to a
   * five-reel payout — the right shape of number, quietly wrong.
   */
  readonly payoutStride: number;
  readonly payouts: Int32Array;
  readonly paysOnTotal: Uint8Array;
  /** Symbols that can form a left-to-right run (regular + wild, never scatter). */
  readonly runSymbols: Int32Array;
  /** Symbols that pay on total bet from anywhere on the grid. */
  readonly totalPaySymbols: Int32Array;

  readonly baseStrips: readonly Int16Array[];
  readonly featureStrips: readonly Int16Array[];

  readonly payMode: 'lines' | 'ways' | 'megaways' | 'cluster';
  /** Smallest paying connected group, or 0 when the game does not pay clusters. */
  readonly minCluster: number;
  /**
   * Weighted reel-height table for a megaways grid, or null for a fixed one.
   * `rows` is the maximum; a spin fills fewer and leaves the rest empty (-1).
   */
  readonly heights: {
    readonly rows: Int32Array;
    readonly upTo: Int32Array;
    readonly total: number;
  } | null;
  /** `lines[line][col]` = row index. Empty in ways mode. */
  readonly lines: readonly Int8Array[];
  readonly lineIds: readonly string[];

  readonly betPerUnit: number;
  readonly betUnits: number;
  readonly totalBet: number;
  readonly maxWinCapX: number;
  /** Round win ceiling in minor units. */
  readonly maxWin: number;

  readonly feature: CompiledFeature | null;
  /** Non-null when the game cascades. See ADR-0014 for what it costs the maths. */
  readonly cascade: CompiledCascade | null;
  /** Non-null when the game holds and spins. Also forces a measured return. */
  readonly holdAndSpin: CompiledHoldAndSpin | null;
}

export interface CompiledFeature {
  readonly triggerSymbol: number;
  /** `awards[count]` = spins granted for that many trigger symbols. */
  readonly awards: Int32Array;
  readonly minTrigger: number;
  readonly winMultiplier: number;
  readonly retriggerEnabled: boolean;
  readonly retriggerMinCount: number;
  readonly retriggerAwards: Int32Array;
  readonly maxTotalSpins: number;
}

export class CompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompileError';
  }
}

function compileStrips(
  strips: readonly (readonly string[])[],
  symbolIndex: ReadonlyMap<string, number>,
  label: string,
): Int16Array[] {
  return strips.map((strip, reel) =>
    Int16Array.from(
      strip.map((id) => {
        const index = symbolIndex.get(id);
        if (index === undefined) {
          throw new CompileError(`${label} reel ${String(reel)} references unknown symbol "${id}"`);
        }
        return index;
      }),
    ),
  );
}

function compileAwards(awards: Record<string, number>, cols: number): Int32Array {
  const out = new Int32Array(cols + 1);
  for (const [key, spins] of Object.entries(awards)) {
    const count = Number(key);
    if (count >= 0 && count <= cols) out[count] = spins;
  }
  return out;
}

/**
 * Flattens a validated spec. Throws `CompileError` on anything the semantic
 * validator should already have rejected — compilation is not a second
 * validator, it is a tripwire for a spec that reached here unvalidated.
 */
export function compileGame(spec: ReelSlotSpec, rtpConfigId: string): CompiledGame {
  const config = getRtpConfig(spec, rtpConfigId);
  const { rows, cols } = spec.grid;

  const symbolIds = spec.symbols.map((s) => s.id);
  const symbolIndex = new Map(symbolIds.map((id, i) => [id, i]));
  const n = symbolIds.length;

  const isWild = new Uint8Array(n);
  const isScatter = new Uint8Array(n);
  spec.symbols.forEach((symbol, i) => {
    if (symbol.kind === 'wild') isWild[i] = 1;
    if (symbol.kind === 'scatter') isScatter[i] = 1;
  });

  // Identity first: every symbol matches itself. Then wild substitutions.
  const matchMask = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) matchMask[i * n + i] = 1;
  spec.symbols.forEach((symbol, i) => {
    if (symbol.kind !== 'wild') return;
    const targets =
      symbol.substitutesFor ?? spec.symbols.filter((s) => s.kind === 'regular').map((s) => s.id);
    for (const targetId of targets) {
      const target = symbolIndex.get(targetId);
      if (target === undefined) {
        throw new CompileError(`wild "${symbol.id}" substitutes for unknown symbol "${targetId}"`);
      }
      // A wild never stands in for a scatter — that would let it fake a trigger.
      if (isScatter[target] === 1) continue;
      matchMask[i * n + target] = 1;
    }
  });

  const isCluster = spec.payMode.kind === 'cluster';
  const maxCount = isCluster ? rows * cols : cols;
  const payoutStride = maxCount + 1;
  const payouts = new Int32Array(n * payoutStride);
  const paysOnTotal = new Uint8Array(n);
  for (const entry of spec.paytable) {
    const index = symbolIndex.get(entry.symbolId);
    if (index === undefined) {
      throw new CompileError(`paytable references unknown symbol "${entry.symbolId}"`);
    }
    if (entry.paysOn === 'total') paysOnTotal[index] = 1;
    for (const [key, coins] of Object.entries(entry.payouts)) {
      const count = Number(key);
      if (count < 0 || count > maxCount) {
        throw new CompileError(
          `paytable for "${entry.symbolId}" pays at ${key} symbols but the most it can reach is ` +
            `${String(maxCount)} (${isCluster ? 'cells on the grid' : 'reels'})`,
        );
      }
      payouts[index * payoutStride + count] = coins;
    }
  }

  const runSymbols: number[] = [];
  const totalPaySymbols: number[] = [];
  for (let i = 0; i < n; i++) {
    let pays = false;
    for (let c = 0; c <= maxCount; c++) {
      if ((payouts[i * payoutStride + c] ?? 0) > 0) pays = true;
    }
    if (!pays) continue;
    if (paysOnTotal[i] === 1) totalPaySymbols.push(i);
    else if (isScatter[i] === 0) runSymbols.push(i);
  }

  const lines = paylines(spec).map((line) => Int8Array.from(line.positions));
  const lineIds = paylines(spec).map((line) => line.id);

  const feature = spec.features.freeSpins;
  let compiledFeature: CompiledFeature | null = null;
  if (feature) {
    const triggerSymbol = symbolIndex.get(feature.triggerSymbolId);
    if (triggerSymbol === undefined) {
      throw new CompileError(`free spins trigger on unknown symbol "${feature.triggerSymbolId}"`);
    }
    const awards = compileAwards(feature.awards, cols);
    let minTrigger = cols + 1;
    for (let c = 0; c <= cols; c++) {
      if ((awards[c] ?? 0) > 0 && c < minTrigger) minTrigger = c;
    }
    compiledFeature = {
      triggerSymbol,
      awards,
      minTrigger,
      winMultiplier: feature.winMultiplier,
      retriggerEnabled: feature.retrigger.enabled,
      retriggerMinCount: feature.retrigger.minCount,
      retriggerAwards: compileAwards(feature.retrigger.awards, cols),
      maxTotalSpins: feature.retrigger.maxTotalSpins,
    };
  }

  const heightsSpec = spec.payMode.kind === 'megaways' ? spec.payMode.heights : null;
  let compiledHeights: CompiledGame['heights'] = null;
  if (heightsSpec) {
    let running = 0;
    const upTo = new Int32Array(heightsSpec.length);
    const heightRows = new Int32Array(heightsSpec.length);
    heightsSpec.forEach((h, i) => {
      if (h.rows > rows) {
        throw new CompileError(
          `megaways height ${String(h.rows)} exceeds the declared grid of ${String(rows)} rows`,
        );
      }
      running += h.weight;
      upTo[i] = running;
      heightRows[i] = h.rows;
    });
    compiledHeights = { rows: heightRows, upTo, total: running };
  }

  const cascadeSpec = spec.features.cascade;
  const compiledCascade: CompiledCascade | null = cascadeSpec
    ? {
        maxCascades: cascadeSpec.maxCascades,
        ladder: Int32Array.from(cascadeSpec.multiplierLadder),
      }
    : null;

  const holdSpec = spec.features.holdAndSpin;
  let compiledHold: CompiledHoldAndSpin | null = null;
  if (holdSpec) {
    const triggerSymbol = symbolIndex.get(holdSpec.triggerSymbolId);
    if (triggerSymbol === undefined) {
      throw new CompileError(`hold-and-spin locks unknown symbol "${holdSpec.triggerSymbolId}"`);
    }
    let running = 0;
    const values = holdSpec.values.map((v) => {
      running += v.weight;
      return { multiplierX: v.multiplierX, upTo: running };
    });
    compiledHold = {
      triggerSymbol,
      minTrigger: holdSpec.minTrigger,
      respins: holdSpec.respins,
      values,
      weightTotal: running,
    };
  }

  const units = betUnits(spec);
  const totalBet = totalBetMinor(spec);

  return {
    spec,
    rtpConfigId,
    config,
    rows,
    cols,
    cells: rows * cols,
    symbolIds,
    symbolIndex,
    symbolCount: n,
    isWild,
    isScatter,
    matchMask,
    payouts,
    payoutStride,
    paysOnTotal,
    runSymbols: Int32Array.from(runSymbols),
    totalPaySymbols: Int32Array.from(totalPaySymbols),
    baseStrips: compileStrips(config.baseStrips, symbolIndex, 'baseStrips'),
    featureStrips: compileStrips(featureStripsFor(spec, config), symbolIndex, 'featureStrips'),
    payMode: spec.payMode.kind,
    minCluster: spec.payMode.kind === 'cluster' ? spec.payMode.minCluster : 0,
    heights: compiledHeights,
    lines,
    lineIds,
    betPerUnit: spec.bet.betPerUnit,
    betUnits: units,
    totalBet,
    maxWinCapX: config.maxWinCapX,
    maxWin: config.maxWinCapX * totalBet,
    feature: compiledFeature,
    cascade: compiledCascade,
    holdAndSpin: compiledHold,
  };
}
