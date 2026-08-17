import { describe, expect, it } from 'vitest';
import { SEMANTIC_RULE_CODES, type SemanticRuleCode } from '../src/semantic';
import { pointer, validateGameSpec } from '../src/validate';
import { arr, at, cloneExample, type RawSpec } from './helpers';

interface NegativeCase {
  readonly code: SemanticRuleCode;
  readonly label: string;
  /**
   * The exact node the validator must point at. Use the function form when the
   * index follows from the fixture's size — a literal there goes stale the next
   * time the example spec grows a slot.
   */
  readonly pointer: string | ((spec: RawSpec) => string);
  readonly mutate: (spec: RawSpec) => void;
}

/**
 * One case per semantic rule. The coverage test below fails if a rule is added
 * without a case here, so the registry can never drift ahead of its tests.
 */
const NEGATIVE_CASES: readonly NegativeCase[] = [
  {
    code: 'SYMBOL_ID_DUPLICATE',
    label: 'the same symbol id is declared twice',
    pointer: 'symbols[10].id',
    mutate: (spec) => {
      const symbols = arr(spec, 'symbols');
      symbols.push(structuredClone(symbols[0]));
    },
  },
  {
    code: 'SYMBOL_ASSET_SLOT_MISSING',
    label: 'a symbol points at an art slot that does not exist',
    pointer: 'symbols[0].assetSlot',
    mutate: (spec) => {
      at(spec, 'symbols', 0).assetSlot = 'sym-does-not-exist';
    },
  },
  {
    code: 'ASSET_SLOT_DUPLICATE',
    label: 'two art slots share an id',
    pointer: (spec) => `art.assetSlots[${String(arr(spec, 'art', 'assetSlots').length)}].id`,
    mutate: (spec) => {
      const slots = arr(spec, 'art', 'assetSlots');
      slots.push(structuredClone(slots[0]));
    },
  },
  {
    code: 'WILD_SUBSTITUTES_UNKNOWN_SYMBOL',
    label: 'a wild substitutes for a symbol that does not exist',
    pointer: 'symbols[8].substitutesFor[8]',
    mutate: (spec) => {
      arr(spec, 'symbols', 8, 'substitutesFor').push('ZZZ');
    },
  },
  {
    code: 'PAYTABLE_UNKNOWN_SYMBOL',
    label: 'the paytable pays a symbol that is not declared',
    pointer: 'paytable[0].symbolId',
    mutate: (spec) => {
      at(spec, 'paytable', 0).symbolId = 'ZZ';
    },
  },
  {
    code: 'PAYTABLE_DUPLICATE_SYMBOL',
    label: 'a symbol has two paytable entries',
    pointer: 'paytable[10].symbolId',
    mutate: (spec) => {
      const paytable = arr(spec, 'paytable');
      paytable.push(structuredClone(paytable[0]));
    },
  },
  {
    code: 'PAYTABLE_MISSING_FOR_SYMBOL',
    label: 'a paying symbol has no paytable entry',
    pointer: 'symbols[7].id',
    mutate: (spec) => {
      const paytable = arr(spec, 'paytable');
      const index = paytable.findIndex((e) => (e as { symbolId: string }).symbolId === 'H1');
      paytable.splice(index, 1);
    },
  },
  {
    code: 'PAYTABLE_COUNT_EXCEEDS_REELS',
    label: 'the paytable pays for more symbols than there are reels',
    pointer: 'paytable[0].payouts.6',
    mutate: (spec) => {
      at(spec, 'paytable', 0, 'payouts')['6'] = 5000;
    },
  },
  {
    code: 'LINE_ID_DUPLICATE',
    label: 'two paylines share an id',
    pointer: 'payMode.lines[1].id',
    mutate: (spec) => {
      at(spec, 'payMode', 'lines', 1).id = 'L1';
    },
  },
  {
    code: 'LINE_LENGTH_MISMATCH',
    label: 'a payline does not cover every reel',
    pointer: 'payMode.lines[0].positions',
    mutate: (spec) => {
      arr(spec, 'payMode', 'lines', 0, 'positions').pop();
    },
  },
  {
    code: 'LINE_ROW_OUT_OF_BOUNDS',
    label: 'a payline points below the bottom row',
    pointer: 'payMode.lines[0].positions[2]',
    mutate: (spec) => {
      arr(spec, 'payMode', 'lines', 0, 'positions')[2] = 7;
    },
  },
  {
    code: 'RTP_CONFIG_ID_DUPLICATE',
    label: 'two RTP configs share an id',
    pointer: 'math.rtpConfigs[1].id',
    mutate: (spec) => {
      const configs = arr(spec, 'math', 'rtpConfigs');
      configs.push(structuredClone(configs[0]));
    },
  },
  {
    code: 'DEFAULT_RTP_CONFIG_UNKNOWN',
    label: 'the default RTP config does not exist',
    pointer: 'math.defaultRtpConfig',
    mutate: (spec) => {
      at(spec, 'math').defaultRtpConfig = 'no-such-config';
    },
  },
  {
    code: 'STRIP_REEL_COUNT_MISMATCH',
    label: 'there are fewer base strips than reels',
    pointer: 'math.rtpConfigs[0].baseStrips',
    mutate: (spec) => {
      arr(spec, 'math', 'rtpConfigs', 0, 'baseStrips').pop();
    },
  },
  {
    code: 'STRIP_UNKNOWN_SYMBOL',
    label: 'a strip carries a symbol that is not declared',
    pointer: 'math.rtpConfigs[0].baseStrips[2][7]',
    mutate: (spec) => {
      arr(spec, 'math', 'rtpConfigs', 0, 'baseStrips', 2)[7] = 'ZZ';
    },
  },
  {
    code: 'FREESPIN_STRIP_REEL_COUNT_MISMATCH',
    label: 'there are fewer free-spin strips than reels',
    pointer: 'math.rtpConfigs[0].freeSpinStrips',
    mutate: (spec) => {
      arr(spec, 'math', 'rtpConfigs', 0, 'freeSpinStrips').pop();
    },
  },
  {
    code: 'FREESPIN_STRIPS_MISSING',
    label: 'the feature asks for free-spin strips the config does not define',
    pointer: 'math.rtpConfigs[0].freeSpinStrips',
    mutate: (spec) => {
      delete at(spec, 'math', 'rtpConfigs', 0).freeSpinStrips;
    },
  },
  {
    code: 'FEATURE_TRIGGER_UNKNOWN_SYMBOL',
    label: 'free spins trigger on a symbol that does not exist',
    pointer: 'features.freeSpins.triggerSymbolId',
    mutate: (spec) => {
      at(spec, 'features', 'freeSpins').triggerSymbolId = 'ZZ';
    },
  },
  {
    code: 'FEATURE_TRIGGER_NOT_SCATTER',
    label: 'free spins trigger on a regular symbol',
    pointer: 'features.freeSpins.triggerSymbolId',
    mutate: (spec) => {
      at(spec, 'features', 'freeSpins').triggerSymbolId = 'H1';
    },
  },
  {
    code: 'FEATURE_TRIGGER_UNREACHABLE',
    label: 'the scatter is on too few base reels to ever trigger',
    pointer: 'math.rtpConfigs[0].baseStrips',
    mutate: (spec) => {
      for (const reel of [2, 3, 4]) {
        const strip = arr(spec, 'math', 'rtpConfigs', 0, 'baseStrips', reel);
        for (let i = 0; i < strip.length; i++) if (strip[i] === 'SC') strip[i] = 'J';
      }
    },
  },
  {
    code: 'FEATURE_RETRIGGER_UNREACHABLE',
    label: 'the scatter is on too few feature reels to ever retrigger',
    pointer: 'math.rtpConfigs[0].freeSpinStrips',
    mutate: (spec) => {
      for (const reel of [1, 2, 3, 4]) {
        const strip = arr(spec, 'math', 'rtpConfigs', 0, 'freeSpinStrips', reel);
        for (let i = 0; i < strip.length; i++) if (strip[i] === 'SC') strip[i] = 'J';
      }
    },
  },
  {
    code: 'FEATURE_RETRIGGER_CAP_TOO_LOW',
    label: 'the total-spins ceiling clips the initial award',
    pointer: 'features.freeSpins.retrigger.maxTotalSpins',
    mutate: (spec) => {
      at(spec, 'features', 'freeSpins', 'retrigger').maxTotalSpins = 5;
    },
  },
  {
    code: 'MARKET_ID_DUPLICATE',
    label: 'two markets share an id',
    pointer: 'markets[1].id',
    mutate: (spec) => {
      at(spec, 'markets', 1).id = 'UKGC';
    },
  },
  {
    code: 'MARKET_RTP_CONFIG_UNKNOWN',
    label: 'a market references an RTP config that does not exist',
    pointer: 'markets[0].rtpConfig',
    mutate: (spec) => {
      at(spec, 'markets', 0).rtpConfig = 'no-such-config';
    },
  },
  {
    code: 'MARKET_DIRECTOR_UNKNOWN',
    label: 'a market requests a director the game does not ship',
    pointer: 'markets[0].presentation.director',
    mutate: (spec) => {
      at(spec, 'markets', 0, 'presentation').director = 'cinematic';
    },
  },
  {
    code: 'SOUND_SLOT_DUPLICATE',
    label: 'two sound slots share an id',
    pointer: 'sound[1].id',
    mutate: (spec) => {
      at(spec, 'sound', 1).id = 'spin-start';
    },
  },
  {
    code: 'MEGAWAYS_HEIGHT_EXCEEDS_GRID',
    label: 'a megaways reel height is taller than the declared grid',
    pointer: 'payMode.heights[1].rows',
    mutate: (spec) => {
      spec.payMode = {
        kind: 'megaways',
        betUnits: 20,
        heights: [
          { rows: 2, weight: 1 },
          { rows: 8, weight: 1 },
        ],
      };
    },
  },
  {
    code: 'MAX_WIN_CAP_BELOW_TOP_PAY',
    label: 'the win cap is below a single top award',
    pointer: 'math.rtpConfigs[0].maxWinCapX',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0).maxWinCapX = 10;
    },
  },
];

