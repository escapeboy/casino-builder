import { betUnits, drawOutcomeIds, featureStrips } from './accessors';
import { payoutCounts } from './primitives';
import type { DrawGameSpec, GameSpec, InstantWinSpec, ReelSlotSpec } from './schema';

/**
 * A localized validation problem. `path` mirrors the shape of the spec so a
 * caller — including the S8 self-healing loop — can point at the exact node
 * that has to change.
 */
export interface SpecIssue {
  readonly code: string;
  readonly path: readonly (string | number)[];
  readonly message: string;
}

/**
 * Semantic rules are registered rather than inlined so the S1 gate can assert
 * that every implemented rule has at least one negative test. A rule that
 * nobody tries to break is a rule nobody knows works.
 */
export interface SemanticRule {
  readonly code: SemanticRuleCode;
  readonly description: string;
  check(spec: ReelSlotSpec): SpecIssue[];
}

export type SemanticRuleCode =
  | 'PRIZE_SYMBOL_MISSING'
  | 'PRIZE_WEIGHTS_INCOMPLETE'
  | 'PRIZE_WEIGHT_TOTAL_MISMATCH'
  | 'PRIZE_EXCEEDS_MAX_WIN_CAP'
  | 'CARD_SYMBOLS_INSUFFICIENT'
  | 'INSTANT_WIN_DEFAULT_CONFIG_MISSING'
  | 'DRAW_PAYOUTS_INCOMPLETE'
  | 'DRAW_PAYOUT_UNKNOWN_OUTCOME'
  | 'DRAW_PAYOUT_EXCEEDS_MAX_WIN_CAP'
  | 'DRAW_PAYS_NOTHING'
  | 'DRAW_PAYOUT_OFF_STEP'
  | 'DRAW_PAYTABLE_NOT_MONOTONIC'
  | 'DRAW_SEGMENT_ID_DUPLICATE'
  | 'DRAW_KENO_PICKS_EXCEED_POPULATION'
  | 'DRAW_WHEEL_SEGMENT_ART_MISSING'
  | 'DRAW_ROULETTE_BET_ALWAYS_WINS'
  | 'DRAW_ROULETTE_POCKET_OFF_WHEEL'
  | 'DRAW_ROULETTE_POCKET_REPEATED'
  | 'DRAW_BINGO_CELL_OFF_CARD'
  | 'DRAW_BINGO_CARD_NOT_RECTANGULAR'
  | 'DRAW_BINGO_PRECEDENCE_INVERTED'
  | 'DRAW_GAME_DEFAULT_CONFIG_MISSING'
  | 'SYMBOL_ID_DUPLICATE'
  | 'SYMBOL_ASSET_SLOT_MISSING'
  | 'ASSET_SLOT_DUPLICATE'
  | 'WILD_SUBSTITUTES_UNKNOWN_SYMBOL'
  | 'PAYTABLE_UNKNOWN_SYMBOL'
  | 'PAYTABLE_DUPLICATE_SYMBOL'
  | 'PAYTABLE_MISSING_FOR_SYMBOL'
  | 'PAYTABLE_COUNT_EXCEEDS_REELS'
  | 'LINE_ID_DUPLICATE'
  | 'LINE_LENGTH_MISMATCH'
  | 'LINE_ROW_OUT_OF_BOUNDS'
  | 'RTP_CONFIG_ID_DUPLICATE'
  | 'DEFAULT_RTP_CONFIG_UNKNOWN'
  | 'STRIP_REEL_COUNT_MISMATCH'
  | 'STRIP_UNKNOWN_SYMBOL'
  | 'FREESPIN_STRIP_REEL_COUNT_MISMATCH'
  | 'FREESPIN_STRIPS_MISSING'
  | 'FEATURE_TRIGGER_UNKNOWN_SYMBOL'
  | 'FEATURE_TRIGGER_NOT_SCATTER'
  | 'FEATURE_TRIGGER_UNREACHABLE'
  | 'FEATURE_RETRIGGER_UNREACHABLE'
  | 'FEATURE_RETRIGGER_CAP_TOO_LOW'
  | 'MARKET_ID_DUPLICATE'
  | 'MARKET_RTP_CONFIG_UNKNOWN'
  | 'MARKET_DIRECTOR_UNKNOWN'
  | 'SOUND_SLOT_DUPLICATE'
  | 'MAX_WIN_CAP_BELOW_TOP_PAY'
  | 'MEGAWAYS_HEIGHT_EXCEEDS_GRID';

/* ------------------------------------------------------------------ helpers */

function duplicates<T>(items: readonly T[], key: (item: T) => string): Map<string, number[]> {
  const seen = new Map<string, number[]>();
  items.forEach((item, index) => {
    const k = key(item);
    const at = seen.get(k);
    if (at) at.push(index);
    else seen.set(k, [index]);
  });
  return new Map([...seen].filter(([, at]) => at.length > 1));
}

function reelsContaining(strips: readonly (readonly string[])[], symbolId: string): number {
  return strips.filter((strip) => strip.includes(symbolId)).length;
}

function minCountKey(awards: Record<string, number>): number | undefined {
  const counts = payoutCounts(awards);
  return counts[0];
}

/* -------------------------------------------------------------------- rules */

const rule = (
  code: SemanticRuleCode,
  description: string,
  check: (spec: ReelSlotSpec) => SpecIssue[],
): SemanticRule => ({ code, description, check });

