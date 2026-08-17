import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { InvalidSeedError, createRng, isValidSeed, seedFromString } from '../src/rng';

/* -------------------------------------------------------- bigint reference */

const MASK = (1n << 64n) - 1n;

function rotl(x: bigint, k: bigint): bigint {
  return ((x << k) | (x >> (64n - k))) & MASK;
}

/**
 * xoshiro256** transcribed straight from Blackman & Vigna, in bigint.
 * Slow and obviously correct — exactly what the fast Uint32 implementation
 * needs to be measured against.
 */
function referenceRng(seedHex: string): () => number {
  const s = [0n, 1n, 2n, 3n].map((i) =>
    BigInt(`0x${seedHex.slice(Number(i) * 16, Number(i) * 16 + 16)}`),
  );
  return () => {
    const result = (rotl((s[1]! * 5n) & MASK, 7n) * 9n) & MASK;
    const t = (s[1]! << 17n) & MASK;
    s[2] = s[2]! ^ s[0]!;
    s[3] = s[3]! ^ s[1]!;
    s[1] = s[1]! ^ s[2];
    s[0] = s[0]! ^ s[3];
    s[2] = s[2] ^ t;
    s[3] = rotl(s[3], 45n);
    return Number(result >> 32n);
  };
}

const SEED_A = '0123456789abcdeffedcba9876543210000102030405060708090a0b0c0d0e0f';
const SEED_B = 'deadbeefcafebabe1337c0de00c0ffee8badf00dfeedfacedeadc0de12345678';

describe('xoshiro256**', () => {
  it.each([SEED_A, SEED_B, '0'.repeat(63) + '1'])(
    'matches the bigint reference for 5000 draws (seed %s)',
    (seed) => {
      const fast = createRng(seed);
      const reference = referenceRng(seed);
      for (let i = 0; i < 5000; i++) {
        const expected = reference();
        const actual = fast.nextUint32();
        if (actual !== expected) {
          throw new Error(
            `diverged at draw ${String(i)}: fast=${String(actual)} reference=${String(expected)}`,
          );
        }
      }
    },
  );

  it('serializes and resumes mid-stream', () => {
    const a = createRng(SEED_A);
    for (let i = 0; i < 137; i++) a.nextUint32();

    const resumed = createRng(a.state());
    const continued = Array.from({ length: 50 }, () => a.nextUint32());
    expect(Array.from({ length: 50 }, () => resumed.nextUint32())).toEqual(continued);
  });

  it('clones without sharing state', () => {
    const a = createRng(SEED_B);
    a.nextUint32();
    const b = a.clone();
    const fromA = Array.from({ length: 20 }, () => a.nextUint32());
    const fromB = Array.from({ length: 20 }, () => b.nextUint32());
    expect(fromB).toEqual(fromA);
    // advancing the clone must not move the original
    b.nextUint32();
    expect(a.state()).not.toBe(b.state());
  });

  it('rejects malformed and degenerate seeds', () => {
    expect(() => createRng('too-short')).toThrow(InvalidSeedError);
    expect(() => createRng('0'.repeat(64))).toThrow(/all zeroes/);
    expect(() => createRng('g'.repeat(64))).toThrow(InvalidSeedError);
    expect(() => createRng('A'.repeat(64))).not.toThrow(); // uppercase is normalised
  });

  it('state round-trips as 64 lowercase hex', () => {
    const rng = createRng(SEED_A);
    expect(rng.state()).toBe(SEED_A);
    rng.nextUint32();
    expect(rng.state()).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('nextBelow', () => {
  it('stays in range for every bound it is given', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5000 }), (bound) => {
        const rng = createRng(SEED_A);
        for (let i = 0; i < 200; i++) {
          const value = rng.nextBelow(bound);
          expect(Number.isInteger(value)).toBe(true);
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThan(bound);
        }
      }),
      { numRuns: 40 },
    );
  });

  it('rejects nonsense bounds', () => {
    const rng = createRng(SEED_A);
    expect(() => rng.nextBelow(0)).toThrow(RangeError);
    expect(() => rng.nextBelow(-3)).toThrow(RangeError);
    expect(() => rng.nextBelow(2.5)).toThrow(RangeError);
  });

  it('is close to uniform (chi-square over 50 buckets, 200k draws)', () => {
    const buckets = 50;
    const draws = 200_000;
    const counts = new Int32Array(buckets);
    const rng = createRng(SEED_B);
    for (let i = 0; i < draws; i++) counts[rng.nextBelow(buckets)]! += 1;

    const expected = draws / buckets;
    let chiSquare = 0;
    for (const observed of counts) {
      chiSquare += ((observed - expected) * (observed - expected)) / expected;
    }
    // 49 df, p=0.001 critical value is ~85.4. A deterministic seed makes this
    // a fixed assertion rather than a flaky one.
    expect(chiSquare).toBeLessThan(85.4);
  });
});

describe('seedFromString', () => {
  it('produces valid, stable, distinct seeds', () => {
    const labels = ['classic-5x3', 'classic-5x4', 'r0123456789abcdef', '', 'a'];
    const seeds = labels.map(seedFromString);
    for (const seed of seeds) {
      expect(isValidSeed(seed)).toBe(true);
      expect(seed).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(new Set(seeds).size).toBe(labels.length);
    expect(seeds).toEqual(labels.map(seedFromString));
  });

  it('avalanches on a one-character change', () => {
    const a = seedFromString('round-0000');
    const b = seedFromString('round-0001');
    const differing = [...a].filter((ch, i) => ch !== b[i]).length;
    expect(differing).toBeGreaterThan(40);
  });
});