/**
 * Negative cases for the instant-win rules.
 *
 * A separate table because they need a separate fixture: the mutations mean
 * nothing against a reel slot, and a scratch card has no strips to break.
 */
const INSTANT_WIN_CASES: readonly NegativeCase[] = [
  {
    code: 'PRIZE_SYMBOL_MISSING',
    label: 'a prize pays on a symbol that does not exist',
    pointer: 'prizes[1].symbolId',
    mutate: (spec) => {
      at(spec, 'prizes', 1).symbolId = 'ZZZ';
    },
  },
  {
    code: 'PRIZE_WEIGHTS_INCOMPLETE',
    label: 'an rtpConfig forgets to weight a prize',
    pointer: 'math.rtpConfigs[0].weights',
    mutate: (spec) => {
      arr(spec, 'math', 'rtpConfigs', 0, 'weights').pop();
    },
  },
  {
    code: 'PRIZE_WEIGHT_TOTAL_MISMATCH',
    label: 'weightTotal disagrees with the weights',
    pointer: 'math.rtpConfigs[0].weightTotal',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0).weightTotal = 999;
    },
  },
  {
    code: 'PRIZE_EXCEEDS_MAX_WIN_CAP',
    label: 'a prize pays more than the cap allows',
    pointer: 'math.rtpConfigs[0].maxWinCapX',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0).maxWinCapX = 10;
    },
  },
  {
    code: 'CARD_SYMBOLS_INSUFFICIENT',
    label: 'too few symbols to fill the card without a false match',
    pointer: 'symbols',
    mutate: (spec) => {
      arr(spec, 'symbols').splice(2);
    },
  },
  {
    code: 'INSTANT_WIN_DEFAULT_CONFIG_MISSING',
    label: 'defaultRtpConfig names a config that is not declared',
    pointer: 'math.defaultRtpConfig',
    mutate: (spec) => {
      at(spec, 'math').defaultRtpConfig = 'no-such-config';
    },
  },
];

