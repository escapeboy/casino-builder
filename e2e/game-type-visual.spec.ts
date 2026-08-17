import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { DrawSchema, PayModeSchema } from '@slotforge/spec';

/**
 * Visual regression over every **game type**, not just the reel slot.
 *
 * The suite next door photographs the default spec — a lines slot — and that is
 * all it has ever photographed, because it loads `/?seed=…` with no `game=`.
 * Six draw kinds, four pay modes, instant-win, cascades and hold-and-spin were
 * built, certified and shipped without one gate ever looking at them, and it
 * showed: the wheel had no wheel on it, bingo drew the caller's board instead of
 * the card, baccarat was a row of six digits, and a megaways board hung its
 * short reels from the top of an oversized frame. Every one of those passed
 * every maths gate, because none of them is a number.
 *
 * These frames come from real factory output under `games/`, so what is
 * photographed is what the factory ships, not a fixture that resembles it.
 */

const BASELINE_DIR = resolve(import.meta.dirname, 'visual/baselines/game-types');
const OUTPUT_DIR = resolve(import.meta.dirname, 'visual/output');
const GAMES_DIR = resolve(import.meta.dirname, '../games');

const DIFF_THRESHOLD = 0.001;
const PIXEL_TOLERANCE = 0.1;
const UPDATE = process.env.SLOTFORGE_UPDATE_VISUAL === '1';

interface GameCase {
  readonly name: string;
  readonly game: string;
  /** What this case is here to cover, and the parity test's key. */
  readonly covers: string;
  /**
   * Canonical state to seek to. Reel slots only — a draw game resolves in one
   * step and has no timeline.
   */
  readonly state?: string;
  /** Extra rounds to play, to reach a board worth photographing. */
  readonly pulls?: number;
  /**
   * Seed label, when the default does not reach the moment worth pinning.
   *
   * Hold-and-spin triggers about once in 240 rounds, so on the shared seed the
   * frame was a plain losing spin: the case covered the *game* and never once
   * the *mechanic*. `hold-47` triggers on its first round, which is the whole
   * reason to photograph that game at all.
   */
  readonly seed?: string;
}

const CASES: readonly GameCase[] = [
  { name: 'slot-lines', game: 'frost-vault', covers: 'lines', state: 'reels-stopped' },
  { name: 'slot-ways', game: 'nightjar-bazaar', covers: 'ways', state: 'reels-stopped' },
  { name: 'slot-cluster', game: 'lichen-and-lead', covers: 'cluster', state: 'reels-stopped' },
  { name: 'slot-megaways', game: 'kilnwright', covers: 'megaways', state: 'reels-stopped' },
  { name: 'cascade', game: 'quarry-and-quartz', covers: 'cascade', state: 'settled' },
  {
    name: 'hold-and-spin',
    game: 'tallow-and-tin',
    covers: 'hold-and-spin',
    state: 'settled',
    seed: 'hold-47',
  },
  { name: 'instant-win', game: 'foil-and-flame', covers: 'instant-win', pulls: 2 },
  { name: 'draw-keno', game: 'harbour-ledger', covers: 'keno' },
  { name: 'draw-wheel', game: 'verdigris-wheel', covers: 'wheel', pulls: 4 },
  { name: 'draw-roulette', game: 'marble-orbit', covers: 'roulette', pulls: 2 },
  { name: 'draw-dice', game: 'bone-and-salt', covers: 'dice' },
  { name: 'draw-bingo', game: 'parish-hall', covers: 'bingo', pulls: 3 },
  { name: 'draw-baccarat', game: 'salt-and-shoe', covers: 'baccarat' },
];

async function capture(page: Page, visual: GameCase): Promise<Buffer> {
  const query = [
    `game=${visual.game}`,
    `seed=${visual.seed ?? 'gate'}`,
    ...(visual.state ? ['headlessFast=1', `state=${visual.state}`] : []),
  ].join('&');

  await page.goto(`/?${query}`);
  await page.waitForFunction(() => window.__slotforge?.done === true, undefined, {
    timeout: 60_000,
  });

  for (let i = 0; i < (visual.pulls ?? 0); i++) {
    await page.evaluate(() => window.__slotforge.replay());
    await page.waitForFunction(() => window.__slotforge?.done === true, undefined, {
      timeout: 60_000,
    });
  }

  if (visual.state) {
    const index = await page.evaluate((s) => window.__slotforge.indexForState(s), visual.state);
    expect(
      index,
      `the round for "${visual.name}" never reaches the "${visual.state}" state`,
    ).toBeGreaterThanOrEqual(-1);
    await page.evaluate((s) => window.__slotforge.seekToState(s), visual.state);
  }

  // Let the renderer settle on the sought frame before photographing it.
  await page.waitForTimeout(150);

  const canvas = page.locator('#stage canvas');
  await expect(canvas).toBeVisible();
  return canvas.screenshot({ animations: 'disabled' });
}

test.describe('game-type visual regression', () => {
  for (const visual of CASES) {
    test(`${visual.name}`, async ({ page }) => {
      expect(
        existsSync(join(GAMES_DIR, visual.game, 'spec.json')),
        `games/${visual.game} has not been built — run gates/s06.sh, which builds the fixtures first`,
      ).toBe(true);

      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });

      const actual = await capture(page, visual);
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

  /**
   * The teeth. Read off the schema rather than from a list kept by hand, so a
   * seventh draw kind or a fifth pay mode fails this gate the moment it is
   * declared — which is the failure that did not happen the first six times.
   */
  test('every draw kind, pay mode and game type has a baseline', () => {
    const covered = new Set(CASES.map((c) => c.covers));
    const drawKinds = DrawSchema.options.map((option) => option.shape.kind.value);
    const payModes = PayModeSchema.options.map((option) => option.shape.kind.value);

    const missing = [...drawKinds, ...payModes, 'instant-win', 'cascade', 'hold-and-spin'].filter(
      (kind) => !covered.has(kind),
    );

    expect(
      missing,
      'these are built and certified but no gate has ever looked at one: ' + missing.join(', '),
    ).toEqual([]);
  });
});
