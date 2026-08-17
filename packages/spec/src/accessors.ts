import type {
  Draw,
  DrawGameRtpConfig,
  DrawGameSpec,
  GameSpec,
  GameSymbol,
  InstantWinRtpConfig,
  InstantWinSpec,
  PaytableEntry,
  Payline,
  ReelSlotSpec,
  RtpConfig,
} from './schema';

/* ------------------------------------------------------------ any game */

/**
 * Accessors above this line work on any game type. Everything below takes a
 * concrete variant, because the compiler refusing `spec.payMode` on a scratch
 * card is the whole reason the spec is a union.
 */
export function symbolMap(spec: GameSpec): ReadonlyMap<string, GameSymbol> {
  return new Map(spec.symbols.map((s) => [s.id, s]));
}

export function wildSymbolIds(spec: GameSpec): readonly string[] {
  return spec.symbols.filter((s) => s.kind === 'wild').map((s) => s.id);
}

export function scatterSymbolIds(spec: GameSpec): readonly string[] {
  return spec.symbols.filter((s) => s.kind === 'scatter').map((s) => s.id);
}

/**
 * Total stake for one round, in minor units.
 *
 * Written as an exhaustive switch rather than a ternary on purpose. A ternary's
 * `else` branch silently absorbs every game type added later, and "the stake is
 * one bet unit" happens to be true for a scratch card and a draw game but is
 * not a law — a fourth type should have to say so, and `assertNever` makes the
 * compiler demand it.
 */
export function totalBetMinor(spec: GameSpec): number {
  switch (spec.gameType) {
    case 'reel-slot':
      return spec.bet.betPerUnit * betUnits(spec);
    case 'instant-win':
    case 'draw-game':
      return spec.bet.betPerUnit;
    default:
      return assertNever(spec);
  }
}

/**
 * The declared return and its tolerance, whatever kind of game states it.
 *
 * Every variant carries these; only the surrounding config differs. Callers
 * that check "is this within tolerance" — pool gates, market gates — need
 * exactly this and nothing else about the game.
 */
export function rtpTargetOf(
  spec: GameSpec,
  configId: string,
): { readonly targetRtpBps: number; readonly toleranceBps: number } {
  const config = rtpConfigOf(spec, configId);
  return { targetRtpBps: config.targetRtpBps, toleranceBps: config.toleranceBps };
}

/** The cap, whatever kind of game states it. */
export function maxWinCapXOf(spec: GameSpec, configId: string): number {
  return rtpConfigOf(spec, configId).maxWinCapX;
}

function rtpConfigOf(
  spec: GameSpec,
  configId: string,
): { targetRtpBps: number; toleranceBps: number; maxWinCapX: number } {
  switch (spec.gameType) {
    case 'reel-slot':
      return getRtpConfig(spec, configId);
    case 'instant-win':
      return getInstantWinRtpConfig(spec, configId);
    case 'draw-game':
      return getDrawGameRtpConfig(spec, configId);
    default:
      return assertNever(spec);
  }
}

/** Compile-time exhaustiveness. Reached only if a game type was added without routing. */
function assertNever(value: never): never {
  throw new Error(`unhandled game type: ${JSON.stringify(value)}`);
}

/* ---------------------------------------------------------- reel slot */

/**
 * Narrows a spec to a reel slot, or throws saying what it actually is.
 *
 * The boundary between "any game" and "this game type" has to be crossed
 * somewhere, and a named throw at that boundary beats a cast: slot-only code
 * reached with a scratch card is a routing bug, and it should say so rather
 * than fail later on a missing `grid`.
 */
export function asReelSlot(spec: GameSpec): ReelSlotSpec {
  if (spec.gameType !== 'reel-slot') {
    throw new Error(`expected a reel-slot spec for "${spec.id}", got "${spec.gameType}"`);
  }
  return spec;
}

/**
 * Pay units charged per spin: one per payline, or the declared ways cost.
 *
 * A switch rather than a ternary. Megaways charges a flat cost that does not
 * move with the ways count — true, but a *decision*, and an `else` branch would
 * have made it look like an accident of which mode was written first.
 */
export function betUnits(spec: ReelSlotSpec): number {
  switch (spec.payMode.kind) {
    case 'lines':
      return spec.payMode.lines.length;
    case 'ways':
    case 'megaways':
    case 'cluster':
      return spec.payMode.betUnits;
    default:
      return assertNever(spec.payMode);
  }
}

export function paylines(spec: ReelSlotSpec): readonly Payline[] {
  return spec.payMode.kind === 'lines' ? spec.payMode.lines : [];
}

export function getRtpConfig(spec: ReelSlotSpec, id: string): RtpConfig {
  const config = spec.math.rtpConfigs.find((c) => c.id === id);
  if (!config) {
    const known = spec.math.rtpConfigs.map((c) => c.id).join(', ');
    throw new Error(`unknown rtpConfig "${id}" for game "${spec.id}" (have: ${known})`);
  }
  return config;
}

