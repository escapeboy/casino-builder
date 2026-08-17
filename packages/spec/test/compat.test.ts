import { describe, expect, it } from 'vitest';
import { parseGameSpec, withGameType } from '../src/validate';
import { loadExample } from './helpers';

describe('specs written before the game type existed', () => {
  it('open when tagged at the loading boundary', () => {
    const raw = loadExample('classic-5x3') as Record<string, unknown>;
    const untagged = { ...raw };
    delete untagged.gameType;

    // This is what four already-built games in `games/` looked like: valid in
    // every respect except a field that did not exist when they were written.
    expect(() => parseGameSpec(untagged)).toThrow();
    expect(parseGameSpec(withGameType(untagged)).gameType).toBe('reel-slot');
  });

  it('leaves a tagged spec alone', () => {
    const raw = loadExample('scratch-3x3');
    expect(parseGameSpec(withGameType(raw)).gameType).toBe('instant-win');
  });
});
