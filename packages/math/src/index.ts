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
export * from './outcome-space';
export * from './instant-win-rtp';
export * from './draw-game-rtp';
export * from './measured-rtp';
export * from './measured-report';
export * from './measured-tuner';
export * from './instant-win-report';
export * from './report';
export * from './pool/format';
export * from './pool/generate';
export * from './pool/gates';
export * from './pool/load';
export * from './worker/pool';
