import { describe, expect, it } from 'vitest';
import {
  IllegalTransitionError,
  ROUND_STATES,
  RoundMachine,
  illegalTransitionPairs,
} from '../src/machine';
import { playRoundCompiled } from '../src/round';
import { seedFromString } from '../src/rng';
import { classicGame } from './helpers';

describe('round state machine', () => {
  it('walks the happy path for a round without a feature', () => {
    const m = new RoundMachine();
    m.to('spinning');
    m.to('evaluating');
    m.to('presenting');
    m.to('settled');
    m.assertSettled();
    expect(m.history).toEqual(['idle', 'spinning', 'evaluating', 'presenting', 'settled']);
  });

  it('walks the nested path for a round with free spins', () => {
    const m = new RoundMachine();
    m.to('spinning');
    m.to('evaluating');
    m.to('presenting');
    m.to('feature');
    for (let i = 0; i < 3; i++) {
      m.to('spinning');
      m.to('evaluating');
      m.to('presenting');
      m.to('feature');
    }
    m.to('settled');
    m.assertSettled();
  });

  it('rejects every illegal transition', () => {
    const pairs = illegalTransitionPairs();
    // 7 states -> 49 ordered pairs. 10 are legal: idle->spinning,
    // spinning->evaluating, evaluating->presenting,
    // presenting->{cascading,feature,settled}, cascading->evaluating,
    // feature->{spinning,feature,settled}. Everything else must be rejected.
    expect(pairs).toHaveLength(ROUND_STATES.length * ROUND_STATES.length - 10);

    for (const [from, to] of pairs) {
      const m = new RoundMachine();
      // Drive the machine to `from` along a legal path.
      const route: Record<string, string[]> = {
        idle: [],
        spinning: ['spinning'],
        evaluating: ['spinning', 'evaluating'],
        presenting: ['spinning', 'evaluating', 'presenting'],
        cascading: ['spinning', 'evaluating', 'presenting', 'cascading'],
        feature: ['spinning', 'evaluating', 'presenting', 'feature'],
        settled: ['spinning', 'evaluating', 'presenting', 'settled'],
      };
      for (const state of route[from] ?? []) m.to(state as never);
      expect(m.state).toBe(from);
      expect(m.can(to)).toBe(false);
      expect(() => m.to(to), `${from} -> ${to} must be rejected`).toThrow(IllegalTransitionError);
    }
  });

  it('names both ends of the illegal transition in the error', () => {
    const m = new RoundMachine();
    try {
      m.to('settled');
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalTransitionError);
      const illegal = error as IllegalTransitionError;
      expect(illegal.from).toBe('idle');
      expect(illegal.to).toBe('settled');
      expect(illegal.message).toContain('only spinning are legal');
    }
  });

  it('refuses to settle twice', () => {
    const m = new RoundMachine();
    m.to('spinning');
    m.to('evaluating');
    m.to('presenting');
    m.to('settled');
    expect(() => m.to('settled')).toThrow(/terminal/);
  });

  it('is exercised by real rounds — every produced round settles', () => {
    const g = classicGame();
    for (let i = 0; i < 500; i++) {
      // playRoundCompiled calls assertSettled internally; reaching here at all
      // means the machine accepted the ordering the round drove it through.
      expect(
        playRoundCompiled(g, seedFromString(`machine-${String(i)}`)).steps.length,
      ).toBeGreaterThan(0);
    }
  });
});
