/**
 * @slotforge/asset-pipeline — AssetGenerator interface, procedural stub
 * generator, rasterisation, machine validators and spritesheet packing.
 *
 * The stub generator is the only one a gate runs (constitution #7): it is
 * deterministic, offline and instant, so validators and packing are exercised on
 * every CI run rather than only when someone has an API key.
 */
export const PACKAGE_NAME = '@slotforge/asset-pipeline' as const;

export * from './types';
export * from './stub-generator';
export * from './openai-generator';
export * from './raster';
export * from './validators';
export * from './packer';
export * from './pipeline';
