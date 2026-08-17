/**
 * xoshiro256** — the single source of randomness in SlotForge.
 *
 * Implemented on 32-bit halves rather than `bigint`: the simulator drives this
 * ~6x10^8 times for a 10^8-spin run, and BigInt arithmetic is roughly two
 * orders of magnitude slower than the Uint32 path. `test/rng.test.ts` pins this
 * implementation against a straight-from-the-paper `bigint` reference, so the
 * fast version can never quietly diverge from the algorithm it claims to be.
 *
 * State is exactly 256 bits and serializes as 64 lowercase hex characters —
 * which is also the seed format, so a seed and a resumable state are the same
 * kind of thing.
 */

export interface Rng {
  /** Next 64-bit output, truncated to its high 32 bits. Advances the generator once. */
  nextUint32(): number;
  /** Uniform integer in `[0, bound)`. Unbiased (rejection sampling), so deterministic. */
  nextBelow(bound: number): number;
  /** Current state as 64 lowercase hex characters. Round-trips through {@link createRng}. */
  state(): string;
  /** Independent copy positioned at the same point in the stream. */
  clone(): Rng;
}

export const SEED_HEX_LENGTH = 64;

const HEX_RE = /^[0-9a-f]{64}$/;

export class InvalidSeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSeedError';
  }
}

/** Parses 64 hex chars into 8 uint32 words (s0hi, s0lo, s1hi, s1lo, ...). */
function parseSeed(seedHex: string): Uint32Array {
  const seed = seedHex.toLowerCase();
  if (!HEX_RE.test(seed)) {
    throw new InvalidSeedError(
      `seed must be ${String(SEED_HEX_LENGTH)} hex characters, got ${JSON.stringify(seedHex)}`,
    );
  }
  const words = new Uint32Array(8);
  for (let i = 0; i < 8; i++) {
    words[i] = Number.parseInt(seed.slice(i * 8, i * 8 + 8), 16) >>> 0;
  }
  // xoshiro is undefined for the all-zero state: it is a fixed point.
  if (words.every((w) => w === 0)) {
    throw new InvalidSeedError(
      'seed must not be all zeroes — xoshiro256** cannot escape that state',
    );
  }
  return words;
}

function toHex(words: Uint32Array): string {
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += (words[i] ?? 0).toString(16).padStart(8, '0');
  }
  return out;
}

/**
 * The generator, written as a closure over a flat Uint32Array.
 * Layout: [s0hi, s0lo, s1hi, s1lo, s2hi, s2lo, s3hi, s3lo].
 */
export function createRng(seedHex: string): Rng {
  const s = parseSeed(seedHex);
  return fromWords(s);
}

function fromWords(s: Uint32Array): Rng {
  // Locals mirror the array so the hot loop avoids repeated bounds checks.
  let s0h = s[0] ?? 0;
  let s0l = s[1] ?? 0;
  let s1h = s[2] ?? 0;
  let s1l = s[3] ?? 0;
  let s2h = s[4] ?? 0;
  let s2l = s[5] ?? 0;
  let s3h = s[6] ?? 0;
  let s3l = s[7] ?? 0;

  function nextUint32(): number {
    // result = rotl(s1 * 5, 7) * 9  -> we only keep the high 32 bits.
    // s1 * 5
    let lo = s1l * 5;
    let hi = s1h * 5 + Math.floor(lo / 4294967296);
    lo = lo >>> 0;
    hi = hi >>> 0;

    // rotl64(x, 7)
    const rh = ((hi << 7) | (lo >>> 25)) >>> 0;
    const rl = ((lo << 7) | (hi >>> 25)) >>> 0;

    // * 9
    let ml = rl * 9;
    let mh = rh * 9 + Math.floor(ml / 4294967296);
    ml = ml >>> 0;
    mh = mh >>> 0;

    // t = s1 << 17
    const th = ((s1h << 17) | (s1l >>> 15)) >>> 0;
    const tl = (s1l << 17) >>> 0;

    s2h = (s2h ^ s0h) >>> 0;
    s2l = (s2l ^ s0l) >>> 0;
    s3h = (s3h ^ s1h) >>> 0;
    s3l = (s3l ^ s1l) >>> 0;
    s1h = (s1h ^ s2h) >>> 0;
    s1l = (s1l ^ s2l) >>> 0;
    s0h = (s0h ^ s3h) >>> 0;
    s0l = (s0l ^ s3l) >>> 0;
    s2h = (s2h ^ th) >>> 0;
    s2l = (s2l ^ tl) >>> 0;

    // s3 = rotl64(s3, 45) === swap halves, then rotl 13
    const swappedH = s3l;
    const swappedL = s3h;
    s3h = ((swappedH << 13) | (swappedL >>> 19)) >>> 0;
    s3l = ((swappedL << 13) | (swappedH >>> 19)) >>> 0;

    void ml; // low half of the 64-bit output is intentionally discarded
    return mh;
  }

  function nextBelow(bound: number): number {
    if (!Number.isInteger(bound) || bound < 1 || bound > 0x100000000) {
      throw new RangeError(
        `nextBelow: bound must be an integer in [1, 2^32], got ${String(bound)}`,
      );
    }
    if (bound === 1) return 0;
    // Rejection sampling: discard the ragged tail so every value is equally likely.
    const limit = 4294967296 - (4294967296 % bound);
    for (;;) {
      const r = nextUint32();
      if (r < limit) return r % bound;
    }
  }

  function words(): Uint32Array {
    return Uint32Array.from([s0h, s0l, s1h, s1l, s2h, s2l, s3h, s3l]);
  }

  return {
    nextUint32,
    nextBelow,
    state: () => toHex(words()),
    clone: () => fromWords(words()),
  };
}

