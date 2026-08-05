import { buildStrip, type ReelCounts } from '@slotforge/math';
import { parseGameSpec, type GameSpec, type Payline } from '@slotforge/spec';
import type { Brief } from './brief';

/**
 * Turns a brief into a validated `GameSpec`.
 *
 * Everything here is deterministic and derived: paylines from the grid, asset
 * slots from the symbols, initial reel composition from the declared weights.
 * The strips it produces are a *starting point* — the maths stage tunes them to
 * target. Authoring deliberately does not try to guess an RTP.
 */
export function authorSpec(brief: Brief): GameSpec {
  const { grid, math } = brief;

  const symbols = brief.symbols.map((symbol) => ({
    id: symbol.id,
    name: symbol.name,
    kind: symbol.kind,
    tier: symbol.tier,
    assetSlot: `sym-${symbol.id.toLowerCase().replace(/_/g, '-')}`,
    ...(symbol.kind === 'wild'
      ? {
          substitutesFor: brief.symbols
            .filter((s) => s.kind === 'regular')
            .map((s) => s.id),
        }
      : {}),
  }));

  const paytable = brief.symbols
    .filter((s) => s.payouts && Object.keys(s.payouts).length > 0)
    .map((s) => ({ symbolId: s.id, payouts: s.payouts!, paysOn: s.paysOn }));

  const payMode =
    brief.payMode.kind === 'ways'
      ? { kind: 'ways' as const, betUnits: brief.payMode.betUnits }
      : { kind: 'lines' as const, lines: generatePaylines(grid.rows, grid.cols, brief.payMode.lines) };

  const baseCounts = initialCounts(brief, 'base');
  const featureCounts = brief.feature ? initialCounts(brief, 'feature') : null;

  const spec = {
    specVersion: '1.0.0' as const,
    id: brief.id,
    name: brief.name,
    grid,
    bet: { currencyMinorDigits: 2, betPerUnit: brief.bet.betPerUnit },
    symbols,
    paytable,
    payMode,
    math: {
      defaultRtpConfig: math.rtpConfigId,
      rtpConfigs: [
        {
          id: math.rtpConfigId,
          targetRtpBps: math.targetRtpBps,
          toleranceBps: math.toleranceBps,
          volatility: math.volatility,
          maxWinCapX: math.maxWinCapX,
          baseStrips: baseCounts.map(buildStrip),
          ...(featureCounts ? { freeSpinStrips: featureCounts.map(buildStrip) } : {}),
        },
      ],
    },
    features: brief.feature
      ? {
          freeSpins: {
            triggerSymbolId: brief.feature.triggerSymbolId,
            awards: brief.feature.awards,
            winMultiplier: brief.feature.winMultiplier,
            useStripSet: 'freeSpin' as const,
            retrigger: brief.feature.retrigger,
          },
        }
      : {},
    art: {
      ...brief.art,
      assetSlots: [
        ...symbols.map((s) => ({ id: s.assetSlot, kind: 'symbol' as const, width: 256, height: 256 })),
        { id: 'background', kind: 'background' as const, width: 1280, height: 720 },
        { id: 'reel-frame', kind: 'frame' as const, width: 1024, height: 576 },
      ],
    },
    sound: [
      { id: 'spin-start', kind: 'sfx' as const, required: true },
      { id: 'reel-stop', kind: 'sfx' as const, required: true },
      { id: 'win-small', kind: 'sfx' as const, required: true },
      { id: 'win-big', kind: 'sfx' as const, required: true },
      ...(brief.feature ? [{ id: 'feature-enter', kind: 'sfx' as const, required: true }] : []),
      { id: 'ambient-loop', kind: 'music' as const, required: false },
    ],
    presentation: { directors: ['default'] },
    markets: brief.markets,
  };

  // Round-trips through the validator so authoring can never emit something the
  // rest of the pipeline would reject later, with a worse error message.
  return parseGameSpec(spec);
}