/**
 * Negative cases for the draw-game rules.
 *
 * Two fixtures rather than one, because the draw kinds are where the rules
 * differ: a monotonic paytable is meaningless for a wheel, whose segments have
 * no better-or-worse ordering, and a wheel's segment art is meaningless for
 * keno, which draws numbers. Each case names the fixture it needs.
 */
interface DrawNegativeCase extends NegativeCase {
  readonly fixture:
    'keno-10-spot' | 'wheel-of-embers' | 'roulette-single-zero' | 'dice-3d10' | 'bingo-5x5';
}

const DRAW_GAME_CASES: readonly DrawNegativeCase[] = [
  {
    code: 'DRAW_PAYOUTS_INCOMPLETE',
    fixture: 'keno-10-spot',
    label: 'a config leaves an enumerated outcome unpriced',
    pointer: 'math.rtpConfigs[0].payouts',
    mutate: (spec) => {
      arr(spec, 'math', 'rtpConfigs', 0, 'payouts').pop();
    },
  },
  {
    code: 'DRAW_PAYOUT_UNKNOWN_OUTCOME',
    fixture: 'keno-10-spot',
    label: 'a config prices an outcome the draw cannot produce',
    pointer: (spec) =>
      `math.rtpConfigs[0].payouts[${String(arr(spec, 'math', 'rtpConfigs', 0, 'payouts').length)}].outcomeId`,
    mutate: (spec) => {
      arr(spec, 'math', 'rtpConfigs', 0, 'payouts').push({ outcomeId: 'hit-99', multiplierX: 1 });
    },
  },
  {
    code: 'DRAW_PAYOUT_EXCEEDS_MAX_WIN_CAP',
    fixture: 'wheel-of-embers',
    label: 'a payout is larger than the cap that would clip it',
    pointer: 'math.rtpConfigs[0].payouts[4].multiplierX',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0, 'payouts', 4).multiplierX = 500;
    },
  },
  {
    code: 'DRAW_PAYS_NOTHING',
    fixture: 'wheel-of-embers',
    label: 'a config prices every outcome at zero',
    pointer: 'math.rtpConfigs[0].payouts',
    mutate: (spec) => {
      for (const payout of arr(spec, 'math', 'rtpConfigs', 0, 'payouts')) {
        (payout as Record<string, unknown>).multiplierX = 0;
      }
    },
  },
  {
    code: 'DRAW_PAYOUT_OFF_STEP',
    fixture: 'wheel-of-embers',
    label: 'a payout is not a whole number of the granularity it claims',
    pointer: 'math.rtpConfigs[0].payouts[0].multiplierX',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0, 'payouts', 0).multiplierX = 0.7;
    },
  },
  {
    code: 'DRAW_PAYTABLE_NOT_MONOTONIC',
    fixture: 'keno-10-spot',
    label: 'a keno paytable pays less for a better result',
    pointer: 'math.rtpConfigs[0].payouts',
    mutate: (spec) => {
      // Six hits made worse than five. The solver produces exactly this shape
      // when squeezed onto a low target, so it is not a hypothetical mutation.
      at(spec, 'math', 'rtpConfigs', 0, 'payouts', 6).multiplierX = 1;
    },
  },
  {
    code: 'DRAW_SEGMENT_ID_DUPLICATE',
    fixture: 'wheel-of-embers',
    label: 'two wheel segments share an id',
    pointer: 'draw.segments[1].id',
    mutate: (spec) => {
      at(spec, 'draw', 'segments', 1).id = 'ember-1';
    },
  },
  {
    code: 'DRAW_KENO_PICKS_EXCEED_POPULATION',
    fixture: 'keno-10-spot',
    label: 'a keno draw holds more numbers than exist',
    pointer: 'draw.picks',
    mutate: (spec) => {
      at(spec, 'draw').population = 8;
    },
  },
  {
    code: 'DRAW_WHEEL_SEGMENT_ART_MISSING',
    fixture: 'wheel-of-embers',
    label: 'a wheel segment renders with a symbol that does not exist',
    pointer: 'draw.segments[0].symbolId',
    mutate: (spec) => {
      at(spec, 'draw', 'segments', 0).symbolId = 'NOPE';
    },
  },
  {
    code: 'DRAW_ROULETTE_BET_ALWAYS_WINS',
    fixture: 'roulette-single-zero',
    label: 'a roulette bet covers every pocket on the wheel',
    pointer: 'draw.bets[1].pockets',
    mutate: (spec) => {
      at(spec, 'draw', 'bets', 1).pockets = Array.from({ length: 37 }, (_, i) => i);
    },
  },
  {
    code: 'DRAW_ROULETTE_POCKET_OFF_WHEEL',
    fixture: 'roulette-single-zero',
    label: 'a roulette bet names a pocket the wheel does not have',
    pointer: 'draw.bets[0].pockets[0]',
    mutate: (spec) => {
      arr(spec, 'draw', 'bets', 0, 'pockets')[0] = 37;
    },
  },
  {
    code: 'DRAW_ROULETTE_POCKET_REPEATED',
    fixture: 'roulette-single-zero',
    label: 'a roulette bet names the same pocket twice',
    pointer: 'draw.bets[2].pockets',
    mutate: (spec) => {
      // Twelve entries, eleven pockets: the enumeration would price a dozen
      // while the cloth showed eleven chips.
      const pockets = arr(spec, 'draw', 'bets', 2, 'pockets');
      pockets[1] = pockets[0];
    },
  },
  {
    code: 'DRAW_SEGMENT_ID_DUPLICATE',
    fixture: 'roulette-single-zero',
    label: 'two roulette bets share an id',
    pointer: 'draw.bets[1].id',
    mutate: (spec) => {
      at(spec, 'draw', 'bets', 1).id = 'straight';
    },
  },
  {
    code: 'DRAW_PAYOUT_EXCEEDS_MAX_WIN_CAP',
    fixture: 'dice-3d10',
    label: 'a dice payout is larger than the cap that would clip it',
    pointer: 'math.rtpConfigs[0].payouts[0].multiplierX',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0, 'payouts', 0).multiplierX = 9000;
    },
  },
  {
    code: 'DRAW_BINGO_CELL_OFF_CARD',
    fixture: 'bingo-5x5',
    label: 'a bingo pattern uses a cell the card does not have',
    pointer: 'draw.patterns[0].cells[3]',
    mutate: (spec) => {
      arr(spec, 'draw', 'patterns', 0, 'cells')[3] = 40;
    },
  },
  {
    code: 'DRAW_BINGO_CARD_NOT_RECTANGULAR',
    fixture: 'bingo-5x5',
    label: 'a bingo card does not divide into whole rows',
    pointer: 'draw.cardCols',
    mutate: (spec) => {
      // 25 cells in rows of 4 leaves a row of one, and every pattern the author
      // laid out by eye — corners, middle row — lands somewhere else.
      at(spec, 'draw').cardCols = 4;
    },
  },
  {
    code: 'DRAW_BINGO_PRECEDENCE_INVERTED',
    fixture: 'bingo-5x5',
    label: 'a bingo pattern pays more than one that outranks it',
    pointer: 'math.rtpConfigs[0].payouts',
    mutate: (spec) => {
      // Middle row made richer than four corners, which always beats it to the
      // pay — money the player can complete and never receive.
      at(spec, 'math', 'rtpConfigs', 0, 'payouts', 1).multiplierX = 400;
    },
  },
  {
    code: 'DRAW_GAME_DEFAULT_CONFIG_MISSING',
    fixture: 'keno-10-spot',
    label: 'defaultRtpConfig names a config that is not declared',
    pointer: 'math.defaultRtpConfig',
    mutate: (spec) => {
      at(spec, 'math').defaultRtpConfig = 'no-such-config';
    },
  },
];

