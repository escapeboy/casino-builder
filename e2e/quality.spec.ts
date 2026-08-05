import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const GOLDEN = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'golden/seeds.json'), 'utf8'),
) as { cases: { id: string; seed: string }[] };

function seedFor(id: string): string {
  const entry = GOLDEN.cases.find((c) => c.id === id);
  if (!entry) throw new Error(`golden corpus has no case "${id}"`);
  return entry.seed;
}

/**
 * Uncompressed texture ceiling for a single game, in bytes.
 *
 * The fixture pack decodes to ~8.7 MB. The ceiling is set at roughly 2.5x that:
 * loose enough that ordinary art changes do not trip it, tight enough that one
 * symbol accidentally authored at 2048x2048 (16 MB on its own) does.
 */
const TEXTURE_BUDGET_BYTES = 24 * 1024 * 1024;

/** JS heap ceiling after a full round. Catches a leak, not a fluctuation. */
const JS_HEAP_CEILING_BYTES = 220 * 1024 * 1024;

/** 60 fps is a 16.67 ms frame; allow one vsync-quantisation tick of slack. */
const MAX_MEDIAN_FRAME_MS = 17.0;

interface Watched {
  readonly errors: string[];
  readonly badResponses: string[];
}

function watch(page: Page): Watched {
  const errors: string[] = [];
  const badResponses: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    // PixiJS reports genuine GL problems as warnings, so they are promoted
    // here. Driver *performance* advisories ("GPU stall due to ReadPixels") are
    // deliberately excluded — they are not errors, and treating them as such
    // made the audit fail on a healthy render.
    if (
      m.type() === 'warning' &&
      /context lost|shader[^.]*(fail|error)|GL_INVALID|link(ing)? (failed|error)|framebuffer incomplete/i.test(
        m.text(),
      )
    ) {
      errors.push(`webgl error: ${m.text()}`);
    }
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) =>
    badResponses.push(`requestfailed ${r.url()} ${r.failure()?.errorText ?? ''}`),
  );
  page.on('response', (r) => {
    if (r.status() >= 400) badResponses.push(`http ${String(r.status())} ${r.url()}`);
  });
  return { errors, badResponses };
}

test.describe('S6 asset load audit', () => {
  test('loads every declared slot with no 404s and no WebGL errors', async ({ page }) => {
    const seen = watch(page);
    await page.goto(`/?seed=${seedFor('feature-trigger')}&headlessFast=1`);
    await page.waitForFunction(() => window.__slotforge?.done === true, undefined, {
      timeout: 60_000,
    });

    const report = await page.evaluate(() => window.__slotforge.assetReport);
    expect(report, 'the shell exposed no asset report').not.toBeNull();

    const manifest = await page.evaluate(async () => {
      const response = await fetch('/classic-5x3/pack.json');
      return (await response.json()) as { slots: { id: string }[]; packVersion: string };
    });

    // Every slot the manifest declares is a texture the stage actually holds.
    expect(report!.slotCount).toBe(manifest.slots.length);
    const loaded = new Set(report!.entries.map((e) => e.id));
    expect(manifest.slots.filter((s) => !loaded.has(s.id)).map((s) => s.id)).toEqual([]);

    expect(seen.badResponses, seen.badResponses.join('\n')).toEqual([]);
    expect(seen.errors, seen.errors.join('\n')).toEqual([]);
  });

  test('stays inside the texture budget', async ({ page }) => {
    await page.goto(`/?seed=${seedFor('zero-win')}&headlessFast=1&autoplay=0`);
    await page.waitForFunction(() => window.__slotforge?.ready === true);
    const report = await page.evaluate(() => window.__slotforge.assetReport);
    expect(report).not.toBeNull();

    const biggest = report!.entries[0];
    expect(
      report!.totalBytes,
      `texture budget ${(report!.totalBytes / 1e6).toFixed(1)} MB over ${(TEXTURE_BUDGET_BYTES / 1e6).toFixed(0)} MB. ` +
        `Largest slot: ${biggest?.id ?? '?'} at ${String(biggest?.width)}x${String(biggest?.height)}`,
    ).toBeLessThanOrEqual(TEXTURE_BUDGET_BYTES);

    // A slot decoding to nothing means a broken or empty asset, which the
    // 404 check above cannot see.
    expect(report!.entries.filter((e) => e.bytes === 0).map((e) => e.id)).toEqual([]);
  });

  test('a missing asset is a hard failure, not a blank sprite', async ({ page }) => {
    // Guard the guard: point the shell at a pack that does not exist and
    // require it to report an error rather than rendering something empty.
    await page.goto(`/?seed=${seedFor('zero-win')}&headlessFast=1&pack=/no-such-pack`);
    await page.waitForFunction(() => window.__slotforge?.done === true, undefined, {
      timeout: 30_000,
    });
    const error = await page.evaluate(() => window.__slotforge.error);
    expect(error, 'a missing asset pack loaded silently').not.toBeNull();
    expect(error).toMatch(/AssetLoadError|pack\.json/);
  });
});

test.describe('S6 performance smoke', () => {
  test('holds 60 fps median through a real-time round', async ({ page }) => {
    const seen = watch(page);
    // A base-spin-only round: real-time playback of a long feature would
    // measure patience, not frame rate.
    await page.goto(`/?seed=${seedFor('zero-win')}&autoplay=0`);
    await page.waitForFunction(() => window.__slotforge?.ready === true);

    const perf = await page.evaluate(() => window.__slotforge.measurePerf());

    expect(perf.frames, 'too few frames sampled to say anything').toBeGreaterThan(30);
    expect(
      perf.medianFrameMs,
      `median frame ${perf.medianFrameMs.toFixed(2)} ms (${perf.medianFps.toFixed(1)} fps) over ` +
        `${String(perf.frames)} frames; p95 ${perf.p95FrameMs.toFixed(2)} ms`,
    ).toBeLessThanOrEqual(MAX_MEDIAN_FRAME_MS);

    expect(seen.errors, seen.errors.join('\n')).toEqual([]);
  });

  test('stays under the JS heap ceiling', async ({ page }) => {
    const client = await page.context().newCDPSession(page);
    await client.send('Performance.enable');

    await page.goto(`/?seed=${seedFor('feature-retrigger')}&headlessFast=1`);
    await page.waitForFunction(() => window.__slotforge?.done === true, undefined, {
      timeout: 60_000,
    });
    // Replay several times: a leak shows as growth, not as a single reading.
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => window.__slotforge.replay());
      await page.waitForFunction(() => window.__slotforge.done === true);
    }

    const { metrics } = await client.send('Performance.getMetrics');
    const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
    expect(heap, `JS heap ${(heap / 1e6).toFixed(1)} MB`).toBeGreaterThan(0);
    expect(
      heap,
      `JS heap ${(heap / 1e6).toFixed(1)} MB exceeds the ${(JS_HEAP_CEILING_BYTES / 1e6).toFixed(0)} MB ceiling after 6 rounds`,
    ).toBeLessThanOrEqual(JS_HEAP_CEILING_BYTES);
  });
});
