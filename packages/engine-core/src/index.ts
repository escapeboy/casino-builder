/**
 * @slotforge/engine-core — the headless round engine.
 *
 * Hard constraint (constitution #2): this package must never import pixi.js,
 * touch the DOM, or depend on Node built-ins. It is pure, deterministic
 * TypeScript so it runs identically in Node, a worker and a browser — and so
 * that "the client replayed the same round the server decided" is a fact about
 * the code, not a hope.
 *
 * One seed fully determines a round (constitution #1). Randomness is consumed
 * in exactly one place — one draw per reel, in reel order, once per spin.
 */
export const PACKAGE_NAME = '@slotforge/engine-core' as const;

export * from './rng';
export * from './compile';
export * from './cascade';
export * from './hold-and-spin';
export * from './evaluate';
export * from './machine';
export * from './scenario';
export * from './spin';
export * from './round';
export * from './source';
export * from './pool-source';
export * from './outcome-space';
export * from './baccarat';
export * from './draw';
export * from './instant-win';
export * from './engine';
