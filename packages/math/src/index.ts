/**
 * @slotforge/math — batch simulator, RTP tuner, pool generator and pool gates.
 */
export const PACKAGE_NAME = '@slotforge/math' as const;

export * from './metrics';
export * from './analytic/rtp';
export * from './analytic/tuner';
export * from './analytic/distributions';
export * from './analytic/lines';
export * from './simulate';
export * from './strips';
export * from './moves';
export * from './hash';
export * from './report';
export * from './pool/format';
export * from './pool/generate';
export * from './pool/gates';
export * from './pool/load';
export * from './worker/pool';