export const SEMANTIC_RULES: readonly SemanticRule[] = [
  rule('SYMBOL_ID_DUPLICATE', 'Every symbol id appears at most once.', (spec) =>
    [...duplicates(spec.symbols, (s) => s.id)].flatMap(([id, at]) =>
      at.slice(1).map((index) => ({
        code: 'SYMBOL_ID_DUPLICATE',
        path: ['symbols', index, 'id'],
        message: `duplicate symbol id "${id}" (first declared at symbols[${String(at[0])}])`,
      })),
    ),
  ),

  rule('SYMBOL_ASSET_SLOT_MISSING', 'Every symbol points at a declared art asset slot.', (spec) => {
    const slots = new Set(spec.art.assetSlots.map((s) => s.id));
    return spec.symbols
      .map((symbol, index) => ({ symbol, index }))
      .filter(({ symbol }) => !slots.has(symbol.assetSlot))
      .map(({ symbol, index }) => ({
        code: 'SYMBOL_ASSET_SLOT_MISSING',
        path: ['symbols', index, 'assetSlot'],
        message: `symbol "${symbol.id}" references asset slot "${symbol.assetSlot}", which is not declared in art.assetSlots`,
      }));
  }),

  rule('ASSET_SLOT_DUPLICATE', 'Every art asset slot id appears at most once.', (spec) =>
    [...duplicates(spec.art.assetSlots, (s) => s.id)].flatMap(([id, at]) =>
      at.slice(1).map((index) => ({
        code: 'ASSET_SLOT_DUPLICATE',
        path: ['art', 'assetSlots', index, 'id'],
        message: `duplicate asset slot id "${id}"`,
      })),
    ),
  ),

  rule(
    'WILD_SUBSTITUTES_UNKNOWN_SYMBOL',
    'A wild only substitutes for symbols that exist.',
    (spec) => {
      const known = new Set(spec.symbols.map((s) => s.id));
      return spec.symbols.flatMap((symbol, index) =>
        (symbol.substitutesFor ?? [])
          .map((target, ti) => ({ target, ti }))
          .filter(({ target }) => !known.has(target))
          .map(({ target, ti }) => ({
            code: 'WILD_SUBSTITUTES_UNKNOWN_SYMBOL',
            path: ['symbols', index, 'substitutesFor', ti],
            message: `symbol "${symbol.id}" substitutes for unknown symbol "${target}"`,
          })),
      );
    },
  ),

  rule('PAYTABLE_UNKNOWN_SYMBOL', 'Every paytable entry names a declared symbol.', (spec) => {
    const known = new Set(spec.symbols.map((s) => s.id));
    return spec.paytable
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => !known.has(entry.symbolId))
      .map(({ entry, index }) => ({
        code: 'PAYTABLE_UNKNOWN_SYMBOL',
        path: ['paytable', index, 'symbolId'],
        message: `paytable entry for unknown symbol "${entry.symbolId}"`,
      }));
  }),

  rule('PAYTABLE_DUPLICATE_SYMBOL', 'A symbol has at most one paytable entry.', (spec) =>
    [...duplicates(spec.paytable, (e) => e.symbolId)].flatMap(([id, at]) =>
      at.slice(1).map((index) => ({
        code: 'PAYTABLE_DUPLICATE_SYMBOL',
        path: ['paytable', index, 'symbolId'],
        message: `duplicate paytable entry for symbol "${id}"`,
      })),
    ),
  ),

  rule(
    'PAYTABLE_MISSING_FOR_SYMBOL',
    'Every regular and scatter symbol has a paytable entry.',
    (spec) => {
      const paying = new Set(spec.paytable.map((e) => e.symbolId));
      return spec.symbols
        .map((symbol, index) => ({ symbol, index }))
        .filter(({ symbol }) => symbol.kind !== 'wild' && !paying.has(symbol.id))
        .map(({ symbol, index }) => ({
          code: 'PAYTABLE_MISSING_FOR_SYMBOL',
          path: ['symbols', index, 'id'],
          message: `symbol "${symbol.id}" (${symbol.kind}) has no paytable entry`,
        }));
    },
  ),

  rule(
    'PAYTABLE_COUNT_EXCEEDS_REELS',
    'No paytable entry pays for more symbols than the grid can show.',
    (spec) => {
      // Cluster pays counts *cells*, not reels, and a cluster can be larger
      // than the grid is wide — so the ceiling is the whole grid there. Reusing
      // the reel count would have rejected every legitimate cluster paytable.
      const ceiling =
        spec.payMode.kind === 'cluster' ? spec.grid.rows * spec.grid.cols : spec.grid.cols;
      return spec.paytable.flatMap((entry, index) =>
        payoutCounts(entry.payouts)
          .filter((count) => count > ceiling)
          .map((count) => ({
            code: 'PAYTABLE_COUNT_EXCEEDS_REELS',
            path: ['paytable', index, 'payouts', String(count)],
            message:
              `"${entry.symbolId}" pays for ${String(count)} symbols but the most reachable is ` +
              `${String(ceiling)}`,
          })),
      );
    },
  ),

  rule('LINE_ID_DUPLICATE', 'Every payline id appears at most once.', (spec) => {
    if (spec.payMode.kind !== 'lines') return [];
    return [...duplicates(spec.payMode.lines, (l) => l.id)].flatMap(([id, at]) =>
      at.slice(1).map((index) => ({
        code: 'LINE_ID_DUPLICATE',
        path: ['payMode', 'lines', index, 'id'],
        message: `duplicate payline id "${id}"`,
      })),
    );
  }),

  rule('LINE_LENGTH_MISMATCH', 'Every payline covers exactly one cell per reel.', (spec) => {
    if (spec.payMode.kind !== 'lines') return [];
    return spec.payMode.lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.positions.length !== spec.grid.cols)
      .map(({ line, index }) => ({
        code: 'LINE_LENGTH_MISMATCH',
        path: ['payMode', 'lines', index, 'positions'],
        message: `payline "${line.id}" has ${String(line.positions.length)} positions but the grid has ${String(spec.grid.cols)} reels`,
      }));
  }),

  rule('LINE_ROW_OUT_OF_BOUNDS', 'Every payline cell is inside the grid.', (spec) => {
    if (spec.payMode.kind !== 'lines') return [];
    return spec.payMode.lines.flatMap((line, index) =>
      line.positions
        .map((row, col) => ({ row, col }))
        .filter(({ row }) => row >= spec.grid.rows)
        .map(({ row, col }) => ({
          code: 'LINE_ROW_OUT_OF_BOUNDS',
          path: ['payMode', 'lines', index, 'positions', col],
          message: `payline "${line.id}" reel ${String(col)} points at row ${String(row)}, but the grid has ${String(spec.grid.rows)} rows (0-${String(spec.grid.rows - 1)})`,
        })),
    );
  }),

  rule('RTP_CONFIG_ID_DUPLICATE', 'Every RTP config id appears at most once.', (spec) =>
    [...duplicates(spec.math.rtpConfigs, (c) => c.id)].flatMap(([id, at]) =>
      at.slice(1).map((index) => ({
        code: 'RTP_CONFIG_ID_DUPLICATE',
        path: ['math', 'rtpConfigs', index, 'id'],
        message: `duplicate RTP config id "${id}"`,
      })),
    ),
  ),

  rule('DEFAULT_RTP_CONFIG_UNKNOWN', 'The default RTP config exists.', (spec) => {
    const ids = new Set(spec.math.rtpConfigs.map((c) => c.id));
    if (ids.has(spec.math.defaultRtpConfig)) return [];
    return [
      {
        code: 'DEFAULT_RTP_CONFIG_UNKNOWN',
        path: ['math', 'defaultRtpConfig'],
        message: `default RTP config "${spec.math.defaultRtpConfig}" is not one of: ${[...ids].join(', ')}`,
      },
    ];
  }),

  rule('STRIP_REEL_COUNT_MISMATCH', 'Every base strip set has one strip per reel.', (spec) =>
    spec.math.rtpConfigs
      .map((config, index) => ({ config, index }))
      .filter(({ config }) => config.baseStrips.length !== spec.grid.cols)
      .map(({ config, index }) => ({
        code: 'STRIP_REEL_COUNT_MISMATCH',
        path: ['math', 'rtpConfigs', index, 'baseStrips'],
        message: `RTP config "${config.id}" has ${String(config.baseStrips.length)} base strips but the grid has ${String(spec.grid.cols)} reels`,
      })),
  ),

  rule('STRIP_UNKNOWN_SYMBOL', 'Every symbol on every strip is declared.', (spec) => {
    const known = new Set(spec.symbols.map((s) => s.id));
    return spec.math.rtpConfigs.flatMap((config, ci) => {
      const sets: [string, readonly (readonly string[])[]][] = [['baseStrips', config.baseStrips]];
      if (config.freeSpinStrips) sets.push(['freeSpinStrips', config.freeSpinStrips]);
      return sets.flatMap(([setName, strips]) =>
        strips.flatMap((strip, reel) =>
          strip
            .map((symbolId, pos) => ({ symbolId, pos }))
            .filter(({ symbolId }) => !known.has(symbolId))
            .map(({ symbolId, pos }) => ({
              code: 'STRIP_UNKNOWN_SYMBOL',
              path: ['math', 'rtpConfigs', ci, setName, reel, pos],
              message: `RTP config "${config.id}" ${setName} reel ${String(reel)} contains undeclared symbol "${symbolId}"`,
            })),
        ),
      );
    });
  }),

  rule(
    'FREESPIN_STRIP_REEL_COUNT_MISMATCH',
    'Every free-spin strip set has one strip per reel.',
    (spec) =>
      spec.math.rtpConfigs
        .map((config, index) => ({ config, index }))
        .filter(({ config }) => config.freeSpinStrips !== undefined)
        .filter(({ config }) => config.freeSpinStrips?.length !== spec.grid.cols)
        .map(({ config, index }) => ({
          code: 'FREESPIN_STRIP_REEL_COUNT_MISMATCH',
          path: ['math', 'rtpConfigs', index, 'freeSpinStrips'],
          message: `RTP config "${config.id}" has ${String(config.freeSpinStrips?.length ?? 0)} free-spin strips but the grid has ${String(spec.grid.cols)} reels`,
        })),
  ),

  rule(
    'FREESPIN_STRIPS_MISSING',
    'A feature that asks for a dedicated strip set gets one from every RTP config.',
    (spec) => {
      const feature = spec.features.freeSpins;
      if (!feature || feature.useStripSet !== 'freeSpin') return [];
      return spec.math.rtpConfigs
        .map((config, index) => ({ config, index }))
        .filter(({ config }) => config.freeSpinStrips === undefined)
        .map(({ config, index }) => ({
          code: 'FREESPIN_STRIPS_MISSING',
          path: ['math', 'rtpConfigs', index, 'freeSpinStrips'],
          message: `free spins use the "freeSpin" strip set but RTP config "${config.id}" does not define freeSpinStrips`,
        }));
    },
  ),

  rule('FEATURE_TRIGGER_UNKNOWN_SYMBOL', 'The free-spins trigger symbol exists.', (spec) => {
    const feature = spec.features.freeSpins;
    if (!feature) return [];
    const known = new Set(spec.symbols.map((s) => s.id));
    if (known.has(feature.triggerSymbolId)) return [];
    return [
      {
        code: 'FEATURE_TRIGGER_UNKNOWN_SYMBOL',
        path: ['features', 'freeSpins', 'triggerSymbolId'],
        message: `free spins trigger on undeclared symbol "${feature.triggerSymbolId}"`,
      },
    ];
  }),

  rule('FEATURE_TRIGGER_NOT_SCATTER', 'The free-spins trigger symbol is a scatter.', (spec) => {
    const feature = spec.features.freeSpins;
    if (!feature) return [];
    const symbol = spec.symbols.find((s) => s.id === feature.triggerSymbolId);
    if (!symbol || symbol.kind === 'scatter') return [];
    return [
      {
        code: 'FEATURE_TRIGGER_NOT_SCATTER',
        path: ['features', 'freeSpins', 'triggerSymbolId'],
        message: `free spins trigger on "${symbol.id}", which is declared as kind "${symbol.kind}" — triggers must be scatters (they pay/count anywhere on the grid)`,
      },
    ];
  }),

  rule(
    'FEATURE_TRIGGER_UNREACHABLE',
    'The trigger symbol appears on enough reels to ever trigger.',
    (spec) => {
      const feature = spec.features.freeSpins;
      if (!feature) return [];
      const needed = minCountKey(feature.awards);
      if (needed === undefined) return [];
      return spec.math.rtpConfigs
        .map((config, index) => ({
          config,
          index,
          reels: reelsContaining(config.baseStrips, feature.triggerSymbolId),
        }))
        .filter(({ reels }) => reels < needed)
        .map(({ config, index, reels }) => ({
          code: 'FEATURE_TRIGGER_UNREACHABLE',
          path: ['math', 'rtpConfigs', index, 'baseStrips'],
          message: `free spins need ${String(needed)} "${feature.triggerSymbolId}" symbols but RTP config "${config.id}" only carries it on ${String(reels)} base reel(s) — the feature can never trigger`,
        }));
    },
  ),

  rule(
    'FEATURE_RETRIGGER_UNREACHABLE',
    'Retrigger is only enabled when the feature strips can actually retrigger.',
    (spec) => {
      const feature = spec.features.freeSpins;
      if (!feature?.retrigger.enabled) return [];
      const needed = feature.retrigger.minCount;
      return spec.math.rtpConfigs
        .map((config, index) => ({
          config,
          index,
          reels: reelsContaining(featureStrips(spec, config), feature.triggerSymbolId),
        }))
        .filter(({ reels }) => reels < needed)
        .map(({ config, index, reels }) => ({
          code: 'FEATURE_RETRIGGER_UNREACHABLE',
          path: ['math', 'rtpConfigs', index, 'freeSpinStrips'],
          message: `retrigger needs ${String(needed)} "${feature.triggerSymbolId}" symbols but RTP config "${config.id}" only carries it on ${String(reels)} feature reel(s)`,
        }));
    },
  ),

  rule(
    'FEATURE_RETRIGGER_CAP_TOO_LOW',
    'The total-spins ceiling is at least the largest initial award.',
    (spec) => {
      const feature = spec.features.freeSpins;
      if (!feature) return [];
      const largestAward = Math.max(...Object.values(feature.awards));
      if (feature.retrigger.maxTotalSpins >= largestAward) return [];
      return [
        {
          code: 'FEATURE_RETRIGGER_CAP_TOO_LOW',
          path: ['features', 'freeSpins', 'retrigger', 'maxTotalSpins'],
          message: `maxTotalSpins is ${String(feature.retrigger.maxTotalSpins)} but the largest initial award is ${String(largestAward)} spins — the award would be clipped on the first trigger`,
        },
      ];
    },
  ),

  rule('MARKET_ID_DUPLICATE', 'Every market id appears at most once.', (spec) =>
    [...duplicates(spec.markets, (m) => m.id)].flatMap(([id, at]) =>
      at.slice(1).map((index) => ({
        code: 'MARKET_ID_DUPLICATE',
        path: ['markets', index, 'id'],
        message: `duplicate market id "${id}"`,
      })),
    ),
  ),

  rule('MARKET_RTP_CONFIG_UNKNOWN', 'Every market names an RTP config that exists.', (spec) => {
    const ids = new Set(spec.math.rtpConfigs.map((c) => c.id));
    return spec.markets
      .map((market, index) => ({ market, index }))
      .filter(({ market }) => !ids.has(market.rtpConfig))
      .map(({ market, index }) => ({
        code: 'MARKET_RTP_CONFIG_UNKNOWN',
        path: ['markets', index, 'rtpConfig'],
        message: `market "${market.id}" references RTP config "${market.rtpConfig}", which is not one of: ${[...ids].join(', ')}`,
      }));
  }),

  rule('MARKET_DIRECTOR_UNKNOWN', 'Every market names a director the game ships.', (spec) => {
    const directors = new Set(spec.presentation.directors);
    return spec.markets
      .map((market, index) => ({ market, index }))
      .filter(({ market }) => !directors.has(market.presentation.director))
      .map(({ market, index }) => ({
        code: 'MARKET_DIRECTOR_UNKNOWN',
        path: ['markets', index, 'presentation', 'director'],
        message: `market "${market.id}" requests director "${market.presentation.director}", which is not one of: ${[...directors].join(', ')}`,
      }));
  }),

  rule('SOUND_SLOT_DUPLICATE', 'Every sound slot id appears at most once.', (spec) =>
    [...duplicates(spec.sound, (s) => s.id)].flatMap(([id, at]) =>
      at.slice(1).map((index) => ({
        code: 'SOUND_SLOT_DUPLICATE',
        path: ['sound', index, 'id'],
        message: `duplicate sound slot id "${id}"`,
      })),
    ),
  ),

  rule(
    'MAX_WIN_CAP_BELOW_TOP_PAY',
    'The win cap is at least one full top-symbol award, otherwise it clips every top hit.',
    (spec) => {
      const units = betUnits(spec);
      let requiredX = 0;
      for (const entry of spec.paytable) {
        const top = Math.max(...Object.values(entry.payouts));
        // A line pay of N coins on a bet of `units` coins is N/units x total bet.
        const asTotalBetX = entry.paysOn === 'total' ? top : Math.ceil(top / units);
        requiredX = Math.max(requiredX, asTotalBetX);
      }
      return spec.math.rtpConfigs
        .map((config, index) => ({ config, index }))
        .filter(({ config }) => config.maxWinCapX < requiredX)
        .map(({ config, index }) => ({
          code: 'MAX_WIN_CAP_BELOW_TOP_PAY',
          path: ['math', 'rtpConfigs', index, 'maxWinCapX'],
          message: `RTP config "${config.id}" caps wins at ${String(config.maxWinCapX)}x total bet, but a single top award is worth ${String(requiredX)}x — every top hit would be clipped`,
        }));
    },
  ),
];