export function paytableMap(spec: ReelSlotSpec): ReadonlyMap<string, PaytableEntry> {
  return new Map(spec.paytable.map((e) => [e.symbolId, e]));
}

/**
 * The strips a free spin is actually played on, given the feature's
 * `useStripSet`. Falls back to base strips when no dedicated set exists — the
 * `FREESPIN_STRIPS_MISSING` semantic rule stops that combination reaching here
 * for a spec that asked for `freeSpin`.
 */
export function featureStrips(
  spec: ReelSlotSpec,
  config: RtpConfig,
): readonly (readonly string[])[] {
  const feature = spec.features.freeSpins;
  if (feature && feature.useStripSet === 'freeSpin' && config.freeSpinStrips) {
    return config.freeSpinStrips;
  }
  return config.baseStrips;
}

/* -------------------------------------------------------- instant win */

export function asInstantWin(spec: GameSpec): InstantWinSpec {
  if (spec.gameType !== 'instant-win') {
    throw new Error(`expected an instant-win spec for "${spec.id}", got "${spec.gameType}"`);
  }
  return spec;
}

export function getInstantWinRtpConfig(spec: InstantWinSpec, id: string): InstantWinRtpConfig {
  const config = spec.math.rtpConfigs.find((c) => c.id === id);
  if (!config) {
    const known = spec.math.rtpConfigs.map((c) => c.id).join(', ');
    throw new Error(`unknown rtpConfig "${id}" for game "${spec.id}" (have: ${known})`);
  }
  return config;
}

/* ---------------------------------------------------------- draw game */

export function asDrawGame(spec: GameSpec): DrawGameSpec {
  if (spec.gameType !== 'draw-game') {
    throw new Error(`expected a draw-game spec for "${spec.id}", got "${spec.gameType}"`);
  }
  return spec;
}

export function getDrawGameRtpConfig(spec: DrawGameSpec, id: string): DrawGameRtpConfig {
  const config = spec.math.rtpConfigs.find((c) => c.id === id);
  if (!config) {
    const known = spec.math.rtpConfigs.map((c) => c.id).join(', ');
    throw new Error(`unknown rtpConfig "${id}" for game "${spec.id}" (have: ${known})`);
  }
  return config;
}

/** Solved payouts as a lookup, keyed by enumerated outcome id. */
export function payoutMap(config: DrawGameRtpConfig): ReadonlyMap<string, number> {
  return new Map(config.payouts.map((p) => [p.outcomeId, p.multiplierX]));
}

/**
 * The outcome ids a draw enumerates, in enumeration order.
 *
 * Ids only — no probabilities. The counts need exact combinatorics and live in
 * `@slotforge/math`, which depends on this package and cannot be depended on
 * back. Splitting it this way lets the semantic rules check that a paytable
 * covers every outcome without this package growing a bigint binomial.
 *
 * The obvious hazard is the two sides drifting apart, so they are not left to
 * agree by inspection: a parity test asserts this list equals the ids the
 * enumerator actually produces, for every draw kind.
 */
export function drawOutcomeIds(draw: Draw): readonly string[] {
  switch (draw.kind) {
    case 'keno': {
      const maxHits = Math.min(draw.picks, draw.draws);
      return Array.from({ length: maxHits + 1 }, (_, hits) => `hit-${String(hits)}`);
    }
    case 'roulette':
      // Two per bet, adjacent, so a paytable reads in bet order. The losing
      // side is enumerated rather than implied: an outcome nobody priced is
      // still an outcome the player can land, and leaving it out of the space
      // is how a denominator quietly goes wrong.
      return draw.bets.flatMap((b) => [`${b.id}-win`, `${b.id}-lose`]);
    case 'dice': {
      const lowest = draw.count;
      const highest = draw.count * draw.sides;
      return Array.from({ length: highest - lowest + 1 }, (_, i) => `sum-${String(lowest + i)}`);
    }
    case 'bingo':
      // Precedence order, then the losing outcome. `no-pattern` is enumerated
      // rather than implied: a card that completes nothing is still an outcome
      // the player lands, and leaving it out of the space is how a denominator
      // quietly goes wrong.
      return [...draw.patterns.map((p) => p.id), 'no-pattern'];
    case 'baccarat':
      // Three per bet: a tie pushes a banker or player bet rather than losing
      // it, and `push` is enumerated rather than folded into either side.
      return draw.bets.flatMap((b) => [`${b.id}-win`, `${b.id}-push`, `${b.id}-lose`]);
    case 'wheel':
      return draw.segments.map((s) => s.id);
    default:
      return assertNever(draw);
  }
}
