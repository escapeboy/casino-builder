import type { RoundScenario, RoundStep, SpinStep } from '@slotforge/engine-core';
import type { PresentationEvent } from './events';

// Type-only imports on purpose: this module is loaded by the Playwright runner
// as well as by Vitest, and keeping it free of runtime imports means it needs no
// bundling or path mapping to be shared between the two.
function isSpinStep(step: RoundStep): step is SpinStep {
  return step.kind === 'base-spin' || step.kind === 'free-spin';
}

export interface ContractViolation {
  readonly code: string;
  readonly at: string;
  readonly expected: string;
  readonly actual: string;
}

/**
 * The presentation contract, as a pure function (constitution #5).
 *
 * Returns every way in which an event log fails to be an exact retelling of a
 * `RoundScenario`. Shared deliberately: the Node suite and the Playwright gate
 * both call this, so "the rendered game agrees with the maths" means the same
 * thing in both places, and S8's self-healing loop gets violations in the same
 * `{code, at, expected, actual}` shape as every other gate.
 */
export function verifyEventLog(
  log: readonly PresentationEvent[],
  scenario: RoundScenario,
): ContractViolation[] {
  const violations: ContractViolation[] = [];
  const fail = (code: string, at: string, expected: unknown, actual: unknown): void => {
    violations.push({ code, at, expected: describe(expected), actual: describe(actual) });
  };

  const first = log[0];
  if (first?.type !== 'round:started') {
    fail('MISSING_ROUND_STARTED', 'log[0]', 'round:started', first?.type ?? '<empty log>');
    return violations;
  }
  if (first.roundId !== scenario.roundId) {
    fail('ROUND_ID_MISMATCH', 'log[0].roundId', scenario.roundId, first.roundId);
  }
  if (first.bet !== scenario.totals.bet) {
    fail('BET_MISMATCH', 'log[0].bet', scenario.totals.bet, first.bet);
  }

  const last = log[log.length - 1];
  if (last?.type !== 'round:settled') {
    fail('MISSING_ROUND_SETTLED', `log[${String(log.length - 1)}]`, 'round:settled', last?.type ?? '<empty log>');
  } else if (last.win !== scenario.totals.win) {
    fail('TOTAL_WIN_MISMATCH', 'round:settled.win', scenario.totals.win, last.win);
  }

  const body = log.slice(1, -1);
  let cursor = 0;
  const next = (): PresentationEvent | undefined => body[cursor++];

  for (const step of scenario.steps) {
    const at = `steps[${String(step.index)}]`;

    if (isSpinStep(step)) {
      const started = next();
      const expectedKind = step.kind === 'base-spin' ? 'base' : 'free';
      if (started?.type !== 'spin:started' || started.stepIndex !== step.index || started.kind !== expectedKind) {
        fail('SPIN_STARTED_MISMATCH', at, `spin:started ${expectedKind} @${String(step.index)}`, started);
      }

      for (let reel = 0; reel < step.stops.length; reel++) {
        const event = next();
        if (event?.type !== 'reel:stopped') {
          fail('REEL_STOPPED_MISSING', `${at}.reel[${String(reel)}]`, 'reel:stopped', event);
          continue;
        }
        if (event.stepIndex !== step.index || event.reel !== reel) {
          fail('REEL_ORDER_MISMATCH', `${at}.reel[${String(reel)}]`, `reel ${String(reel)} of step ${String(step.index)}`, event);
        }
        if (event.stop !== step.stops[reel]) {
          fail('REEL_STOP_MISMATCH', `${at}.stops[${String(reel)}]`, step.stops[reel], event.stop);
        }
        const symbols = step.grid[reel] ?? [];
        if (event.symbols.length !== symbols.length || event.symbols.some((s, i) => s !== symbols[i])) {
          fail('REEL_SYMBOLS_MISMATCH', `${at}.grid[${String(reel)}]`, symbols, event.symbols);
        }
      }

      for (const win of step.wins) {
        const event = next();
        if (event?.type !== 'win:presented') {
          fail('WIN_NOT_PRESENTED', `${at}.wins`, `win:presented ${win.id}`, event);
          continue;
        }
        if (event.stepIndex !== step.index || event.lineId !== win.id) {
          fail('WIN_IDENTITY_MISMATCH', `${at}.wins`, `${win.id} @${String(step.index)}`, `${event.lineId} @${String(event.stepIndex)}`);
        }
        if (event.amount !== win.amount) {
          fail('WIN_AMOUNT_MISMATCH', `${at}.wins[${win.id}]`, win.amount, event.amount);
        }
      }
      continue;
    }

    const event = next();
    switch (step.kind) {
      case 'feature-enter':
        if (
          event?.type !== 'feature:entered' ||
          event.stepIndex !== step.index ||
          event.spinsAwarded !== step.spinsAwarded
        ) {
          fail('FEATURE_ENTER_MISMATCH', at, `feature:entered +${String(step.spinsAwarded)}`, event);
        }
        break;
      case 'feature-retrigger':
        if (
          event?.type !== 'feature:retriggered' ||
          event.stepIndex !== step.index ||
          event.spinsAwarded !== step.spinsAwarded
        ) {
          fail('FEATURE_RETRIGGER_MISMATCH', at, `feature:retriggered +${String(step.spinsAwarded)}`, event);
        }
        break;
      case 'feature-exit':
        if (
          event?.type !== 'feature:exited' ||
          event.stepIndex !== step.index ||
          event.featureWin !== step.featureWin
        ) {
          fail('FEATURE_EXIT_MISMATCH', at, `feature:exited ${String(step.featureWin)}`, event);
        }
        break;
      case 'cap-applied':
        if (
          event?.type !== 'cap:applied' ||
          event.stepIndex !== step.index ||
          event.cappedWin !== step.cappedWin
        ) {
          fail('CAP_MISMATCH', at, `cap:applied ${String(step.cappedWin)}`, event);
        }
        break;
    }
  }

  if (cursor !== body.length) {
    fail(
      'EXTRA_EVENTS',
      'log',
      `${String(cursor)} events after round:started`,
      `${String(body.length)} events (${String(body.length - cursor)} unexplained)`,
    );
  }

  // No invented money: every presented amount must exist in the scenario.
  const known = new Set(
    scenario.steps.flatMap((s) =>
      isSpinStep(s) ? s.wins.map((w) => `${w.id}:${String(w.amount)}`) : [],
    ),
  );
  for (const event of log) {
    if (event.type !== 'win:presented') continue;
    const key = `${event.lineId}:${String(event.amount)}`;
    if (!known.has(key)) {
      fail('INVENTED_WIN', `win:presented ${event.lineId}`, 'an amount the scenario contains', key);
    }
  }

  return violations;
}

export function formatViolations(violations: readonly ContractViolation[]): string {
  return violations
    .map((v) => `  ${v.code} at ${v.at}\n    expected: ${v.expected}\n    actual:   ${v.actual}`)
    .join('\n');
}

function describe(value: unknown): string {
  if (value === undefined) return '<missing>';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}