/* ---------------------------------------------------- instant win rules */

export interface InstantWinRule {
  readonly code: SemanticRuleCode;
  readonly description: string;
  check(spec: InstantWinSpec): SpecIssue[];
}

function instantRule(
  code: SemanticRuleCode,
  description: string,
  check: (spec: InstantWinSpec) => SpecIssue[],
): InstantWinRule {
  return { code, description, check };
}

/**
 * Panels a losing card must fill without accidentally showing a match, and the
 * winning case that has to leave room for the paying symbol as well.
 */
function symbolsNeededFor(rows: number, cols: number, matchCount: number): number {
  const panels = rows * cols;
  const perSymbol = matchCount - 1;
  const losing = Math.ceil(panels / perSymbol);
  const winning = 1 + Math.ceil((panels - matchCount) / perSymbol);
  return Math.max(losing, winning);
}

export const INSTANT_WIN_RULES: readonly InstantWinRule[] = [
  instantRule(
    'PRIZE_SYMBOL_MISSING',
    'a prize pays on a symbol the spec does not declare',
    (spec) => {
      const known = new Set(spec.symbols.map((s) => s.id));
      return spec.prizes
        .map((prize, index) => ({ prize, index }))
        .filter(({ prize }) => prize.symbolId !== null && !known.has(prize.symbolId))
        .map(({ prize, index }) => ({
          code: 'PRIZE_SYMBOL_MISSING' as const,
          path: ['prizes', index, 'symbolId'],
          message: `prize "${prize.id}" pays on unknown symbol "${String(prize.symbolId)}"`,
        }));
    },
  ),
  instantRule(
    'PRIZE_WEIGHTS_INCOMPLETE',
    'an rtpConfig does not weight every prize exactly once',
    (spec) => {
      const prizeIds = spec.prizes.map((p) => p.id);
      return spec.math.rtpConfigs.flatMap((config, index) => {
        const weighted = config.weights.map((w) => w.prizeId);
        const missing = prizeIds.filter((id) => !weighted.includes(id));
        const extra = weighted.filter((id) => !prizeIds.includes(id));
        const duplicated = weighted.filter((id, i) => weighted.indexOf(id) !== i);
        if (missing.length === 0 && extra.length === 0 && duplicated.length === 0) return [];
        return [
          {
            code: 'PRIZE_WEIGHTS_INCOMPLETE' as const,
            path: ['math', 'rtpConfigs', index, 'weights'],
            message:
              `config "${config.id}" weights do not match the prize list` +
              `${missing.length ? `; missing ${missing.join(', ')}` : ''}` +
              `${extra.length ? `; unknown ${extra.join(', ')}` : ''}` +
              `${duplicated.length ? `; duplicated ${duplicated.join(', ')}` : ''}`,
          },
        ];
      });
    },
  ),
  instantRule(
    'PRIZE_WEIGHT_TOTAL_MISMATCH',
    'weightTotal disagrees with the weights it is meant to total',
    (spec) =>
      spec.math.rtpConfigs.flatMap((config, index) => {
        const sum = config.weights.reduce((n, w) => n + w.weight, 0);
        if (sum === config.weightTotal) return [];
        return [
          {
            code: 'PRIZE_WEIGHT_TOTAL_MISMATCH' as const,
            path: ['math', 'rtpConfigs', index, 'weightTotal'],
            // The denominator of every probability in the game. A mismatch does
            // not crash anything; it quietly reports the wrong RTP.
            message: `config "${config.id}" declares ${String(config.weightTotal)} but its weights sum to ${String(sum)}`,
          },
        ];
      }),
  ),
  instantRule(
    'PRIZE_EXCEEDS_MAX_WIN_CAP',
    'a prize pays more than the configured max-win cap',
    (spec) =>
      spec.math.rtpConfigs.flatMap((config, index) => {
        const worst = spec.prizes.reduce((n, p) => Math.max(n, p.multiplierX), 0);
        if (worst <= config.maxWinCapX) return [];
        return [
          {
            code: 'PRIZE_EXCEEDS_MAX_WIN_CAP' as const,
            path: ['math', 'rtpConfigs', index, 'maxWinCapX'],
            message: `config "${config.id}" caps at ${String(config.maxWinCapX)}x but a prize pays ${String(worst)}x`,
          },
        ];
      }),
  ),
  instantRule(
    'CARD_SYMBOLS_INSUFFICIENT',
    'too few symbols to fill the card without an unintended match',
    (spec) => {
      const needed = symbolsNeededFor(spec.card.rows, spec.card.cols, spec.card.matchCount);
      if (spec.symbols.length >= needed) return [];
      return [
        {
          code: 'CARD_SYMBOLS_INSUFFICIENT' as const,
          path: ['symbols'],
          // Without this the engine cannot fill a losing card at all: it would
          // have to repeat some symbol `matchCount` times and pay a prize the
          // maths never drew.
          message:
            `a ${String(spec.card.cols)}x${String(spec.card.rows)} card matching ${String(spec.card.matchCount)} ` +
            `needs at least ${String(needed)} symbols, found ${String(spec.symbols.length)}`,
        },
      ];
    },
  ),
  instantRule(
    'INSTANT_WIN_DEFAULT_CONFIG_MISSING',
    'defaultRtpConfig names a config the spec does not declare',
    (spec) => {
      const known = spec.math.rtpConfigs.map((c) => c.id);
      if (known.includes(spec.math.defaultRtpConfig)) return [];
      return [
        {
          code: 'INSTANT_WIN_DEFAULT_CONFIG_MISSING' as const,
          path: ['math', 'defaultRtpConfig'],
          message: `default config "${spec.math.defaultRtpConfig}" is not among ${known.join(', ')}`,
        },
      ];
    },
  ),
];

