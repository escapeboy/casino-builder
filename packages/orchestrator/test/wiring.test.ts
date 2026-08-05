import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME as SPEC } from '@slotforge/spec';
import { PACKAGE_NAME as ENGINE } from '@slotforge/engine-core';
import { PACKAGE_NAME as MATH } from '@slotforge/math';
import { PACKAGE_NAME as ASSETS } from '@slotforge/asset-pipeline';

// The orchestrator sits on top of every other package, so it is the natural
// place to prove the workspace links actually resolve.
// (@slotforge/presentation is browser-only and is covered by the S5 gate.)
describe('workspace wiring', () => {
  it('resolves every headless package through its workspace link', () => {
    expect([SPEC, ENGINE, MATH, ASSETS]).toEqual([
      '@slotforge/spec',
      '@slotforge/engine-core',
      '@slotforge/math',
      '@slotforge/asset-pipeline',
    ]);
  });
});
