import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec, validateGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import { authorSpec, generatePaylines } from '../src/author';
import { BriefParseError, parseBrief } from '../src/brief';
import { buildGame } from '../src/build';
import { StageError, healingLoop, parseFailureLines, type StageFailure } from '../src/healing';

const CLASSIC: ReelSlotSpec = asReelSlot(parseGameSpec(classicJson));
const OUT = resolve(import.meta.dirname, '../../../tmp/orchestrator-test');
const BRIEF_PATH = resolve(import.meta.dirname, '../../../briefs/frost-vault.md');

/** Cross-check size for tests: enough to be a real check, small enough to be fast. */
const TEST_CROSS_CHECK = 4_000_000;

describe('brief parsing', () => {
  it('reads the fenced json block out of a document', () => {
    const brief = parseBrief(readFileSync(BRIEF_PATH, 'utf8'));
    expect(brief.id).toBe('frost-vault');
    expect(brief.symbols.length).toBeGreaterThan(4);
  });

  it('accepts a bare json brief too', () => {
    const brief = parseBrief(readFileSync(BRIEF_PATH, 'utf8'));
    expect(parseBrief(JSON.stringify(brief)).id).toBe(brief.id);
  });

  it('rejects a document with no json block', () => {
    expect(() => parseBrief('# just prose\n\nno block here')).toThrow(BriefParseError);
  });

  it('rejects a block that is not a brief', () => {
    expect(() => parseBrief('```json\n{"id":"x"}\n```')).toThrow(/not a valid brief/);
  });
});

describe('spec authoring', () => {
  it('produces a spec that validates', () => {
    const spec = authorSpec(parseBrief(readFileSync(BRIEF_PATH, 'utf8')));
    const result = validateGameSpec(spec);
    expect(result.ok, result.ok ? '' : JSON.stringify(result.issues, null, 2)).toBe(true);
  });

  it('derives asset slots for every symbol', () => {
    const spec = authorSpec(parseBrief(readFileSync(BRIEF_PATH, 'utf8')));
    const slots = new Set(spec.art.assetSlots.map((s) => s.id));
    for (const symbol of spec.symbols) expect(slots.has(symbol.assetSlot)).toBe(true);
  });

  it.each([
    [3, 5, 20],
    [3, 3, 5],
    [4, 3, 12],
    [4, 6, 30],
  ])('generates %i x %i paylines (%i of them), all distinct and in bounds', (rows, cols, count) => {
    const lines = generatePaylines(rows, cols, count);
    expect(lines).toHaveLength(count);
    expect(new Set(lines.map((l) => l.positions.join(','))).size).toBe(count);
    for (const line of lines) {
      expect(line.positions).toHaveLength(cols);
      for (const row of line.positions) {
        expect(row).toBeGreaterThanOrEqual(0);
        expect(row).toBeLessThan(rows);
      }
    }
    // Straight rows come first: they are the lines a player actually reads.
    expect(lines[0]?.positions.every((r) => r === 0)).toBe(true);
  });

  it('is deterministic', () => {
    const brief = parseBrief(readFileSync(BRIEF_PATH, 'utf8'));
    expect(JSON.stringify(authorSpec(brief))).toBe(JSON.stringify(authorSpec(brief)));
  });
});