/* ------------------------------------------------------ draw game rules */

export interface DrawGameRule {
  readonly code: SemanticRuleCode;
  readonly description: string;
  check(spec: DrawGameSpec): SpecIssue[];
}

function drawRule(
  code: SemanticRuleCode,
  description: string,
  check: (spec: DrawGameSpec) => SpecIssue[],
): DrawGameRule {
  return { code, description, check };
}

export const DRAW_GAME_RULES: readonly DrawGameRule[] = [
  drawRule(
    'DRAW_PAYOUTS_INCOMPLETE',
    'an rtpConfig does not price every enumerated outcome exactly once',
    (spec) => {
      const expected = drawOutcomeIds(spec.draw);
      return spec.math.rtpConfigs.flatMap((config, index) => {
        const priced = config.payouts.map((p) => p.outcomeId);
        const missing = expected.filter((id) => !priced.includes(id));
        const duplicated = priced.filter((id, i) => priced.indexOf(id) !== i);
        const problems: string[] = [];
        if (missing.length) problems.push(`missing ${missing.join(', ')}`);
        if (duplicated.length) problems.push(`duplicated ${[...new Set(duplicated)].join(', ')}`);
        if (!problems.length) return [];
        return [
          {
            code: 'DRAW_PAYOUTS_INCOMPLETE' as const,
            path: ['math', 'rtpConfigs', index, 'payouts'],
            message: `config "${config.id}" ${problems.join('; ')}`,
          },
        ];
      });
    },
  ),
  drawRule(
    'DRAW_PAYOUT_UNKNOWN_OUTCOME',
    'an rtpConfig prices an outcome the draw cannot produce',
    (spec) => {
      const known = new Set(drawOutcomeIds(spec.draw));
      return spec.math.rtpConfigs.flatMap((config, index) =>
        config.payouts
          .map((payout, i) => ({ payout, i }))
          .filter(({ payout }) => !known.has(payout.outcomeId))
          .map(({ payout, i }) => ({
            code: 'DRAW_PAYOUT_UNKNOWN_OUTCOME' as const,
            path: ['math', 'rtpConfigs', index, 'payouts', i, 'outcomeId'],
            message: `config "${config.id}" prices "${payout.outcomeId}", which this draw never produces`,
          })),
      );
    },
  ),
  drawRule(
    'DRAW_PAYOUT_EXCEEDS_MAX_WIN_CAP',
    'a payout is larger than the cap that would clip it',
    (spec) =>
      // The reachability check whose absence let `tidepool-run` ship a 400x cap
      // over a paytable topping out at 180x. Here it runs the other way: a
      // payout above the cap is money the paytable promises and the engine
      // silently refuses to pay.
      spec.math.rtpConfigs.flatMap((config, index) =>
        config.payouts
          .map((payout, i) => ({ payout, i }))
          .filter(({ payout }) => payout.multiplierX > config.maxWinCapX)
          .map(({ payout, i }) => ({
            code: 'DRAW_PAYOUT_EXCEEDS_MAX_WIN_CAP' as const,
            path: ['math', 'rtpConfigs', index, 'payouts', i, 'multiplierX'],
            message:
              `config "${config.id}" pays ${String(payout.multiplierX)}x on "${payout.outcomeId}" ` +
              `but caps the round at ${String(config.maxWinCapX)}x`,
          })),
      ),
  ),
  drawRule('DRAW_PAYS_NOTHING', 'an rtpConfig prices every outcome at zero', (spec) =>
    spec.math.rtpConfigs
      .map((config, index) => ({ config, index }))
      .filter(({ config }) => config.payouts.every((p) => p.multiplierX === 0))
      .map(({ config, index }) => ({
        code: 'DRAW_PAYS_NOTHING' as const,
        path: ['math', 'rtpConfigs', index, 'payouts'],
        message: `config "${config.id}" pays nothing on any outcome`,
      })),
  ),
  drawRule(
    'DRAW_PAYOUT_OFF_STEP',
    'a payout is not a whole number of the granularity it claims',
    (spec) =>
      // `payoutStep` is a promise to the player about what the paytable looks
      // like. A hand-edited payout of 11.83 under a step of 0.5 breaks that
      // promise silently, and the RTP would still come out fine.
      spec.math.rtpConfigs.flatMap((config, index) =>
        config.payouts
          .map((payout, i) => ({ payout, i }))
          .filter(({ payout }) => {
            const steps = payout.multiplierX / config.payoutStep;
            return Math.abs(steps - Math.round(steps)) > 1e-9;
          })
          .map(({ payout, i }) => ({
            code: 'DRAW_PAYOUT_OFF_STEP' as const,
            path: ['math', 'rtpConfigs', index, 'payouts', i, 'multiplierX'],
            message:
              `config "${config.id}" pays ${String(payout.multiplierX)}x on "${payout.outcomeId}", ` +
              `not a multiple of its ${String(config.payoutStep)} step`,
          })),
      ),
  ),
  drawRule(
    'DRAW_PAYTABLE_NOT_MONOTONIC',
    'a keno paytable pays no more for a better result',
    (spec) => {
      // Ordered outcomes are the only ones this can apply to: a wheel's
      // segments have no better-or-worse relation, but keno's hit counts do,
      // and a table where six hits pays what five hits pays is a design fault
      // the solver will happily produce when squeezed onto a low target.
      if (spec.draw.kind !== 'keno') return [];
      return spec.math.rtpConfigs.flatMap((config, index) => {
        const byId = new Map(config.payouts.map((p) => [p.outcomeId, p.multiplierX]));
        const ids = drawOutcomeIds(spec.draw);
        const issues: SpecIssue[] = [];
        for (let i = 1; i < ids.length; i++) {
          const previous = byId.get(ids[i - 1] ?? '') ?? 0;
          const current = byId.get(ids[i] ?? '') ?? 0;
          if (current > 0 && current < previous) {
            issues.push({
              code: 'DRAW_PAYTABLE_NOT_MONOTONIC',
              path: ['math', 'rtpConfigs', index, 'payouts'],
              message:
                `config "${config.id}" pays ${String(current)}x for "${String(ids[i])}" but ` +
                `${String(previous)}x for the worse "${String(ids[i - 1])}"`,
            });
          }
        }
        return issues;
      });
    },
  ),
  drawRule(
    'DRAW_SEGMENT_ID_DUPLICATE',
    'two wheel segments or two roulette bets share an id',
    (spec) => {
      // One rule for both because the consequence is identical: duplicate ids
      // collapse two outcomes into one in the enumerated space, which the
      // engine would throw on rather than report at a path.
      const named =
        spec.draw.kind === 'wheel'
          ? { field: 'segments', items: spec.draw.segments.map((s) => s.id) }
          : spec.draw.kind === 'roulette'
            ? { field: 'bets', items: spec.draw.bets.map((b) => b.id) }
            : null;
      if (!named) return [];

      const seen = new Set<string>();
      const issues: SpecIssue[] = [];
      named.items.forEach((id, index) => {
        if (seen.has(id)) {
          issues.push({
            code: 'DRAW_SEGMENT_ID_DUPLICATE',
            path: ['draw', named.field, index, 'id'],
            message: `duplicate ${named.field === 'bets' ? 'roulette bet' : 'wheel segment'} id "${id}"`,
          });
        }
        seen.add(id);
      });
      return issues;
    },
  ),
  drawRule(
    'DRAW_ROULETTE_BET_ALWAYS_WINS',
    'a roulette bet covers every pocket on the wheel',
    (spec) => {
      // A bet covering the whole wheel has no losing side, so its `-lose`
      // outcome carries zero ways. That is not merely a strange design: it
      // makes the paytable's losing entry unreachable while still being priced,
      // and a reader of the report would have no way to tell.
      if (spec.draw.kind !== 'roulette') return [];
      const pockets = spec.draw.pockets;
      return spec.draw.bets
        .map((bet, index) => ({ bet, index }))
        .filter(({ bet }) => new Set(bet.pockets).size >= pockets)
        .map(({ bet, index }) => ({
          code: 'DRAW_ROULETTE_BET_ALWAYS_WINS' as const,
          path: ['draw', 'bets', index, 'pockets'],
          message: `bet "${bet.id}" covers ${String(new Set(bet.pockets).size)} of ${String(pockets)} pockets and can never lose`,
        }));
    },
  ),
  drawRule(
    'DRAW_ROULETTE_POCKET_OFF_WHEEL',
    'a roulette bet names a pocket the wheel does not have',
    (spec) => {
      if (spec.draw.kind !== 'roulette') return [];
      const { pockets } = spec.draw;
      return spec.draw.bets.flatMap((bet, index) =>
        bet.pockets
          .map((pocket, pi) => ({ pocket, pi }))
          .filter(({ pocket }) => pocket >= pockets)
          .map(({ pocket, pi }) => ({
            code: 'DRAW_ROULETTE_POCKET_OFF_WHEEL' as const,
            path: ['draw', 'bets', index, 'pockets', pi],
            message: `bet "${bet.id}" covers pocket ${String(pocket)} on a ${String(pockets)}-pocket wheel`,
          })),
      );
    },
  ),
  drawRule(
    'DRAW_ROULETTE_POCKET_REPEATED',
    'a roulette bet names the same pocket twice',
    (spec) => {
      if (spec.draw.kind !== 'roulette') return [];
      // A repeat would overstate the bet's coverage in the enumeration while
      // the board showed fewer chips than the maths was paid for — the exact
      // shape of disagreement between the figure and the picture that the
      // certified return cannot catch on its own.
      return spec.draw.bets
        .map((bet, index) => ({ bet, index }))
        .filter(({ bet }) => new Set(bet.pockets).size !== bet.pockets.length)
        .map(({ bet, index }) => ({
          code: 'DRAW_ROULETTE_POCKET_REPEATED' as const,
          path: ['draw', 'bets', index, 'pockets'],
          message: `bet "${bet.id}" names ${String(bet.pockets.length)} pockets but only ${String(new Set(bet.pockets).size)} distinct ones`,
        }));
    },
  ),
  drawRule(
    'DRAW_KENO_PICKS_EXCEED_POPULATION',
    'a keno draw asks for more numbers than exist',
    (spec) => {
      if (spec.draw.kind !== 'keno') return [];
      const { population, picks, draws } = spec.draw;
      const issues: SpecIssue[] = [];
      if (picks > population) {
        issues.push({
          code: 'DRAW_KENO_PICKS_EXCEED_POPULATION',
          path: ['draw', 'picks'],
          message: `picking ${String(picks)} from a population of ${String(population)}`,
        });
      }
      if (draws > population) {
        issues.push({
          code: 'DRAW_KENO_PICKS_EXCEED_POPULATION',
          path: ['draw', 'draws'],
          message: `drawing ${String(draws)} from a population of ${String(population)}`,
        });
      }
      return issues;
    },
  ),
  drawRule(
    'DRAW_WHEEL_SEGMENT_ART_MISSING',
    'a wheel segment has no symbol to render it with',
    (spec) => {
      // A wheel is all face. A segment with no art is not a cosmetic gap: the
      // renderer would have nothing to draw for an outcome the player can land.
      if (spec.draw.kind !== 'wheel') return [];
      const symbols = new Set(spec.symbols.map((s) => s.id));
      return spec.draw.segments
        .map((segment, index) => ({ segment, index }))
        .filter(({ segment }) => !symbols.has(segment.symbolId))
        .map(({ segment, index }) => ({
          code: 'DRAW_WHEEL_SEGMENT_ART_MISSING' as const,
          path: ['draw', 'segments', index, 'symbolId'],
          message: `wheel segment "${segment.id}" renders with unknown symbol "${segment.symbolId}"`,
        }));
    },
  ),
  drawRule(
    'DRAW_BINGO_CELL_OFF_CARD',
    'a bingo pattern uses a cell the card does not have',
    (spec) => {
      if (spec.draw.kind !== 'bingo') return [];
      const size = spec.draw.cardSize;
      return spec.draw.patterns.flatMap((pattern, index) =>
        pattern.cells
          .map((cell, ci) => ({ cell, ci }))
          .filter(({ cell }) => cell >= size)
          .map(({ cell, ci }) => ({
            code: 'DRAW_BINGO_CELL_OFF_CARD' as const,
            path: ['draw', 'patterns', index, 'cells', ci],
            message: `pattern "${pattern.id}" uses cell ${String(cell)} on a ${String(size)}-cell card`,
          })),
      );
    },
  ),
  drawRule(
    'DRAW_BINGO_CARD_NOT_RECTANGULAR',
    'a bingo card does not divide into whole rows',
    (spec) => {
      if (spec.draw.kind !== 'bingo') return [];
      const { cardSize, cardCols } = spec.draw;
      if (cardSize % cardCols === 0) return [];
      return [
        {
          code: 'DRAW_BINGO_CARD_NOT_RECTANGULAR' as const,
          path: ['draw', 'cardCols'],
          // A ragged last row would put the corners somewhere nobody expects,
          // and every pattern the author wrote by eye would be off by the
          // remainder.
          message: `a ${String(cardSize)}-cell card does not divide into rows of ${String(cardCols)}`,
        },
      ];
    },
  ),
  drawRule(
    'DRAW_BINGO_PRECEDENCE_INVERTED',
    'a bingo pattern pays more than one that outranks it',
    (spec) => {
      // Declaration order *is* precedence: the first pattern completed is the
      // one that pays. A later pattern paying more is unreachable money — the
      // player completes it, the better one is also complete, and the smaller
      // prize is what lands. That is a design fault the arithmetic cannot see,
      // because the RTP comes out perfectly consistent either way.
      if (spec.draw.kind !== 'bingo') return [];
      const ids = spec.draw.patterns.map((p) => p.id);
      return spec.math.rtpConfigs.flatMap((config, index) => {
        const paid = new Map(config.payouts.map((p) => [p.outcomeId, p.multiplierX]));
        const issues: SpecIssue[] = [];
        for (let i = 1; i < ids.length; i++) {
          const better = paid.get(ids[i - 1] ?? '') ?? 0;
          const worse = paid.get(ids[i] ?? '') ?? 0;
          if (worse > better) {
            issues.push({
              code: 'DRAW_BINGO_PRECEDENCE_INVERTED',
              path: ['math', 'rtpConfigs', index, 'payouts'],
              message:
                `config "${config.id}" pays ${String(worse)}x for "${String(ids[i])}" but only ` +
                `${String(better)}x for "${String(ids[i - 1])}", which outranks it`,
            });
          }
        }
        return issues;
      });
    },
  ),
  drawRule(
    'DRAW_GAME_DEFAULT_CONFIG_MISSING',
    'defaultRtpConfig names a config the spec does not declare',
    (spec) => {
      const known = spec.math.rtpConfigs.map((c) => c.id);
      if (known.includes(spec.math.defaultRtpConfig)) return [];
      return [
        {
          code: 'DRAW_GAME_DEFAULT_CONFIG_MISSING' as const,
          path: ['math', 'defaultRtpConfig'],
          message: `default config "${spec.math.defaultRtpConfig}" is not among ${known.join(', ')}`,
        },
      ];
    },
  ),
];