describe('draw-game semantic validation', () => {
  it.each(DRAW_GAME_CASES.map((c) => [c.code, c.label, c] as const))(
    '%s rejects when %s',
    (code, _label, testCase) => {
      const spec = cloneExample(testCase.fixture);
      const expected =
        typeof testCase.pointer === 'function' ? testCase.pointer(spec) : testCase.pointer;
      testCase.mutate(spec);

      const result = validateGameSpec(spec);
      expect(result.ok, `expected ${code} to reject this spec`).toBe(false);
      if (result.ok) return;
      expect(
        result.stage,
        'the mutation must stay structurally valid so the semantic layer is what rejects it',
      ).toBe('semantic');

      const matching = result.issues.filter((issue) => issue.code === code);
      expect(
        matching.map((issue) => pointer(issue.path)),
        `no ${code} issue found; got: ${result.issues.map((i) => `${i.code}@${pointer(i.path)}`).join(', ')}`,
      ).toContain(expected);
    },
  );

  it.each(['keno-10-spot', 'wheel-of-embers', 'roulette-single-zero', 'dice-3d10', 'bingo-5x5'])(
    'accepts the unmodified %s fixture',
    (name) => {
      expect(validateGameSpec(cloneExample(name)).ok).toBe(true);
    },
  );
});

