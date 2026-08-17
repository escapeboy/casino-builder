import { enumerateDraw, type OutcomeSpace } from '@slotforge/engine-core';
import {
  buildStrip,
  exactRtp,
  solvePaytable,
  solveLosingWeight,
  type ReelCounts,
} from '@slotforge/math';
import {
  drawOutcomeIds,
  parseGameSpec,
  type GameSpec,
  type Payline,
  type ReelSlotSpec,
} from '@slotforge/spec';
import type { Brief, DrawGameBrief, InstantWinBrief, ReelSlotBrief } from './brief';

/**
 * Turns a brief into a validated `GameSpec`.
 *
 * Everything here is deterministic and derived: paylines from the grid, asset
 * slots from the symbols, initial reel composition from the declared weights.
 * The strips it produces are a *starting point* — the maths stage tunes them to
 * target. Authoring deliberately does not try to guess an RTP.
 */
export function authorSpec(brief: Brief): GameSpec {
  switch (brief.gameType) {
    case 'instant-win':
      return authorCard(brief);
    case 'draw-game':
      return authorDraw(brief);
    case 'reel-slot':
      return authorSlot(brief);
    default:
      return assertNever(brief);
  }
}

function assertNever(value: never): never {
  throw new Error(`no author for brief type: ${JSON.stringify(value)}`);
}

/**
 * A draw game, from a relative paytable shape to a published one.
 *
 * The brief says what the payouts look like *relative to each other*; the scale
 * that lands the declared return is solved here. Nothing is searched — RTP is
 * linear in the payouts because the draw fixes the probabilities.
 */
function authorDraw(brief: DrawGameBrief): GameSpec {
  const shape = new Map(brief.payoutShape.map((p) => [p.outcomeId, p.relative]));
  const unknown = [...shape.keys()].filter((id) => !drawOutcomeIds(brief.draw).includes(id));
  if (unknown.length > 0) {
    throw new Error(
      `"${brief.id}" prices outcomes its draw never produces: ${unknown.join(', ')} ` +
        `(available: ${drawOutcomeIds(brief.draw).join(', ')})`,
    );
  }

  const space = enumerateDraw(brief.draw, shape);
  const multipliers = solveOrTake(brief, space);

  const topX = Math.max(...multipliers.map((m) => m.multiplierX));
  if (topX > brief.math.maxWinCapX) {
    throw new Error(
      `"${brief.id}" solves to a top payout of ${String(topX)}x under a ${String(brief.math.maxWinCapX)}x cap: ` +
        'raise maxWinCapX or flatten the payout shape',
    );
  }

  const spec = {
    specVersion: '1.0.0' as const,
    gameType: 'draw-game' as const,
    id: brief.id,
    name: brief.name,
    bet: { currencyMinorDigits: 2, betPerUnit: brief.bet.betPerUnit },
    draw: brief.draw,
    symbols: brief.symbols.map((s) => ({
      id: s.id,
      name: s.name,
      kind: 'regular' as const,
      tier: s.tier,
      assetSlot: `sym-${s.id.toLowerCase().replace(/_/g, '-')}`,
    })),
    math: {
      defaultRtpConfig: brief.math.rtpConfigId,
      rtpConfigs: [
        {
          id: brief.math.rtpConfigId,
          targetRtpBps: brief.math.targetRtpBps,
          toleranceBps: brief.math.toleranceBps,
          volatility: brief.math.volatility,
          maxWinCapX: brief.math.maxWinCapX,
          payoutStep: brief.math.payoutStep,
          payouts: multipliers.map((m) => ({ outcomeId: m.id, multiplierX: m.multiplierX })),
        },
      ],
    },
    art: {
      ...brief.art,
      assetSlots: [
        ...brief.symbols.map((s) => ({
          id: `sym-${s.id.toLowerCase().replace(/_/g, '-')}`,
          kind: 'symbol' as const,
          width: 256,
          height: 256,
        })),
        { id: 'background', kind: 'background' as const, width: 1280, height: 720 },
        { id: 'reel-frame', kind: 'frame' as const, width: 1024, height: 576 },
        { id: 'ui-panel', kind: 'ui' as const, width: 1280, height: 132 },
        { id: 'ui-logo', kind: 'ui' as const, width: 512, height: 96 },
        { id: 'ui-button-spin', kind: 'ui' as const, width: 160, height: 160 },
      ],
    },
    sound: [
      { id: 'reveal', kind: 'sfx' as const, required: true },
      { id: 'win-small', kind: 'sfx' as const, required: true },
      { id: 'win-big', kind: 'sfx' as const, required: true },
      { id: 'ambient-loop', kind: 'music' as const, required: false },
    ],
    presentation: { directors: ['default'] },
    markets: brief.markets,
  };

  return parseGameSpec(spec);
}