/** Every rule code the validator implements, in registration order. */
export const MEGAWAYS_RULE: SemanticRule = rule(
  'MEGAWAYS_HEIGHT_EXCEEDS_GRID',
  'A megaways reel height is taller than the declared grid.',
  (spec) => {
    // `grid.rows` is the *maximum* height on a megaways game, and the engine
    // allocates the cell buffer from it. A taller declared height would write
    // past the reel's column — the compiler throws on it, but a throw carries
    // no path, and the self-healing loop needs one.
    if (spec.payMode.kind !== 'megaways') return [];
    const max = spec.grid.rows;
    return spec.payMode.heights
      .map((height, index) => ({ height, index }))
      .filter(({ height }) => height.rows > max)
      .map(({ height, index }) => ({
        code: 'MEGAWAYS_HEIGHT_EXCEEDS_GRID' as const,
        path: ['payMode', 'heights', index, 'rows'],
        message: `height ${String(height.rows)} exceeds the declared grid of ${String(max)} rows`,
      }));
  },
);

export const SEMANTIC_RULE_CODES: readonly SemanticRuleCode[] = [
  ...SEMANTIC_RULES.map((r) => r.code),
  MEGAWAYS_RULE.code,
  ...INSTANT_WIN_RULES.map((r) => r.code),
  ...DRAW_GAME_RULES.map((r) => r.code),
];

/**
 * Runs the rules belonging to the spec's game type.
 *
 * Rules are independent by construction: each one reads the whole spec and
 * reports its own issues, so one broken rule cannot mask another. They are
 * split by game type because a scratch card has no strips to check and a reel
 * slot has no prize weights — running either set against the other would only
 * produce noise.
 */
export function semanticIssues(spec: GameSpec): SpecIssue[] {
  switch (spec.gameType) {
    case 'reel-slot':
      return [...SEMANTIC_RULES, MEGAWAYS_RULE].flatMap((r) => r.check(spec));
    case 'instant-win':
      return INSTANT_WIN_RULES.flatMap((r) => r.check(spec));
    case 'draw-game':
      return DRAW_GAME_RULES.flatMap((r) => r.check(spec));
    default:
      throw new Error(`no semantic rules for game type "${String((spec as GameSpec).gameType)}"`);
  }
}
