import { describe, expect, it } from 'vitest';
import type { Draw } from '@slotforge/spec';
import { baccaratCounts } from '../src/baccarat';
import { enumerateDraw, enumeratedIds } from '../src/draw';
import { drawOutcomeIds } from '@slotforge/spec';

const rate = (part: bigint, whole: bigint): number => (Number(part) / Number(whole)) * 100;

describe('the baccarat enumeration', () => {
  /**
   * The external check, and the reason this enumeration was safe to write at
   * all. An eight-deck shoe has published figures; a slip anywhere in the
   * third-card table produces a perfectly legal-looking game whose aggregate
   * moves, and only this test would notice.
   */
  it('reproduces the published eight-deck figures', () => {
    const c = baccaratCounts(8);
    expect(rate(c.banker, c.total)).toBeCloseTo(45.8597, 3);
    expect(rate(c.player, c.total)).toBeCloseTo(44.6247, 3);
    expect(rate(c.tie, c.total)).toBeCloseTo(9.5156, 3);
  });

  it('accounts for every ordered six-card draw', () => {
    for (const decks of [1, 2, 6, 8]) {
      const c = baccaratCounts(decks);
      expect(c.banker + c.player + c.tie, `${String(decks)} decks`).toBe(c.total);
    }
  });

  /**
   * The banker edge is a property of the drawing rules, not of the shoe size,
   * so it must survive every deck count — but it does drift slightly, and a
   * model that ignored the shoe entirely would give the same answer for all of
   * them. This is the check that the enumeration is really without replacement.
   */
  it('gives the banker a small edge at every deck count, and not the same one', () => {
    const edges = [1, 2, 6, 8].map((decks) => {
      const c = baccaratCounts(decks);
      return rate(c.banker, c.total) - rate(c.player, c.total);
    });
    for (const edge of edges) {
      expect(edge).toBeGreaterThan(0.5);
      expect(edge).toBeLessThan(2);
    }
    expect(new Set(edges.map((e) => e.toFixed(4))).size, 'the deck count changed nothing').toBe(
      edges.length,
    );
  });
});

describe('a baccarat table', () => {
  const TABLE: Draw = {
    kind: 'baccarat',
    decks: 8,
    bets: [
      { id: 'banker', label: 'Banker', backs: 'banker', weight: 1, symbolId: 'BANKER' },
      { id: 'player', label: 'Player', backs: 'player', weight: 1, symbolId: 'PLAYER' },
      { id: 'tie', label: 'Tie', backs: 'tie', weight: 1, symbolId: 'TIE' },
    ],
  };

  it('enumerates exactly the ids the spec says it does', () => {
    expect(enumeratedIds(TABLE)).toEqual(drawOutcomeIds(TABLE));
  });

  /**
   * A tie **pushes** a banker or player bet. Folding that into `lose` would
   * take nearly a whole percentage point off the return and the figure would
   * still look plausible — which is exactly why `push` is enumerated.
   */
  it('gives the side bets a push and the tie bet none', () => {
    const space = enumerateDraw(TABLE, new Map());
    const waysOf = (id: string): bigint => space.outcomes.find((o) => o.id === id)?.ways ?? -1n;
    const counts = baccaratCounts(8);

    expect(waysOf('banker-push')).toBe(counts.tie);
    expect(waysOf('player-push')).toBe(counts.tie);
    expect(waysOf('tie-push')).toBe(0n);
    expect(waysOf('tie-win')).toBe(counts.tie);
    expect(waysOf('tie-lose')).toBe(counts.banker + counts.player);
  });

  /**
   * The house edges, as the conventional paytable produces them: banker at
   * 19:20 after commission, player at even money, tie at 8:1. These are the
   * numbers a player would look up, and they fall out of the enumeration rather
   * than being asserted into it.
   */
  it('produces the textbook house edges under the conventional paytable', () => {
    const payouts = new Map([
      ['banker-win', 1.95],
      ['banker-push', 1],
      ['player-win', 2],
      ['player-push', 1],
      ['tie-win', 9],
    ]);
    const space = enumerateDraw(TABLE, payouts);
    const counts = baccaratCounts(8);

    const returnOf = (bet: string): number => {
      const ways = space.outcomes.filter((o) => o.id.startsWith(`${bet}-`));
      const paid = ways.reduce((sum, o) => sum + Number(o.ways) * o.multiplierX, 0);
      return (paid / Number(counts.total)) * 100;
    };

    expect(returnOf('banker')).toBeCloseTo(98.94, 1); // 1.06% edge
    expect(returnOf('player')).toBeCloseTo(98.76, 1); // 1.24% edge
    expect(returnOf('tie')).toBeCloseTo(85.64, 1); // 14.36% edge
  });
});
