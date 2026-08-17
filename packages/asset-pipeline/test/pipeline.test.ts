import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asReelSlot, parseGameSpec, type AssetSlot, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import minimalJson from '../../../examples/minimal-3x3.json';
import { packIntoSmallestSheet, packMaxRects } from '../src/packer';
import { rasterize } from '../src/raster';
import { AssetPipelineError, buildAssetPack } from '../src/pipeline';
import { StubGenerator } from '../src/stub-generator';
import { validateAsset } from '../src/validators';
import type { AssetGenerator, GeneratedAsset } from '../src/types';

const CLASSIC: ReelSlotSpec = asReelSlot(parseGameSpec(classicJson));
const MINIMAL: ReelSlotSpec = asReelSlot(parseGameSpec(minimalJson));
const OUT = resolve(import.meta.dirname, '../../../tmp/asset-test');

function slotFor(spec: ReelSlotSpec, id: string): AssetSlot {
  const slot = spec.art.assetSlots.find((s) => s.id === id);
  if (!slot) throw new Error(`no slot ${id}`);
  return slot;
}

/** Wraps the stub generator and corrupts one asset, for the rejection tests. */
class CorruptingGenerator implements AssetGenerator {
  readonly id = 'corrupting';
  readonly requiresNetwork = false;
  constructor(
    private readonly slotId: string,
    private readonly corrupt: (svg: string) => string,
  ) {}

  async generate(request: Parameters<AssetGenerator['generate']>[0]): Promise<GeneratedAsset[]> {
    const assets = await new StubGenerator().generate(request);
    return assets.map((a) => (a.slotId === this.slotId ? { ...a, svg: this.corrupt(a.svg) } : a));
  }
}

