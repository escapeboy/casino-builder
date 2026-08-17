import type { RoundScenario } from '@slotforge/engine-core';
import type { PresentationBus, PresentationEvent } from './events';

/**
 * Turns a card scenario into the event log the contract checks.
 *
 * There is no scheduler here and no director. A card has one already-decided
 * step, so there is nothing to stagger and no timeline to seek through — but it
 * still goes through a bus, so the same `verifyEventLog` that guards the slot
 * guards this too. A renderer wired straight to the scenario would have been
 * simpler and unverifiable.
 */
export function emitCardRound(scenario: RoundScenario, bus: PresentationBus): PresentationEvent[] {
  const emitted: PresentationEvent[] = [];
  const emit = (event: PresentationEvent): void => {
    emitted.push(event);
    bus.emit(event);
  };

  emit({ type: 'round:started', roundId: scenario.roundId, bet: scenario.totals.bet });

  for (const step of scenario.steps) {
    if (step.kind !== 'card-reveal') continue;
    emit({
      type: 'card:revealed',
      stepIndex: step.index,
      panels: step.panels,
      matchSymbolId: step.matchSymbolId,
      matched: step.matched,
      prizeId: step.prizeId,
      win: step.win,
    });
  }

  emit({ type: 'round:settled', roundId: scenario.roundId, win: scenario.totals.win });
  return emitted;
}
