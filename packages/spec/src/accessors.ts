import type { GameSpec, GameSymbol, PaytableEntry, Payline, RtpConfig } from './schema';

/** Pay units charged per spin: one per payline, or the declared ways cost. */
export function betUnits(spec: GameSpec): number {
  return spec.payMode.kind === 'lines' ? spec.payMode.lines.length : spec.payMode.betUnits;
}

/** Total bet for one base spin, in minor units. */
export function totalBetMinor(spec: GameSpec): number {
  return spec.bet.betPerUnit * betUnits(spec);
}

export function paylines(spec: GameSpec): readonly Payline[] {
  return spec.payMode.kind === 'lines' ? spec.payMode.lines : [];
}

export function getRtpConfig(spec: GameSpec, id: string): RtpConfig {
  const config = spec.math.rtpConfigs.find((c) => c.id === id);
  if (!config) {
    const known = spec.math.rtpConfigs.map((c) => c.id).join(', ');
    throw new Error(`unknown rtpConfig "${id}" for game "${spec.id}" (have: ${known})`);
  }
  return config;
}

export function symbolMap(spec: GameSpec): ReadonlyMap<string, GameSymbol> {
  return new Map(spec.symbols.map((s) => [s.id, s]));
}

export function paytableMap(spec: GameSpec): ReadonlyMap<string, PaytableEntry> {
  return new Map(spec.paytable.map((e) => [e.symbolId, e]));
}

export function wildSymbolIds(spec: GameSpec): readonly string[] {
  return spec.symbols.filter((s) => s.kind === 'wild').map((s) => s.id);
}

export function scatterSymbolIds(spec: GameSpec): readonly string[] {
  return spec.symbols.filter((s) => s.kind === 'scatter').map((s) => s.id);
}

/**
 * The strips a free spin is actually played on, given the feature's
 * `useStripSet`. Falls back to base strips when no dedicated set exists — the
 * `FREESPIN_STRIPS_MISSING` semantic rule stops that combination reaching here
 * for a spec that asked for `freeSpin`.
 */
export function featureStrips(spec: GameSpec, config: RtpConfig): readonly (readonly string[])[] {
  const feature = spec.features.freeSpins;
  if (feature && feature.useStripSet === 'freeSpin' && config.freeSpinStrips) {
    return config.freeSpinStrips;
  }
  return config.baseStrips;
}
