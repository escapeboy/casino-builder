import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { RoundScenario } from '@slotforge/engine-core';
import { formatViolations, verifyEventLog } from '../packages/presentation/src/contract';
import type { PresentationEvent } from '../packages/presentation/src/events';

interface GoldenCase {
  id: string;
  describes: string;
  seed: string;
  roundId: string;
  totalWin: number;
  steps: number;
  events: number;
}

const golden = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'golden/seeds.json'), 'utf8'),
) as { cases: GoldenCase[] };

interface HarnessState {
  done: boolean;
  error: string | null;
  scenario: RoundScenario | null;
  eventLog: PresentationEvent[];
}

/** Collects console errors and page exceptions for the "zero console errors" assertion. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('requestfailed', (request) => {
    errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ''}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400)
      errors.push(`http ${String(response.status())}: ${response.url()}`);
  });
  return errors;
}

async function runRound(page: Page, seed: string): Promise<HarnessState> {
  await page.goto(`/?seed=${seed}&headlessFast=1`);
  await page.waitForFunction(() => window.__slotforge?.done === true, undefined, {
    timeout: 60_000,
  });
  return page.evaluate(() => ({
    done: window.__slotforge.done,
    error: window.__slotforge.error,
    scenario: window.__slotforge.scenario,
    eventLog: window.__slotforge.eventLog,
  }));
}

test.describe('S5 presentation contract', () => {
  for (const seed of golden.cases) {
    test(`${seed.id} — ${seed.describes}`, async ({ page }) => {
      const errors = watchErrors(page);
      const state = await runRound(page, seed.seed);

      expect(state.error, 'the shell reported a fatal error').toBeNull();
      expect(state.scenario, 'the shell did not expose a scenario').not.toBeNull();
      const scenario = state.scenario!;

      // The rendered round is the round the golden corpus curated.
      expect(scenario.roundId).toBe(seed.roundId);
      expect(scenario.totals.win).toBe(seed.totalWin);
      expect(scenario.steps).toHaveLength(seed.steps);
      expect(state.eventLog).toHaveLength(seed.events);

      // The contract: the event log is an exact retelling of the scenario.
      const violations = verifyEventLog(state.eventLog, scenario);
      expect(violations, formatViolations(violations)).toEqual([]);

      expect(errors, `console/network errors:\n${errors.join('\n')}`).toEqual([]);
    });
  }

  test('the director is deterministic across independent loads', async ({ page }) => {
    const seed = golden.cases[0]!.seed;
    const first = await runRound(page, seed);
    const second = await runRound(page, seed);

    expect(JSON.stringify(second.scenario?.presentation)).toBe(
      JSON.stringify(first.scenario?.presentation),
    );
    expect(JSON.stringify(second.eventLog)).toBe(JSON.stringify(first.eventLog));
  });

  test('replaying in the same page produces the same log', async ({ page }) => {
    const seed = golden.cases[0]!.seed;
    await page.goto(`/?seed=${seed}&headlessFast=1`);
    await page.waitForFunction(() => window.__slotforge?.done === true);
    const first = await page.evaluate(() => JSON.stringify(window.__slotforge.eventLog));

    await page.evaluate(() => window.__slotforge.replay());
    await page.waitForFunction(() => window.__slotforge.done === true);
    const second = await page.evaluate(() => JSON.stringify(window.__slotforge.eventLog));

    expect(second).toBe(first);
  });

  test('every declared asset slot loads', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`/?seed=${golden.cases[0]!.seed}&headlessFast=1&autoplay=0`);
    await page.waitForFunction(() => window.__slotforge?.ready === true);

    const loaded = await page.evaluate(async () => {
      const response = await fetch('/classic-5x3/pack.json');
      const manifest = (await response.json()) as { slots: { id: string; file: string }[] };
      const results = await Promise.all(
        manifest.slots.map(async (slot) => {
          const r = await fetch(`/classic-5x3/${slot.file}`);
          return { id: slot.id, status: r.status };
        }),
      );
      return results;
    });

    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.filter((slot) => slot.status !== 200)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
