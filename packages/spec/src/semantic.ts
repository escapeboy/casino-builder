import { betUnits, featureStrips } from './accessors';
import { payoutCounts } from './primitives';
import type { GameSpec } from './schema';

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
  check(spec: GameSpec): SpecIssue[];
}

export type SemanticRuleCode =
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
  | 'MAX_WIN_CAP_BELOW_TOP_PAY';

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
  check: (spec: GameSpec) => SpecIssue[],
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

  rule(
    'SYMBOL_ASSET_SLOT_MISSING',
    'Every symbol points at a declared art asset slot.',
    (spec) => {
      const slots = new Set(spec.art.assetSlots.map((s) => s.id));
      return spec.symbols
        .map((symbol, index) => ({ symbol, index }))
        .filter(({ symbol }) => !slots.has(symbol.assetSlot))
        .map(({ symbol, index }) => ({
          code: 'SYMBOL_ASSET_SLOT_MISSING',
          path: ['symbols', index, 'assetSlot'],
          message: `symbol "${symbol.id}" references asset slot "${symbol.assetSlot}", which is not declared in art.assetSlots`,
        }));
    },
  ),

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
    'No paytable entry pays for more symbols than there are reels.',
    (spec) =>
      spec.paytable.flatMap((entry, index) =>
        payoutCounts(entry.payouts)
          .filter((count) => count > spec.grid.cols)
          .map((count) => ({
            code: 'PAYTABLE_COUNT_EXCEEDS_REELS',
            path: ['paytable', index, 'payouts', String(count)],
            message: `"${entry.symbolId}" pays for ${String(count)} symbols but the grid has only ${String(spec.grid.cols)} reels`,
          })),
      ),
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

/** Every rule code the validator implements, in registration order. */
export const SEMANTIC_RULE_CODES: readonly SemanticRuleCode[] = SEMANTIC_RULES.map((r) => r.code);

/**
 * Runs every semantic rule. Rules are independent by construction: each one
 * reads the whole spec and reports its own issues, so one broken rule cannot
 * mask another.
 */
export function semanticIssues(spec: GameSpec): SpecIssue[] {
  return SEMANTIC_RULES.flatMap((r) => r.check(spec));
}