/**
 * Paylines for an arbitrary grid, deterministically.
 *
 * Straight rows first (the ones players read as "lines"), then V and inverted-V,
 * then the remaining zigzags in a fixed order. Generated rather than hand-listed
 * so a 3×4 or 4×6 grid works without anyone writing out its line set.
 */
export function generatePaylines(rows: number, cols: number, count: number): Payline[] {
  const seen = new Set<string>();
  const patterns: number[][] = [];

  const add = (positions: number[]): void => {
    if (positions.length !== cols) return;
    if (positions.some((r) => r < 0 || r >= rows)) return;
    const key = positions.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    patterns.push(positions);
  };

  // 1. Straight rows.
  for (let row = 0; row < rows; row++) add(Array.from({ length: cols }, () => row));

  // 2. V and inverted V between each pair of rows.
  for (let top = 0; top < rows; top++) {
    for (let bottom = 0; bottom < rows; bottom++) {
      if (top === bottom) continue;
      add(Array.from({ length: cols }, (_, c) => (c === 0 || c === cols - 1 ? top : bottom)));
      const mid = Math.floor(cols / 2);
      add(Array.from({ length: cols }, (_, c) => (c === mid ? bottom : top)));
    }
  }

  // 3. Alternating zigzags.
  for (let a = 0; a < rows; a++) {
    for (let b = 0; b < rows; b++) {
      if (a === b) continue;
      add(Array.from({ length: cols }, (_, c) => (c % 2 === 0 ? a : b)));
    }
  }

  // 4. Anything else, in a fixed enumeration order, until we have enough.
  for (let n = 0; patterns.length < count && n < rows ** cols; n++) {
    const positions: number[] = [];
    let value = n;
    for (let c = 0; c < cols; c++) {
      positions.push(value % rows);
      value = Math.floor(value / rows);
    }
    add(positions);
  }

  return patterns.slice(0, count).map((positions, i) => ({ id: `L${String(i + 1)}`, positions }));
}

/**
 * Initial reel composition from the brief's weights.
 *
 * Only a starting point: the maths stage moves these to hit the RTP target. What
 * matters here is that every symbol is *reachable* — a scatter absent from
 * enough reels makes the feature unreachable, which the S1 semantic rules would
 * reject before the tuner ever ran.
 */
function initialCounts(brief: Brief, set: 'base' | 'feature'): ReelCounts[] {
  const { cols } = brief.grid;
  const length = brief.math.stripLength;

  return Array.from({ length: cols }, (_, reel) => {
    const present = brief.symbols.filter((s) => !s.reels || s.reels.includes(reel));
    const counts: ReelCounts = {};

    // Special symbols get fixed, deliberate counts rather than weight-derived
    // ones: scatter frequency sets how often the feature triggers, and the tuner
    // holds both scatter and wild fixed on purpose.
    let remaining = length;
    for (const symbol of present) {
      if (symbol.kind === 'scatter') {
        const count = Math.max(1, Math.round(length * (set === 'feature' ? 0.02 : 0.02)));
        counts[symbol.id] = count;
        remaining -= count;
      } else if (symbol.kind === 'wild') {
        const count = Math.max(1, Math.round(length * 0.04));
        counts[symbol.id] = count;
        remaining -= count;
      }
    }

    const regulars = present.filter((s) => s.kind === 'regular');
    // Feature strips lean richer: that is what makes a feature feel different.
    const weightOf = (weight: number, tier: string): number =>
      set === 'feature' && tier === 'high' ? weight * 1.6 : weight;
    const totalWeight = regulars.reduce((sum, s) => sum + weightOf(s.weight, s.tier), 0) || 1;

    let assigned = 0;
    regulars.forEach((symbol, index) => {
      const share = weightOf(symbol.weight, symbol.tier) / totalWeight;
      const count =
        index === regulars.length - 1
          ? Math.max(1, remaining - assigned)
          : Math.max(1, Math.round(remaining * share));
      counts[symbol.id] = count;
      assigned += count;
    });

    return counts;
  });
}
