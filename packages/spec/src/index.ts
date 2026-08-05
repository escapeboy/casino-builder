/**
 * @slotforge/spec — the GameSpec contract.
 *
 * Everything downstream (engine, math, presentation, assets, orchestrator)
 * reads a validated `GameSpec`. Validation is two-layer: Zod for structure,
 * a registry of named semantic rules for meaning. Both report localized
 * `SpecIssue`s so the S8 self-healing loop can act on a failure instead of
 * just seeing "invalid".
 */
export const PACKAGE_NAME = '@slotforge/spec' as const;

export * from './primitives';
export * from './schema';
export * from './semantic';
export * from './validate';
export * from './canonical';
export * from './accessors';
