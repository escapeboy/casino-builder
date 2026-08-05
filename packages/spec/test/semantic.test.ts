import { describe, expect, it } from 'vitest';
import { SEMANTIC_RULE_CODES, type SemanticRuleCode } from '../src/semantic';
import { pointer, validateGameSpec } from '../src/validate';
import { arr, at, cloneExample, type RawSpec } from './helpers';

interface NegativeCase {
  readonly code: SemanticRuleCode;
  readonly label: string;
  /** The exact node the validator must point at. */
  readonly pointer: string;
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
    pointer: 'art.assetSlots[12].id',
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
    code: 'MAX_WIN_CAP_BELOW_TOP_PAY',
    label: 'the win cap is below a single top award',
    pointer: 'math.rtpConfigs[0].maxWinCapX',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0).maxWinCapX = 10;
    },
  },
];

describe('semantic validation', () => {
  it.each(NEGATIVE_CASES.map((c) => [c.code, c.label, c] as const))(
    '%s rejects when %s',
    (code, _label, testCase) => {
      const spec = cloneExample('classic-5x3');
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
      ).toContain(testCase.pointer);
    },
  );

  it('has a negative case for every registered rule', () => {
    const covered = new Set(NEGATIVE_CASES.map((c) => c.code));
    const uncovered = SEMANTIC_RULE_CODES.filter((code) => !covered.has(code));
    expect(uncovered, 'every semantic rule needs at least one negative case').toEqual([]);
  });

  it('has no negative case for a rule that does not exist', () => {
    const registered = new Set<string>(SEMANTIC_RULE_CODES);
    const orphans = NEGATIVE_CASES.map((c) => c.code).filter((code) => !registered.has(code));
    expect(orphans).toEqual([]);
  });

  it('exceeds the S1 minimum of 15 negative cases', () => {
    expect(NEGATIVE_CASES.length).toBeGreaterThanOrEqual(15);
  });
});