/**
 * Either solves the paytable onto the target, or takes it as published and
 * checks where it actually lands.
 *
 * The two failure messages are the point of the split. A solved table can fail
 * because the target is unreachable at the declared granularity; a fixed table
 * can only fail because the game does not return what the brief claims, and
 * telling an author to "widen the tolerance" would be the wrong advice for
 * that — the number to change is the wheel, not the tolerance.
 */
function solveOrTake(
  brief: DrawGameBrief,
  space: OutcomeSpace,
): readonly { readonly id: string; readonly multiplierX: number }[] {
  const { targetRtpBps, toleranceBps, payoutStep, payoutMode } = brief.math;

  if (payoutMode === 'fixed') {
    const rtp = exactRtp(space, { totalBetMinor: 1, targetRtpBps, toleranceBps });
    if (!rtp.inTolerance) {
      throw new Error(
        `"${brief.id}" declares ${(targetRtpBps / 100).toFixed(2)}% but its published payouts return ` +
          `${(rtp.rtpBps / 100).toFixed(4)}%. With payoutMode "fixed" nothing is scaled, so either the ` +
          'declared target or the game itself has to change.',
      );
    }
    return space.outcomes.map((o) => ({ id: o.id, multiplierX: o.multiplierX }));
  }

  const solved = solvePaytable({ space, targetRtpBps, step: payoutStep });

  // The floor is a property of the space and the step, not of the solver, so a
  // tolerance below it cannot be met by any paytable at all. Saying so here
  // beats shipping a config that only passes because the target happened to
  // land on a lattice point — the next target on the same weights would not.
  if (solved.resolutionBps > toleranceBps) {
    throw new Error(
      `"${brief.id}" asks for +/-${String(toleranceBps)} bps, but one ${String(payoutStep)} step on its ` +
        `rarest paying outcome moves the return by ${solved.resolutionBps.toFixed(2)} bps. Make the payout ` +
        'step finer, make the rare outcome more common, widen the tolerance, or publish the table as ' +
        'payoutMode "fixed".',
    );
  }

  return solved.multipliers;
}

/**
 * A scratch card, from relative prize weights to absolute ones.
 *
 * The brief says how likely the prizes are *relative to each other*; the losing
 * weight that lands the declared return is solved here, so a brief never has to
 * carry arithmetic it would then have to keep consistent by hand.
 */
function authorCard(brief: InstantWinBrief): GameSpec {
  const solved = solveLosingWeight(
    brief.prizes.map((p) => ({ weight: p.weight, multiplierX: p.multiplierX })),
    brief.math.targetRtpBps,
  );
  if (solved.losingWeight < 0) {
    throw new Error(
      `the prizes in "${brief.id}" already pay more than ${(brief.math.targetRtpBps / 100).toFixed(2)}% ` +
        'before any losing card: lower their weights or their multipliers',
    );
  }

  const spec = {
    specVersion: '1.0.0' as const,
    gameType: 'instant-win' as const,
    id: brief.id,
    name: brief.name,
    bet: { currencyMinorDigits: 2, betPerUnit: brief.bet.betPerUnit },
    card: brief.card,
    symbols: brief.symbols.map((s) => ({
      id: s.id,
      name: s.name,
      kind: 'regular' as const,
      tier: s.tier,
      assetSlot: `sym-${s.id.toLowerCase()}`,
    })),
    prizes: [
      { id: 'lose', symbolId: null, multiplierX: 0, weight: 0 },
      ...brief.prizes.map((p) => ({
        id: p.id,
        symbolId: p.symbolId,
        multiplierX: p.multiplierX,
        weight: 0,
      })),
    ],
    math: {
      defaultRtpConfig: brief.math.rtpConfigId,
      rtpConfigs: [
        {
          id: brief.math.rtpConfigId,
          targetRtpBps: brief.math.targetRtpBps,
          toleranceBps: brief.math.toleranceBps,
          volatility: brief.math.volatility,
          maxWinCapX: brief.math.maxWinCapX,
          weightTotal: solved.weightTotal,
          weights: [
            { prizeId: 'lose', weight: solved.losingWeight },
            ...brief.prizes.map((p) => ({ prizeId: p.id, weight: p.weight })),
          ],
        },
      ],
    },
    art: {
      ...brief.art,
      assetSlots: [
        ...brief.symbols.map((s) => ({
          id: `sym-${s.id.toLowerCase()}`,
          kind: 'symbol' as const,
          width: 256,
          height: 256,
        })),
        { id: 'background', kind: 'background' as const, width: 1280, height: 720 },
        { id: 'reel-frame', kind: 'frame' as const, width: 1024, height: 576 },
        { id: 'ui-panel', kind: 'ui' as const, width: 1280, height: 132 },
        { id: 'ui-logo', kind: 'ui' as const, width: 512, height: 96 },
        { id: 'ui-button-spin', kind: 'ui' as const, width: 160, height: 160 },
      ],
    },
    sound: [
      { id: 'reveal', kind: 'sfx' as const, required: true },
      { id: 'win-small', kind: 'sfx' as const, required: true },
      { id: 'win-big', kind: 'sfx' as const, required: true },
      { id: 'ambient-loop', kind: 'music' as const, required: false },
    ],
    presentation: { directors: ['default'] },
    markets: brief.markets,
  };

  return parseGameSpec(spec);
}