describe('the healing loop', () => {
  const failure = (check: string): StageFailure => ({
    stage: 'test',
    check,
    location: 'x',
    expected: 'a',
    actual: 'b',
    suggestedFix: 'c',
  });

  it('returns immediately when the stage succeeds', async () => {
    const result = await healingLoop({ run: () => Promise.resolve(42), repair: () => 'unused' });
    expect(result.ok).toBe(true);
    expect(result.value).toBe(42);
    expect(result.attempts).toEqual([]);
  });

  it('repairs and retries', async () => {
    let attempts = 0;
    const result = await healingLoop({
      run: () => {
        attempts++;
        if (attempts < 3) return Promise.reject(new StageError([failure('bad')]));
        return Promise.resolve('healed');
      },
      repair: () => 'patched',
    });
    expect(result.ok).toBe(true);
    expect(result.value).toBe('healed');
    expect(result.attempts).toHaveLength(2);
  });

  it('stops immediately when no repair is available, instead of burning the budget', async () => {
    let runs = 0;
    const result = await healingLoop({
      run: () => {
        runs++;
        return Promise.reject(new StageError([failure('unrepairable')]));
      },
      repair: () => null,
    });
    expect(result.ok).toBe(false);
    // One run, one refusal to repair — not five identical failures.
    expect(runs).toBe(1);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.repaired).toBe(false);
  });

  it('is bounded and never loops silently', async () => {
    let runs = 0;
    const result = await healingLoop({
      maxAttempts: 5,
      run: () => {
        runs++;
        return Promise.reject(new StageError([failure('always')]));
      },
      repair: () => 'tried something',
    });
    expect(result.ok).toBe(false);
    expect(runs).toBe(5);
    expect(result.attempts).toHaveLength(5);
    expect(result.attempts[4]?.note).toMatch(/budget exhausted/);
    expect(result.failures).toHaveLength(1);
  });

  it('parses structured failure lines from a tool', () => {
    const failures = parseFailureLines(
      'noise\nSLOTFORGE_FAILURE {"stage":"s04","check":"tickets-hash","location":"p","expected":"a","actual":"b"}\n',
      'fallback',
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]?.check).toBe('tickets-hash');
  });

  it('reports a malformed failure line rather than dropping it', () => {
    const failures = parseFailureLines('SLOTFORGE_FAILURE not-json\n', 'stage');
    expect(failures[0]?.check).toBe('malformed-failure-line');
  });
});

