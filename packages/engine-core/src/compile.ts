import {
  betUnits,
  featureStrips as featureStripsFor,
  getRtpConfig,
  paylines,
  totalBetMinor,
  type GameSpec,
  type RtpConfig,
} from '@slotforge/spec';

/**
 * A `GameSpec` flattened into typed arrays and integer indices.
 *
 * Compilation happens once per (spec, rtpConfig). Everything the hot path
 * touches — strips, paytable, match rules, paylines — is a `TypedArray` keyed
 * by symbol index, so a spin does integer lookups instead of map lookups and
 * string comparisons. The simulator drives this 10^8 times; the scenario player
 * drives it once. Both use the same code, which is what keeps them honest with
 * each other.
 */
export interface CompiledGame {
  readonly spec: GameSpec;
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

  /** `payouts[symbol * (cols + 1) + count]` — coin multiplier, 0 when that count does not pay. */
  readonly payouts: Int32Array;
  readonly paysOnTotal: Uint8Array;
  /** Symbols that can form a left-to-right run (regular + wild, never scatter). */
  readonly runSymbols: Int32Array;
  /** Symbols that pay on total bet from anywhere on the grid. */
  readonly totalPaySymbols: Int32Array;

  readonly baseStrips: readonly Int16Array[];
  readonly featureStrips: readonly Int16Array[];

  readonly payMode: 'lines' | 'ways';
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
export function compileGame(spec: GameSpec, rtpConfigId: string): CompiledGame {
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
      symbol.substitutesFor ??
      spec.symbols.filter((s) => s.kind === 'regular').map((s) => s.id);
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

  const payouts = new Int32Array(n * (cols + 1));
  const paysOnTotal = new Uint8Array(n);
  for (const entry of spec.paytable) {
    const index = symbolIndex.get(entry.symbolId);
    if (index === undefined) {
      throw new CompileError(`paytable references unknown symbol "${entry.symbolId}"`);
    }
    if (entry.paysOn === 'total') paysOnTotal[index] = 1;
    for (const [key, coins] of Object.entries(entry.payouts)) {
      const count = Number(key);
      if (count < 0 || count > cols) {
        throw new CompileError(
          `paytable for "${entry.symbolId}" pays at ${key} symbols but the grid has ${String(cols)} reels`,
        );
      }
      payouts[index * (cols + 1) + count] = coins;
    }
  }

  const runSymbols: number[] = [];
  const totalPaySymbols: number[] = [];
  for (let i = 0; i < n; i++) {
    let pays = false;
    for (let c = 0; c <= cols; c++) {
      if ((payouts[i * (cols + 1) + c] ?? 0) > 0) pays = true;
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
    paysOnTotal,
    runSymbols: Int32Array.from(runSymbols),
    totalPaySymbols: Int32Array.from(totalPaySymbols),
    baseStrips: compileStrips(config.baseStrips, symbolIndex, 'baseStrips'),
    featureStrips: compileStrips(featureStripsFor(spec, config), symbolIndex, 'featureStrips'),
    payMode: spec.payMode.kind,
    lines,
    lineIds,
    betPerUnit: spec.bet.betPerUnit,
    betUnits: units,
    totalBet,
    maxWinCapX: config.maxWinCapX,
    maxWin: config.maxWinCapX * totalBet,
    feature: compiledFeature,
  };
}
