import type { DealtHand, RoundScenario, RoundStep, SpinStep } from '@slotforge/engine-core';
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
    fail(
      'MISSING_ROUND_SETTLED',
      `log[${String(log.length - 1)}]`,
      'round:settled',
      last?.type ?? '<empty log>',
    );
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
      if (
        started?.type !== 'spin:started' ||
        started.stepIndex !== step.index ||
        started.kind !== expectedKind
      ) {
        fail(
          'SPIN_STARTED_MISMATCH',
          at,
          `spin:started ${expectedKind} @${String(step.index)}`,
          started,
        );
      }

      for (let reel = 0; reel < step.stops.length; reel++) {
        const event = next();
        if (event?.type !== 'reel:stopped') {
          fail('REEL_STOPPED_MISSING', `${at}.reel[${String(reel)}]`, 'reel:stopped', event);
          continue;
        }
        if (event.stepIndex !== step.index || event.reel !== reel) {
          fail(
            'REEL_ORDER_MISMATCH',
            `${at}.reel[${String(reel)}]`,
            `reel ${String(reel)} of step ${String(step.index)}`,
            event,
          );
        }
        if (event.stop !== step.stops[reel]) {
          fail('REEL_STOP_MISMATCH', `${at}.stops[${String(reel)}]`, step.stops[reel], event.stop);
        }
        const symbols = step.grid[reel] ?? [];
        if (
          event.symbols.length !== symbols.length ||
          event.symbols.some((s, i) => s !== symbols[i])
        ) {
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
          fail(
            'WIN_IDENTITY_MISMATCH',
            `${at}.wins`,
            `${win.id} @${String(step.index)}`,
            `${event.lineId} @${String(event.stepIndex)}`,
          );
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
          fail(
            'FEATURE_ENTER_MISMATCH',
            at,
            `feature:entered +${String(step.spinsAwarded)}`,
            event,
          );
        }
        break;
      case 'feature-retrigger':
        if (
          event?.type !== 'feature:retriggered' ||
          event.stepIndex !== step.index ||
          event.spinsAwarded !== step.spinsAwarded
        ) {
          fail(
            'FEATURE_RETRIGGER_MISMATCH',
            at,
            `feature:retriggered +${String(step.spinsAwarded)}`,
            event,
          );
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
      case 'card-reveal': {
        if (event?.type !== 'card:revealed' || event.stepIndex !== step.index) {
          fail('CARD_REVEAL_MISSING', at, `card:revealed @${String(step.index)}`, event);
          break;
        }
        // Every panel, not just the paying ones. A card that showed the right
        // win over the wrong layout would still be lying about what the player
        // was looking at.
        if (!sameGrid(event.panels, step.panels)) {
          fail('CARD_PANELS_MISMATCH', `${at}.panels`, step.panels, event.panels);
        }
        if (event.matchSymbolId !== step.matchSymbolId) {
          fail(
            'CARD_MATCH_MISMATCH',
            `${at}.matchSymbolId`,
            step.matchSymbolId,
            event.matchSymbolId,
          );
        }
        if (!samePositions(event.matched, step.matched)) {
          fail('CARD_MATCHED_MISMATCH', `${at}.matched`, step.matched, event.matched);
        }
        if (event.win !== step.win) {
          fail('CARD_WIN_MISMATCH', `${at}.win`, step.win, event.win);
        }
        break;
      }

      case 'cascade': {
        if (event?.type !== 'cascade:stepped' || event.stepIndex !== step.index) {
          fail('CASCADE_MISSING', at, `cascade:stepped @${String(step.index)}`, event);
          break;
        }
        if (event.cascadeNumber !== step.cascadeNumber) {
          fail(
            'CASCADE_NUMBER_MISMATCH',
            `${at}.cascadeNumber`,
            step.cascadeNumber,
            event.cascadeNumber,
          );
        }
        if (!samePositions(event.cleared, step.cleared)) {
          fail('CASCADE_CLEARED_MISMATCH', `${at}.cleared`, step.cleared, event.cleared);
        }
        // The refilled grid, not just the win. A cascade that showed the right
        // money over the wrong symbols would be lying about the thing the
        // player is actually watching fall.
        if (!sameGrid(event.grid, step.grid)) {
          fail('CASCADE_GRID_MISMATCH', `${at}.grid`, step.grid, event.grid);
        }
        if (event.multiplier !== step.multiplier) {
          fail(
            'CASCADE_MULTIPLIER_MISMATCH',
            `${at}.multiplier`,
            step.multiplier,
            event.multiplier,
          );
        }
        if (event.amount !== step.win) {
          fail('CASCADE_WIN_MISMATCH', `${at}.win`, step.win, event.amount);
        }
        break;
      }

      case 'hold-respin': {
        if (event?.type !== 'hold:respun' || event.stepIndex !== step.index) {
          fail('HOLD_RESPIN_MISSING', at, `hold:respun @${String(step.index)}`, event);
          break;
        }
        if (!sameGrid(event.grid, step.grid)) {
          fail('HOLD_GRID_MISMATCH', `${at}.grid`, step.grid, event.grid);
        }
        // Position *and* value. A board that showed the right locked cells with
        // the wrong values on them would still add up to the right award, and
        // the player would be reading numbers the round never assigned.
        if (!sameLocked(event.locked, step.locked)) {
          fail('HOLD_LOCKED_MISMATCH', `${at}.locked`, step.locked, event.locked);
        }
        if (!samePositions(event.landed, step.landed)) {
          fail('HOLD_LANDED_MISMATCH', `${at}.landed`, step.landed, event.landed);
        }
        if (event.respinsRemaining !== step.respinsRemaining) {
          fail(
            'HOLD_RESPINS_MISMATCH',
            `${at}.respinsRemaining`,
            step.respinsRemaining,
            event.respinsRemaining,
          );
        }
        break;
      }

      case 'hold-award': {
        if (event?.type !== 'hold:awarded' || event.stepIndex !== step.index) {
          fail('HOLD_AWARD_MISSING', at, `hold:awarded @${String(step.index)}`, event);
          break;
        }
        if (event.amount !== step.win) {
          fail('HOLD_AWARD_MISMATCH', `${at}.win`, step.win, event.amount);
        }
        if (event.lockedCount !== step.lockedCount) {
          fail('HOLD_COUNT_MISMATCH', `${at}.lockedCount`, step.lockedCount, event.lockedCount);
        }
        break;
      }

      case 'draw-reveal': {
        if (event?.type !== 'draw:revealed' || event.stepIndex !== step.index) {
          fail('DRAW_REVEAL_MISSING', at, `draw:revealed @${String(step.index)}`, event);
          break;
        }
        // Order matters as much as membership. A board that showed the right
        // numbers in the wrong sequence would be a different reveal — and for
        // keno the sequence is the whole drama.
        if (!sameList(event.drawn, step.drawn)) {
          fail('DRAW_DRAWN_MISMATCH', `${at}.drawn`, step.drawn, event.drawn);
        }
        if (!sameList(event.picked, step.picked)) {
          fail('DRAW_PICKED_MISMATCH', `${at}.picked`, step.picked, event.picked);
        }
        if (!sameList(event.matched, step.matched)) {
          fail('DRAW_MATCHED_MISMATCH', `${at}.matched`, step.matched, event.matched);
        }
        if (event.outcomeId !== step.outcomeId) {
          fail('DRAW_OUTCOME_MISMATCH', `${at}.outcomeId`, step.outcomeId, event.outcomeId);
        }
        if (event.win !== step.win) {
          fail('DRAW_WIN_MISMATCH', `${at}.win`, step.win, event.win);
        }
        // Baccarat's split. A row of six values in deal order does not say
        // whose the fifth card is, so the step carries the division — and a
        // renderer told the wrong one would draw a losing hand as the winner
        // while every other field agreed with the round.
        if (!sameHands(event.hands, step.hands)) {
          fail('DRAW_HANDS_MISMATCH', `${at}.hands`, step.hands, event.hands);
        }
        break;
      }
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
    scenario.steps.flatMap((s) => {
      if (isSpinStep(s)) return s.wins.map((w) => `${w.id}:${String(w.amount)}`);
      if (s.kind === 'card-reveal' && s.win > 0) return [`${s.prizeId ?? ''}:${String(s.win)}`];
      return [];
    }),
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

function sameGrid(a: readonly (readonly string[])[], b: readonly (readonly string[])[]): boolean {
  return (
    a.length === b.length &&
    a.every((column, i) => {
      const other = b[i] ?? [];
      return column.length === other.length && column.every((id, j) => id === other[j]);
    })
  );
}

function samePositions(
  a: readonly (readonly [number, number])[],
  b: readonly (readonly [number, number])[],
): boolean {
  return a.length === b.length && a.every((p, i) => p[0] === b[i]?.[0] && p[1] === b[i]?.[1]);
}

function sameLocked(
  a: readonly { readonly position: readonly [number, number]; readonly multiplierX: number }[],
  b: readonly { readonly position: readonly [number, number]; readonly multiplierX: number }[],
): boolean {
  return (
    a.length === b.length &&
    a.every((cell, i) => {
      const other = b[i];
      return (
        cell.position[0] === other?.position[0] &&
        cell.position[1] === other.position[1] &&
        cell.multiplierX === other.multiplierX
      );
    })
  );
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function sameHands(
  a: readonly DealtHand[] | undefined,
  b: readonly DealtHand[] | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.length === b.length &&
    a.every((hand, i) => {
      const other = b[i];
      return (
        other !== undefined &&
        hand.label === other.label &&
        hand.total === other.total &&
        sameList(hand.cards, other.cards)
      );
    })
  );
}

function describe(value: unknown): string {
  if (value === undefined) return '<missing>';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}