describe('a full build', () => {
  it('builds classic-5x3 for both markets with no intervention', async () => {
    const result = await buildGame({
      spec: CLASSIC,
      outRoot: join(OUT, 'full'),
      crossCheckSpins: TEST_CROSS_CHECK,
    });

    expect(result.ok, JSON.stringify(result.failures, null, 2)).toBe(true);
    expect(result.markets.map((m) => m.market).sort()).toEqual(['UKGC', 'US-CLASS2']);

    const ukgc = result.markets.find((m) => m.market === 'UKGC');
    const class2 = result.markets.find((m) => m.market === 'US-CLASS2');

    // The outcome-source fork: one market ships a pool, the other does not.
    expect(ukgc?.outcomeMode).toBe('live-rng');
    expect(ukgc?.poolHash).toBeNull();
    expect(class2?.outcomeMode).toBe('pool');
    expect(class2?.poolHash).toMatch(/^[0-9a-f]{64}$/);

    // Every market gate passed.
    for (const market of result.markets) {
      expect(market.gateResults.length).toBeGreaterThan(0);
      expect(market.gateResults.filter((g) => !g.ok)).toEqual([]);
    }

    // Distinct build hashes: the markets are genuinely different artefacts.
    expect(ukgc?.buildHash).not.toBe(class2?.buildHash);

    const dir = join(OUT, 'full', 'classic-5x3');
    for (const file of ['spec.json', 'compliance.json', 'provenance.jsonl', 'assets/pack.json']) {
      expect(existsSync(join(dir, file)), `${file} missing`).toBe(true);
    }
    expect(existsSync(join(dir, 'UKGC/build.json'))).toBe(true);
    expect(existsSync(join(dir, 'US-CLASS2/build.json'))).toBe(true);

    // The compliance package is complete and internally consistent.
    const compliance = JSON.parse(readFileSync(join(dir, 'compliance.json'), 'utf8')) as {
      specHash: string;
      rtpReports: { analytic: { inTolerance: boolean }; crossCheck: { agrees: boolean } }[];
      markets: { id: string; buildHash: string }[];
    };
    expect(compliance.specHash).toBe(result.specHash);
    expect(compliance.rtpReports).toHaveLength(1);
    expect(compliance.rtpReports[0]?.analytic.inTolerance).toBe(true);
    expect(compliance.rtpReports[0]?.crossCheck.agrees).toBe(true);
    expect(compliance.markets.map((m) => m.id).sort()).toEqual(['UKGC', 'US-CLASS2']);

    // Provenance records every stage, in order.
    const provenance = readFileSync(join(dir, 'provenance.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { stage: string; seq: number });
    expect(provenance.map((p) => p.stage)).toContain('author');
    expect(provenance.map((p) => p.stage)).toContain('math');
    expect(provenance.map((p) => p.stage)).toContain('assets');
    expect(provenance.map((p) => p.stage)).toContain('compliance');
    expect(provenance.map((p) => p.seq)).toEqual(provenance.map((_, i) => i));

    rmSync(join(OUT, 'full'), { recursive: true, force: true });
  }, 600_000);

  it('builds only the markets it is asked for', async () => {
    const result = await buildGame({
      spec: CLASSIC,
      markets: ['UKGC'],
      outRoot: join(OUT, 'one'),
      crossCheckSpins: TEST_CROSS_CHECK,
    });
    expect(result.ok).toBe(true);
    expect(result.markets.map((m) => m.market)).toEqual(['UKGC']);
    rmSync(join(OUT, 'one'), { recursive: true, force: true });
  }, 600_000);

  it('fails loudly on a market it does not have', async () => {
    const result = await buildGame({
      spec: CLASSIC,
      markets: ['ATLANTIS'],
      outRoot: join(OUT, 'nope'),
      crossCheckSpins: TEST_CROSS_CHECK,
    });
    expect(result.ok).toBe(false);
    expect(result.failures[0]?.check).toBe('no-market-selected');
    rmSync(join(OUT, 'nope'), { recursive: true, force: true });
  }, 600_000);
});

describe('self-healing', () => {
  /**
   * Strips the feature's trigger symbol off all but one reel.
   *
   * This is the strip error the pipeline actually produces a failure for: the
   * spec stays structurally valid, but `FEATURE_TRIGGER_UNREACHABLE` fires
   * because the feature can never fire.
   */
  function breakTriggerReachability(spec: ReelSlotSpec): ReelSlotSpec {
    const rtpConfigs = spec.math.rtpConfigs.map((config) => ({
      ...config,
      baseStrips: config.baseStrips.map((strip, reel) =>
        reel === 0 ? [...strip] : strip.map((s) => (s === 'SC' ? 'J' : s)),
      ),
    }));
    return { ...spec, math: { ...spec.math, rtpConfigs } };
  }

  it('recovers from a deliberate strip error in exactly one iteration', async () => {
    const broken = breakTriggerReachability(CLASSIC);

    // The injected fault is real: the spec is structurally fine but semantically
    // broken, so this proves nothing unless validation actually rejects it.
    const check = validateGameSpec(broken);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.stage).toBe('semantic');
      expect(check.issues.map((i) => i.code)).toContain('FEATURE_TRIGGER_UNREACHABLE');
    }

    const result = await buildGame({
      spec: broken,
      markets: ['UKGC'],
      outRoot: join(OUT, 'healing'),
      crossCheckSpins: TEST_CROSS_CHECK,
    });

    expect(result.ok, JSON.stringify(result.failures, null, 2)).toBe(true);

    const math = result.healing.find((h) => h.stage.startsWith('math:'));
    expect(math, 'the maths stage should have recorded a healing attempt').toBeDefined();
    expect(math?.attempts, 'exactly one self-healing iteration').toHaveLength(1);
    expect(math?.attempts[0]?.repaired).toBe(true);
    expect(math?.attempts[0]?.failures.map((f) => f.check)).toContain(
      'FEATURE_TRIGGER_UNREACHABLE',
    );

    // And it still converged afterwards.
    expect(result.rtpReports).toHaveLength(1);
    expect(result.rtpReports[0]?.analytic.inTolerance).toBe(true);
    expect(validateGameSpec(result.spec).ok).toBe(true);

    rmSync(join(OUT, 'healing'), { recursive: true, force: true });
  }, 600_000);
});