/* ------------------------------------------------------------ seed derivation */

const SPLITMIX_GAMMA_HI = 0x9e3779b9;
const SPLITMIX_GAMMA_LO = 0x7f4a7c15;

function mul64(alo: number, ahi: number, blo: number, bhi: number): [number, number] {
  const a0 = alo & 0xffff;
  const a1 = alo >>> 16;
  const b0 = blo & 0xffff;
  const b1 = blo >>> 16;

  const p00 = a0 * b0;
  const p01 = a0 * b1;
  const p10 = a1 * b0;
  const p11 = a1 * b1;

  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  const lo = (((mid & 0xffff) << 16) | (p00 & 0xffff)) >>> 0;
  const carry = Math.floor(mid / 65536) + (p01 >>> 16) + (p10 >>> 16) + p11;
  const hi = (carry + Math.imul(alo, bhi) + Math.imul(ahi, blo)) >>> 0;
  return [lo, hi];
}

/**
 * splitmix64 — used only to expand a short label into a full 256-bit seed.
 * Cold path (once per derivation), so the tuple allocation in `mul64` is fine.
 */
function splitmix64(
  stateLo: number,
  stateHi: number,
): { lo: number; hi: number; nextLo: number; nextHi: number } {
  let lo = (stateLo + SPLITMIX_GAMMA_LO) >>> 0;
  const carry = lo < stateLo >>> 0 ? 1 : 0;
  let hi = (stateHi + SPLITMIX_GAMMA_HI + carry) >>> 0;
  const nextLo = lo;
  const nextHi = hi;

  // z ^= z >>> 30; z *= 0xbf58476d1ce4e5b9
  let xh = (hi ^ (hi >>> 30)) >>> 0;
  let xl = ((lo >>> 30) | (hi << 2)) >>> 0;
  xl = (lo ^ xl) >>> 0;
  [lo, hi] = mul64(xl, xh, 0x1ce4e5b9, 0xbf58476d);

  // z ^= z >>> 27; z *= 0x94d049bb133111eb
  xh = (hi ^ (hi >>> 27)) >>> 0;
  xl = (lo ^ (((lo >>> 27) | (hi << 5)) >>> 0)) >>> 0;
  [lo, hi] = mul64(xl, xh, 0x133111eb, 0x94d049bb);

  // z ^= z >>> 31
  const outHi = (hi ^ (hi >>> 31)) >>> 0;
  const outLo = (lo ^ (((lo >>> 31) | (hi << 1)) >>> 0)) >>> 0;

  return { lo: outLo, hi: outHi, nextLo, nextHi };
}

function fnv1a64(text: string): { lo: number; hi: number } {
  // FNV-1a 64: offset basis 0xcbf29ce484222325, prime 0x100000001b3.
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < text.length; i++) {
    lo = (lo ^ text.charCodeAt(i)) >>> 0;
    [lo, hi] = mul64(lo, hi, 0x000001b3, 0x00000100);
  }
  return { lo, hi };
}

/**
 * Expands any string into a valid 64-hex seed. Deterministic and platform-free,
 * so a game id, a round id or a director label all yield stable seeds without
 * pulling a hashing library into the headless core.
 */
export function seedFromString(text: string): string {
  const { lo, hi } = fnv1a64(text);
  const words = new Uint32Array(8);
  let sLo = lo;
  let sHi = hi;
  for (let i = 0; i < 4; i++) {
    const step = splitmix64(sLo, sHi);
    words[i * 2] = step.hi;
    words[i * 2 + 1] = step.lo;
    sLo = step.nextLo;
    sHi = step.nextHi;
  }
  if (words.every((w) => w === 0)) words[0] = 1;
  return toHex(words);
}

/** True when `value` is a well-formed seed. Cheap enough for boundary checks. */
export function isValidSeed(value: string): boolean {
  if (!HEX_RE.test(value.toLowerCase())) return false;
  return !/^0{64}$/.test(value.toLowerCase());
}
