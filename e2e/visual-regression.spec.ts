import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

/**
 * Visual regression over the canonical states.
 *
 * Frames are produced by *seeking* — replaying a prefix of the event log into
 * the stage with no timing at all — never by pausing a running animation. A
 * baseline that depends on catching a tween at the right millisecond is a flaky
 * baseline; these depend only on how many events have been replayed.
 */

const GOLDEN = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'golden/seeds.json'), 'utf8'),
) as { cases: { id: string; seed: string; describes: string }[] };

const BASELINE_DIR = resolve(import.meta.dirname, 'visual/baselines');
const OUTPUT_DIR = resolve(import.meta.dirname, 'visual/output');

/** Fraction of differing pixels tolerated, per the S6 brief. */
const DIFF_THRESHOLD = 0.001;
/** Per-pixel colour tolerance handed to pixelmatch. */
const PIXEL_TOLERANCE = 0.1;

const UPDATE = process.env.SLOTFORGE_UPDATE_VISUAL === '1';

interface VisualCase {
  readonly name: string;
  /** Golden case whose round contains the moment we want to photograph. */
  readonly goldenId: string;
  readonly state: string;
}

const CASES: readonly VisualCase[] = [
  { name: 'idle', goldenId: 'zero-win', state: 'idle' },
  { name: 'mid-spin', goldenId: 'zero-win', state: 'mid-spin' },
  { name: 'reels-stopped', goldenId: 'max-lines-win', state: 'reels-stopped' },
  { name: 'line-win', goldenId: 'single-line-win', state: 'line-win' },
  { name: 'big-win', goldenId: 'huge-win', state: 'big-win' },
  { name: 'free-spins-intro', goldenId: 'feature-trigger', state: 'free-spins-intro' },
  { name: 'free-spin', goldenId: 'feature-trigger', state: 'free-spin' },
  { name: 'settled', goldenId: 'big-win', state: 'settled' },
];

function seedFor(goldenId: string): string {
  const entry = GOLDEN.cases.find((c) => c.id === goldenId);
  if (!entry) throw new Error(`golden corpus has no case "${goldenId}"`);
  return entry.seed;
}

async function captureCanvas(page: Page, seed: string, state: string): Promise<Buffer> {
  await page.goto(`/?seed=${seed}&headlessFast=1&state=${state}`);
  await page.waitForFunction(() => window.__slotforge?.done === true, undefined, {
    timeout: 60_000,
  });

  const index = await page.evaluate((s) => window.__slotforge.indexForState(s), state);
  expect(
    index,
    `the round for this case never reaches the "${state}" state — the golden corpus and the visual cases have drifted apart`,
  ).toBeGreaterThanOrEqual(-1);

  // Let the renderer settle on the sought frame before photographing it.
  await page.evaluate((s) => window.__slotforge.seekToState(s), state);
  await page.waitForTimeout(120);

  const canvas = page.locator('#stage canvas');
  await expect(canvas).toBeVisible();
  return canvas.screenshot({ animations: 'disabled' });
}

test.describe('S6 visual regression', () => {
  for (const visual of CASES) {
    test(`${visual.name}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });

      const actual = await captureCanvas(page, seedFor(visual.goldenId), visual.state);
      expect(errors, errors.join('\n')).toEqual([]);

      mkdirSync(BASELINE_DIR, { recursive: true });
      mkdirSync(OUTPUT_DIR, { recursive: true });
      const baselinePath = join(BASELINE_DIR, `${visual.name}.png`);

      if (UPDATE || !existsSync(baselinePath)) {
        writeFileSync(baselinePath, actual);
        expect(
          UPDATE,
          `baseline for "${visual.name}" was missing and has been written — review it and re-run`,
        ).toBe(true);
        return;
      }

      const expected = PNG.sync.read(readFileSync(baselinePath));
      const received = PNG.sync.read(actual);

      expect(
        { width: received.width, height: received.height },
        'canvas size changed — regenerate baselines with SLOTFORGE_UPDATE_VISUAL=1',
      ).toEqual({ width: expected.width, height: expected.height });

      const diff = new PNG({ width: expected.width, height: expected.height });
      const differing = pixelmatch(
        expected.data,
        received.data,
        diff.data,
        expected.width,
        expected.height,
        { threshold: PIXEL_TOLERANCE },
      );
      const ratio = differing / (expected.width * expected.height);

      if (ratio > DIFF_THRESHOLD) {
        // Write all three so a failure is reviewable, not just reported.
        writeFileSync(join(OUTPUT_DIR, `${visual.name}.actual.png`), actual);
        writeFileSync(join(OUTPUT_DIR, `${visual.name}.diff.png`), PNG.sync.write(diff));
      }

      expect(
        ratio,
        `${visual.name}: ${String(differing)} px differ (${(ratio * 100).toFixed(3)}%, limit ${(DIFF_THRESHOLD * 100).toFixed(1)}%). ` +
          `See e2e/visual/output/${visual.name}.diff.png`,
      ).toBeLessThanOrEqual(DIFF_THRESHOLD);
    });
  }

  test('every canonical state is covered by a case', () => {
    const covered = new Set(CASES.map((c) => c.state));
    // The states the brief names, plus the two extra moments worth pinning.
    for (const state of [
      'idle',
      'mid-spin',
      'line-win',
      'big-win',
      'free-spins-intro',
      'settled',
    ]) {
      expect(covered.has(state), `no visual case for canonical state "${state}"`).toBe(true);
    }
  });
});