describe('stub generator', () => {
  it('produces exactly one asset per declared slot', async () => {
    const assets = await new StubGenerator().generate({ spec: CLASSIC, theme: CLASSIC.art });
    expect(assets.map((a) => a.slotId).sort()).toEqual(
      CLASSIC.art.assetSlots.map((s) => s.id).sort(),
    );
    for (const asset of assets) expect(asset.svg).toContain('<svg');
  });

  it('is deterministic', async () => {
    const a = await new StubGenerator().generate({ spec: CLASSIC, theme: CLASSIC.art });
    const b = await new StubGenerator().generate({ spec: CLASSIC, theme: CLASSIC.art });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('draws a different theme differently, not the same art recoloured', async () => {
    const classic = await new StubGenerator().generate({ spec: CLASSIC, theme: CLASSIC.art });
    const minimal = await new StubGenerator().generate({ spec: MINIMAL, theme: MINIMAL.art });
    // minimal-3x3 uses gemstone/artifact grammar; classic uses glyph/motif.
    const classicSymbols = classic
      .filter((a) => a.kind === 'symbol')
      .map((a) => a.svg)
      .join();
    const minimalSymbols = minimal
      .filter((a) => a.kind === 'symbol')
      .map((a) => a.svg)
      .join();
    expect(classicSymbols).toContain('<path'); // ornamented-glyph
    expect(minimalSymbols).toContain('<polygon'); // gemstone
    expect(minimalSymbols).not.toContain('stroke-width="5"');
  });

  it('gives sibling symbols distinct art', async () => {
    const assets = await new StubGenerator().generate({ spec: CLASSIC, theme: CLASSIC.art });
    const symbols = assets.filter((a) => a.kind === 'symbol').map((a) => a.svg);
    expect(new Set(symbols).size).toBe(symbols.length);
  });
});

describe('rasterisation and validation', () => {
  it('rasterises every symbol to its declared size with alpha', async () => {
    const assets = await new StubGenerator().generate({ spec: CLASSIC, theme: CLASSIC.art });
    for (const asset of assets.filter((a) => a.kind === 'symbol')) {
      const slot = slotFor(CLASSIC, asset.slotId);
      const raster = rasterize(asset, slot);
      expect(raster.width).toBe(slot.width);
      expect(raster.height).toBe(slot.height);
      expect(raster.hasAlpha).toBe(true);
      expect(raster.occupancy).toBeGreaterThan(0.2);
      expect(validateAsset(raster, slot, asset)).toEqual([]);
    }
  });

  it.each([
    [
      'ASSET_TOO_SPARSE',
      'a symbol that barely marks its tile',
      (svg: string) =>
        svg.replace(/<rect[^>]*rx="28"[^>]*\/>/, '').replace(/<text[\s\S]*?<\/text>/, ''),
    ],
    [
      'ASSET_ILLEGIBLE',
      'a symbol that renders nothing at all',
      () =>
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256"></svg>',
    ],
    [
      'ASSET_CLIPPED',
      'artwork that reaches the tile edge',
      (svg: string) =>
        svg.replace(
          'x="12" y="12" width="232" height="232"',
          'x="0" y="0" width="256" height="256"',
        ),
    ],
  ])('rejects %s — %s', async (code, _describes, corrupt) => {
    const generator = new CorruptingGenerator('sym-h1', corrupt);
    await expect(
      buildAssetPack({ spec: CLASSIC, outDir: join(OUT, 'reject'), generator }),
    ).rejects.toThrow(AssetPipelineError);

    try {
      await buildAssetPack({ spec: CLASSIC, outDir: join(OUT, 'reject'), generator });
    } catch (error) {
      const issues = (error as AssetPipelineError).issues;
      expect(issues.map((i) => i.code)).toContain(code);
      const issue = issues.find((i) => i.code === code);
      expect(issue?.slotId).toBe('sym-h1');
      // A localized report: the S8 loop repairs from expected/actual.
      expect(issue?.expected).toBeTruthy();
      expect(issue?.actual).toBeTruthy();
    }
  });

  it('reports every broken asset, not just the first', async () => {
    const blank = () =>
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256"></svg>';
    class MultiCorrupt implements AssetGenerator {
      readonly id = 'multi';
      readonly requiresNetwork = false;
      async generate(request: Parameters<AssetGenerator['generate']>[0]) {
        const assets = await new StubGenerator().generate(request);
        return assets.map((a) =>
          ['sym-h1', 'sym-h2', 'sym-h3'].includes(a.slotId) ? { ...a, svg: blank() } : a,
        );
      }
    }
    try {
      await buildAssetPack({
        spec: CLASSIC,
        outDir: join(OUT, 'multi'),
        generator: new MultiCorrupt(),
      });
      expect.unreachable('should have thrown');
    } catch (error) {
      const slots = new Set((error as AssetPipelineError).issues.map((i) => i.slotId));
      expect([...slots].sort()).toEqual(['sym-h1', 'sym-h2', 'sym-h3']);
    }
  });

  it('rejects a generator that skips a declared slot', async () => {
    class Skipping implements AssetGenerator {
      readonly id = 'skipping';
      readonly requiresNetwork = false;
      async generate(request: Parameters<AssetGenerator['generate']>[0]) {
        const assets = await new StubGenerator().generate(request);
        return assets.filter((a) => a.slotId !== 'sym-h1');
      }
    }
    await expect(
      buildAssetPack({ spec: CLASSIC, outDir: join(OUT, 'skip'), generator: new Skipping() }),
    ).rejects.toThrow(/ASSET_MISSING/);
  });
});

describe('maxrects packer', () => {
  it('places everything and never overlaps', () => {
    const inputs = Array.from({ length: 24 }, (_, i) => ({
      id: `s${String(i)}`,
      width: 64 + (i % 4) * 32,
      height: 64 + (i % 3) * 32,
    }));
    // 24 sprites averaging ~110x96 need ~258k px; a 512x512 sheet is 262k, i.e.
    // 98% density, which no packer achieves. 1024 is the honest sheet size.
    const result = packMaxRects(inputs, 1024, 1024);
    expect(result.rejected).toEqual([]);
    expect(result.placed).toHaveLength(inputs.length);

    for (let i = 0; i < result.placed.length; i++) {
      const a = result.placed[i]!;
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + a.width).toBeLessThanOrEqual(1024);
      expect(a.y + a.height).toBeLessThanOrEqual(1024);
      for (let j = i + 1; j < result.placed.length; j++) {
        const b = result.placed[j]!;
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
  });

  it('is deterministic and independent of input order', () => {
    const inputs = Array.from({ length: 16 }, (_, i) => ({
      id: `s${String(i)}`,
      width: 100,
      height: 80,
    }));
    const a = packMaxRects(inputs, 512, 512);
    const b = packMaxRects([...inputs].reverse(), 512, 512);
    const key = (r: typeof a) =>
      r.placed
        .map((p) => `${p.id}@${String(p.x)},${String(p.y)}`)
        .sort()
        .join('|');
    expect(key(b)).toBe(key(a));
  });

  it('reports what did not fit instead of dropping it', () => {
    const inputs = Array.from({ length: 10 }, (_, i) => ({
      id: `s${String(i)}`,
      width: 200,
      height: 200,
    }));
    const result = packMaxRects(inputs, 256, 256);
    expect(result.placed).toHaveLength(1);
    expect(result.rejected).toHaveLength(9);
  });

  it('finds the smallest power-of-two sheet that fits', () => {
    const inputs = Array.from({ length: 10 }, (_, i) => ({
      id: `s${String(i)}`,
      width: 256,
      height: 256,
    }));
    const result = packIntoSmallestSheet(inputs);
    expect(result).not.toBeNull();
    expect(result!.width).toBe(1024);
    expect(result!.rejected).toEqual([]);
    expect(result!.used).toBeGreaterThan(0.5);
  });

  it('returns null rather than silently dropping sprites it cannot fit', () => {
    const huge = Array.from({ length: 400 }, (_, i) => ({
      id: `s${String(i)}`,
      width: 512,
      height: 512,
    }));
    expect(packIntoSmallestSheet(huge, 1024)).toBeNull();
  });
});

describe('a full pack', () => {
  it('builds, validates, packs and hashes', async () => {
    const dir = join(OUT, 'full');
    const result = await buildAssetPack({ spec: CLASSIC, outDir: dir });

    expect(result.manifest.gameId).toBe('classic-5x3');
    expect(result.manifest.generator).toBe('stub-procedural-svg');
    expect(result.manifest.generatorRequiresNetwork).toBe(false);
    // The manifest must admit that no aesthetic judgement was made.
    expect(result.manifest.scorerIsRealJudgement).toBe(false);
    expect(result.manifest.packHash).toMatch(/^[0-9a-f]{64}$/);

    expect(result.manifest.slots).toHaveLength(CLASSIC.art.assetSlots.length);
    for (const slot of result.manifest.slots) {
      expect(existsSync(join(dir, slot.file)), `${slot.file} missing`).toBe(true);
      expect(slot.bytes).toBeGreaterThan(0);
    }

    // Every symbol has a frame in the sheet; furniture does not.
    const symbols = result.manifest.slots.filter((s) => s.kind === 'symbol');
    expect(symbols.every((s) => s.frame !== null)).toBe(true);
    expect(
      result.manifest.slots.filter((s) => s.kind !== 'symbol').every((s) => s.frame === null),
    ).toBe(true);
    expect(existsSync(join(dir, 'symbols.sheet.json'))).toBe(true);

    rmSync(dir, { recursive: true, force: true });
  });

  it('is byte-reproducible', async () => {
    const a = await buildAssetPack({ spec: CLASSIC, outDir: join(OUT, 'repro-a') });
    const b = await buildAssetPack({ spec: CLASSIC, outDir: join(OUT, 'repro-b') });
    expect(b.manifest.packHash).toBe(a.manifest.packHash);

    const filesA = readdirSync(a.outDir).sort();
    expect(readdirSync(b.outDir).sort()).toEqual(filesA);
    for (const file of filesA) {
      expect(readFileSync(join(b.outDir, file))).toEqual(readFileSync(join(a.outDir, file)));
    }
    rmSync(join(OUT, 'repro-a'), { recursive: true, force: true });
    rmSync(join(OUT, 'repro-b'), { recursive: true, force: true });
  });

  it('gives a different theme a different hash', async () => {
    const a = await buildAssetPack({ spec: CLASSIC, outDir: join(OUT, 'theme-a') });
    const b = await buildAssetPack({ spec: MINIMAL, outDir: join(OUT, 'theme-b') });
    expect(b.manifest.packHash).not.toBe(a.manifest.packHash);
    rmSync(join(OUT, 'theme-a'), { recursive: true, force: true });
    rmSync(join(OUT, 'theme-b'), { recursive: true, force: true });
  });
});
