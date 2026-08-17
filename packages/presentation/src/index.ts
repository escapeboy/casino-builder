/**
 * @slotforge/presentation — PixiJS scenario player + PresentationDirector.
 *
 * Hard constraint (constitution #5): this layer replays a `RoundScenario` and
 * emits structured events. It never computes an outcome — where a value could
 * be derived, `ScenarioPlayer` asserts against the scenario instead, so drift
 * is a thrown `PresentationContractError` rather than a plausible screen.
 */
export const PACKAGE_NAME = '@slotforge/presentation' as const;

export * from './events';
export * from './contract';
export * from './director';
export * from './player';
export * from './assets';
export * from './stage';
export * from './card-stage';
export * from './card-player';
export * from './draw-stage';
export * from './draw-player';