describe('instant-win semantic validation', () => {
  it.each(INSTANT_WIN_CASES.map((c) => [c.code, c.label, c] as const))(
    '%s rejects when %s',
    (code, _label, testCase) => {
      const spec = cloneExample('scratch-3x3');
      const expected =
        typeof testCase.pointer === 'function' ? testCase.pointer(spec) : testCase.pointer;
      testCase.mutate(spec);

      const result = validateGameSpec(spec);
      expect(result.ok, `expected ${code} to reject this spec`).toBe(false);
      if (result.ok) return;
      expect(result.stage).toBe('semantic');

      const matching = result.issues.filter((issue) => issue.code === code);
      expect(
        matching.map((issue) => pointer(issue.path)),
        `no ${code} issue found; got: ${result.issues.map((i) => `${i.code}@${pointer(i.path)}`).join(', ')}`,
      ).toContain(expected);
    },
  );

  it('accepts the unmodified fixture', () => {
    expect(validateGameSpec(cloneExample('scratch-3x3')).ok).toBe(true);
  });
});

describe('semantic validation', () => {
  it.each(NEGATIVE_CASES.map((c) => [c.code, c.label, c] as const))(
    '%s rejects when %s',
    (code, _label, testCase) => {
      const spec = cloneExample('classic-5x3');
      // Resolved before the mutation, so a pointer may refer to the pre-mutation size.
      const expected =
        typeof testCase.pointer === 'function' ? testCase.pointer(spec) : testCase.pointer;
      testCase.mutate(spec);

      const result = validateGameSpec(spec);
      expect(result.ok, `expected ${code} to reject this spec`).toBe(false);
      if (result.ok) return;

      expect(
        result.stage,
        'the mutation must stay structurally valid so the semantic layer is what rejects it',
      ).toBe('semantic');

      const matching = result.issues.filter((issue) => issue.code === code);
      expect(
        matching.map((issue) => pointer(issue.path)),
        `no ${code} issue found; got: ${result.issues.map((i) => `${i.code}@${pointer(i.path)}`).join(', ')}`,
      ).toContain(expected);
    },
  );

  it('has a negative case for every registered rule', () => {
    const covered = new Set(
      [...NEGATIVE_CASES, ...INSTANT_WIN_CASES, ...DRAW_GAME_CASES].map((c) => c.code),
    );
    const uncovered = SEMANTIC_RULE_CODES.filter((code) => !covered.has(code));
    expect(uncovered, 'every semantic rule needs at least one negative case').toEqual([]);
  });

  it('has no negative case for a rule that does not exist', () => {
    const registered = new Set<string>(SEMANTIC_RULE_CODES);
    const orphans = [...NEGATIVE_CASES, ...INSTANT_WIN_CASES, ...DRAW_GAME_CASES]
      .map((c) => c.code)
      .filter((code) => !registered.has(code));
    expect(orphans).toEqual([]);
  });

  it('exceeds the S1 minimum of 15 negative cases', () => {
    expect(NEGATIVE_CASES.length).toBeGreaterThanOrEqual(15);
  });
});
