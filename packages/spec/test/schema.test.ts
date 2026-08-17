import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/canonical';
import { asReelSlot, betUnits, getRtpConfig, totalBetMinor } from '../src/accessors';
import { pointer, validateGameSpec } from '../src/validate';
import { arr, at, cloneExample, loadExample, type RawSpec } from './helpers';

describe('example specs', () => {
  it.each(['classic-5x3', 'minimal-3x3'])('%s validates', (name) => {
    const result = validateGameSpec(loadExample(name));
    if (!result.ok) {
      throw new Error(
        `${name} failed ${result.stage} validation:\n` +
          result.issues.map((i) => `  ${i.code} at ${pointer(i.path)}: ${i.message}`).join('\n'),
      );
    }
    expect(result.spec.id).toBe(name);
  });

  it('classic-5x3 has the shape the brief asks for', () => {
    const result = validateGameSpec(loadExample('classic-5x3'));
    if (!result.ok) throw new Error('classic-5x3 must validate');
    const spec = asReelSlot(result.spec);

    expect(spec.grid).toEqual({ rows: 3, cols: 5 });
    expect(betUnits(spec)).toBe(20);
    expect(totalBetMinor(spec)).toBe(100);
    expect(spec.features.freeSpins?.retrigger.enabled).toBe(true);
    expect(spec.markets.map((m) => m.id)).toEqual(['UKGC', 'US-CLASS2']);
    expect(spec.markets[0]?.outcome.mode).toBe('live-rng');
    expect(spec.markets[1]?.outcome.mode).toBe('pool');

    const config = getRtpConfig(spec, 'standard-9650');
    expect(config.baseStrips).toHaveLength(5);
    expect(config.freeSpinStrips).toHaveLength(5);
    expect(config.targetRtpBps).toBe(9650);
  });

  it('minimal-3x3 exercises the no-feature path on a different grid', () => {
    const result = validateGameSpec(loadExample('minimal-3x3'));
    if (!result.ok) throw new Error('minimal-3x3 must validate');
    expect(asReelSlot(result.spec).grid).toEqual({ rows: 3, cols: 3 });
    expect(asReelSlot(result.spec).features.freeSpins).toBeUndefined();
    expect(betUnits(asReelSlot(result.spec))).toBe(5);
  });

  it('applies declared defaults (paysOn, toleranceBps, useStripSet, required)', () => {
    const raw = cloneExample('classic-5x3');
    delete at(raw, 'paytable', 0).paysOn;
    delete at(raw, 'math', 'rtpConfigs', 0).toleranceBps;
    delete at(raw, 'features', 'freeSpins').useStripSet;
    delete at(raw, 'sound', 0).required;

    const result = validateGameSpec(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(asReelSlot(result.spec).paytable[0]?.paysOn).toBe('line');
    expect(result.spec.math.rtpConfigs[0]?.toleranceBps).toBe(5);
    expect(asReelSlot(result.spec).features.freeSpins?.useStripSet).toBe('freeSpin');
    expect(result.spec.sound[0]?.required).toBe(false);
  });
});

interface StructuralCase {
  readonly label: string;
  readonly pointer: string;
  readonly mutate: (spec: RawSpec) => void;
}

const STRUCTURAL_CASES: readonly StructuralCase[] = [
  {
    label: 'an unknown top-level key (strict objects reject silent typos)',
    pointer: 'maxWin',
    mutate: (spec) => {
      spec.maxWin = 5000;
    },
  },
  {
    label: 'the wrong spec version',
    pointer: 'specVersion',
    mutate: (spec) => {
      spec.specVersion = '0.9.0';
    },
  },
  {
    label: 'a grid with zero rows',
    pointer: 'grid.rows',
    mutate: (spec) => {
      at(spec, 'grid').rows = 0;
    },
  },
  {
    label: 'a fractional payout',
    pointer: 'paytable[0].payouts.3',
    mutate: (spec) => {
      at(spec, 'paytable', 0, 'payouts')['3'] = 5.5;
    },
  },
  {
    label: 'a payout key that is not a symbol count',
    pointer: 'paytable[0].payouts.three',
    mutate: (spec) => {
      at(spec, 'paytable', 0, 'payouts').three = 5;
    },
  },
  {
    label: 'a malformed hex colour',
    pointer: 'art.palette.primary',
    mutate: (spec) => {
      at(spec, 'art', 'palette').primary = 'goldenrod';
    },
  },
  {
    label: 'a game id that is not a slug',
    pointer: 'id',
    mutate: (spec) => {
      spec.id = 'Classic_5x3';
    },
  },
  {
    label: 'a lowercase market id',
    pointer: 'markets[0].id',
    mutate: (spec) => {
      at(spec, 'markets', 0).id = 'ukgc';
    },
  },
  {
    label: 'a pool smaller than the 1000-ticket floor',
    pointer: 'markets[1].outcome.poolSize',
    mutate: (spec) => {
      at(spec, 'markets', 1, 'outcome').poolSize = 10;
    },
  },
  {
    label: 'a compliance spin count that is not an integer literal',
    pointer: 'markets[0].compliance.simSpins',
    mutate: (spec) => {
      at(spec, 'markets', 0, 'compliance').simSpins = 'lots';
    },
  },
  {
    label: 'an RTP target above the 99.90% ceiling',
    pointer: 'math.rtpConfigs[0].targetRtpBps',
    mutate: (spec) => {
      at(spec, 'math', 'rtpConfigs', 0).targetRtpBps = 10500;
    },
  },
  {
    label: 'a reel strip shorter than three cells',
    pointer: 'math.rtpConfigs[0].baseStrips[0]',
    mutate: (spec) => {
      arr(spec, 'math', 'rtpConfigs', 0, 'baseStrips')[0] = ['J', 'Q'];
    },
  },
  {
    label: 'an unknown outcome mode',
    pointer: 'markets[0].outcome.mode',
    mutate: (spec) => {
      at(spec, 'markets', 0, 'outcome').mode = 'server-seeded';
    },
  },
  {
    label: 'a symbol id that is not uppercase',
    pointer: 'symbols[0].id',
    mutate: (spec) => {
      at(spec, 'symbols', 0).id = 'jack';
    },
  },
];

describe('structural validation', () => {
  it.each(STRUCTURAL_CASES.map((c) => [c.label, c] as const))('rejects %s', (_label, testCase) => {
    const spec = cloneExample('classic-5x3');
    testCase.mutate(spec);

    const result = validateGameSpec(spec);
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.stage).toBe('structural');
    expect(
      result.issues.map((i) => pointer(i.path)),
      `issues were: ${result.issues.map((i) => `${i.code}@${pointer(i.path)}`).join(', ')}`,
    ).toContain(testCase.pointer);
  });

  it('rejects a value that is not an object at all', () => {
    for (const input of [null, 42, 'spec', [], undefined]) {
      expect(validateGameSpec(input).ok).toBe(false);
    }
  });
});

describe('canonical serialization', () => {
  it('is stable under key reordering', () => {
    const spec = loadExample('classic-5x3') as Record<string, unknown>;
    const reordered = Object.fromEntries(Object.entries(spec).reverse());
    expect(canonicalJson(reordered)).toBe(canonicalJson(spec));
  });

  it('preserves array order', () => {
    expect(canonicalJson({ a: [3, 1, 2] })).toBe('{"a":[3,1,2]}');
  });

  it('refuses values that cannot round-trip', () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(/non-finite/);
    expect(() => canonicalJson({ a: 1n })).toThrow(/bigint/);
  });

  it('drops undefined rather than emitting a hole', () => {
    expect(canonicalJson({ b: 1, a: undefined })).toBe('{"b":1}');
  });
});