function authorSlot(brief: ReelSlotBrief): GameSpec {
  const { grid, math } = brief;

  const symbols = brief.symbols.map((symbol) => ({
    id: symbol.id,
    name: symbol.name,
    kind: symbol.kind,
    tier: symbol.tier,
    assetSlot: `sym-${symbol.id.toLowerCase().replace(/_/g, '-')}`,
    ...(symbol.kind === 'wild'
      ? {
          substitutesFor: brief.symbols.filter((s) => s.kind === 'regular').map((s) => s.id),
        }
      : {}),
  }));

  const paytable = brief.symbols
    .filter((s) => s.payouts && Object.keys(s.payouts).length > 0)
    .map((s) => ({ symbolId: s.id, payouts: s.payouts!, paysOn: s.paysOn }));

  // Paylines are generated only for the mode that has them. A megaways board is
  // ragged — a payline reading row `r` on every reel may point at a row a reel
  // does not have — and a cluster is a region rather than a run. A switch rather
  // than a ternary chain: the chain grew a fourth arm and became a place where a
  // silently-unmatched branch fell through to `ways`.
  const payMode = ((): ReelSlotSpec['payMode'] => {
    switch (brief.payMode.kind) {
      case 'lines':
        return {
          kind: 'lines',
          lines: generatePaylines(grid.rows, grid.cols, brief.payMode.lines),
        };
      case 'megaways':
        return {
          kind: 'megaways',
          betUnits: brief.payMode.betUnits,
          heights: brief.payMode.heights,
        };
      case 'cluster':
        return {
          kind: 'cluster',
          betUnits: brief.payMode.betUnits,
          minCluster: brief.payMode.minCluster,
        };
      case 'ways':
        return { kind: 'ways', betUnits: brief.payMode.betUnits };
    }
  })();

  const baseCounts = initialCounts(brief, 'base');
  const featureCounts = brief.feature ? initialCounts(brief, 'feature') : null;

  const spec = {
    specVersion: '1.0.0' as const,
    gameType: 'reel-slot' as const,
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
    features: {
      ...(brief.cascade ? { cascade: brief.cascade } : {}),
      ...(brief.holdAndSpin ? { holdAndSpin: brief.holdAndSpin } : {}),
      ...(brief.feature
        ? {
            freeSpins: {
              triggerSymbolId: brief.feature.triggerSymbolId,
              awards: brief.feature.awards,
              winMultiplier: brief.feature.winMultiplier,
              useStripSet: 'freeSpin' as const,
              retrigger: brief.feature.retrigger,
            },
          }
        : {}),
    },
    art: {
      ...brief.art,
      assetSlots: [
        ...symbols.map((s) => ({
          id: s.assetSlot,
          kind: 'symbol' as const,
          width: 256,
          height: 256,
        })),
        { id: 'background', kind: 'background' as const, width: 1280, height: 720 },
        { id: 'reel-frame', kind: 'frame' as const, width: 1024, height: 576 },
        { id: 'ui-panel', kind: 'ui' as const, width: 1280, height: 132 },
        { id: 'ui-logo', kind: 'ui' as const, width: 512, height: 96 },
        { id: 'ui-button-spin', kind: 'ui' as const, width: 160, height: 160 },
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
function initialCounts(brief: ReelSlotBrief, set: 'base' | 'feature'): ReelCounts[] {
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
