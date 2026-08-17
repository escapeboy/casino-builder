import type { RoundScenario } from '@slotforge/engine-core';
import type { PresentationBus, PresentationEvent } from './events';

/**
 * Turns a draw scenario into the event log the contract checks.
 *
 * Same shape as the card player, and for the same reason: one already-decided
 * step, nothing to stagger, no timeline to seek — but still through a bus, so
 * that `verifyEventLog` guards this game type exactly as it guards the slot. A
 * renderer wired straight to the scenario would have been simpler and
 * unverifiable, which is the trade this whole layer exists to refuse.
 *
 * Every field is copied from the step rather than recomputed. Nothing here
 * intersects `drawn` with `picked` to work out the matches — the engine already
 * decided them, and a presentation that re-derived them could disagree with the
 * round it is supposed to be showing.
 */
export function emitDrawRound(scenario: RoundScenario, bus: PresentationBus): PresentationEvent[] {
  const emitted: PresentationEvent[] = [];
  const emit = (event: PresentationEvent): void => {
    emitted.push(event);
    bus.emit(event);
  };

  emit({ type: 'round:started', roundId: scenario.roundId, bet: scenario.totals.bet });

  for (const step of scenario.steps) {
    if (step.kind !== 'draw-reveal') continue;
    emit({
      type: 'draw:revealed',
      stepIndex: step.index,
      drawn: step.drawn,
      picked: step.picked,
      matched: step.matched,
      outcomeId: step.outcomeId,
      win: step.win,
      ...(step.hands ? { hands: step.hands } : {}),
    });
  }

  emit({ type: 'round:settled', roundId: scenario.roundId, win: scenario.totals.win });
  return emitted;
}
