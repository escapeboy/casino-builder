import {
  asInstantWin,
  getInstantWinRtpConfig,
  totalBetMinor,
  type GameSpec,
  type InstantWinRtpConfig,
  type InstantWinSpec,
  type Prize,
} from '@slotforge/spec';
import type { Rng } from './rng';
import type { CardRevealStep, Provenance, RoundScenario } from './scenario';
import { ROUND_SCENARIO_CONTRACT_VERSION } from './scenario';

export interface CompiledCard {
  readonly spec: InstantWinSpec;
  readonly config: InstantWinRtpConfig;
  readonly totalBet: number;
  readonly maxWin: number;
  readonly rows: number;
  readonly cols: number;
  readonly matchCount: number;
  /** Prizes in weight order, with the running total that selects them. */
  readonly prizes: readonly { readonly prize: Prize; readonly upTo: number }[];
  readonly weightTotal: number;
  readonly symbolIds: readonly string[];
}

export function compileCard(spec: GameSpec, rtpConfigId: string): CompiledCard {
  const card = asInstantWin(spec);
  const config = getInstantWinRtpConfig(card, rtpConfigId);
  const byId = new Map(card.prizes.map((p) => [p.id, p]));

  let running = 0;
  const prizes: { prize: Prize; upTo: number }[] = [];
  for (const { prizeId, weight } of config.weights) {
    const prize = byId.get(prizeId);
    // The `PRIZE_WEIGHTS_INCOMPLETE` rule rejects this before compilation; the
    // throw is here so a hand-built config cannot silently drop a prize.
    if (!prize) throw new Error(`config "${config.id}" weights unknown prize "${prizeId}"`);
    running += weight;
    prizes.push({ prize, upTo: running });
  }
  if (running !== config.weightTotal) {
    throw new Error(
      `config "${config.id}" weights sum to ${String(running)}, not ${String(config.weightTotal)}`,
    );
  }

  const totalBet = totalBetMinor(card);
  return {
    spec: card,
    config,
    totalBet,
    maxWin: config.maxWinCapX * totalBet,
    rows: card.card.rows,
    cols: card.card.cols,
    matchCount: card.card.matchCount,
    prizes,
    weightTotal: config.weightTotal,
    symbolIds: card.symbols.map((s) => s.id),
  };
}

/**
 * Plays one card.
 *
 * The prize is drawn **first**, from the weights alone, and the panels are then
 * filled to display it. That is the opposite of a reel slot, where the grid is
 * drawn and the win falls out of it — and it is why the RTP here is arithmetic
 * rather than something to be tuned towards: the payout distribution *is* the
 * weight table.
 */
export function playCard(
  game: CompiledCard,
  rng: Rng,
  options: { readonly roundId: string; readonly provenance: Provenance },
): RoundScenario {
  const roll = rng.nextBelow(game.weightTotal);
  const chosen = game.prizes.find((p) => roll < p.upTo) ?? game.prizes[game.prizes.length - 1];
  if (!chosen) throw new Error('the rtpConfig weights no prizes at all');
  const prize = chosen.prize;

  const win = Math.round(prize.multiplierX * game.totalBet);
  const matchSymbolId = prize.multiplierX > 0 ? prize.symbolId : null;
  const { panels, matched } = fillPanels(game, rng, matchSymbolId);

  const step: CardRevealStep = {
    kind: 'card-reveal',
    index: 0,
    panels,
    matchSymbolId,
    matched,
    prizeId: prize.id,
    win,
  };

  return {
    contractVersion: ROUND_SCENARIO_CONTRACT_VERSION,
    gameType: 'instant-win',
    gameId: game.spec.id,
    roundId: options.roundId,
    provenance: options.provenance,
    steps: [step],
    totals: { bet: game.totalBet, win },
  };
}

/**
 * Lays out a card that shows the drawn outcome and nothing else.
 *
 * The filler draws from a bag holding each *other* symbol exactly
 * `matchCount - 1` times, so no symbol the player was not paid for can reach a
 * winning count. Without that bound a losing card could display three of a kind
 * — a card that looks like a win and pays nothing, which is the one thing a
 * scratch game must never do. `CARD_SYMBOLS_INSUFFICIENT` guarantees the bag is
 * large enough to fill the card.
 */
function fillPanels(
  game: CompiledCard,
  rng: Rng,
  matchSymbolId: string | null,
): { panels: string[][]; matched: [number, number][] } {
  const total = game.rows * game.cols;
  const positions: [number, number][] = [];
  for (let col = 0; col < game.cols; col++) {
    for (let row = 0; row < game.rows; row++) positions.push([col, row]);
  }
  shuffle(positions, rng);

  const matched: [number, number][] = matchSymbolId ? positions.slice(0, game.matchCount) : [];
  const rest = positions.slice(matched.length);

  const bag: string[] = [];
  for (const id of game.symbolIds) {
    if (id === matchSymbolId) continue;
    for (let i = 0; i < game.matchCount - 1; i++) bag.push(id);
  }
  if (bag.length < rest.length) {
    throw new Error(
      `cannot fill ${String(total)} panels without an unintended match: ` +
        `${String(game.symbolIds.length)} symbols allow ${String(bag.length)} safe panels`,
    );
  }
  shuffle(bag, rng);

  const panels: string[][] = Array.from({ length: game.cols }, () =>
    Array.from({ length: game.rows }, () => ''),
  );
  matched.forEach(([col, row]) => {
    const column = panels[col];
    if (column && matchSymbolId) column[row] = matchSymbolId;
  });
  rest.forEach(([col, row], i) => {
    const column = panels[col];
    const id = bag[i];
    if (column && id) column[row] = id;
  });

  return { panels, matched };
}

/** Fisher-Yates against the round's own stream, so the layout is part of the seed. */
function shuffle<T>(items: T[], rng: Rng): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng.nextBelow(i + 1);
    const a = items[i];
    const b = items[j];
    if (a !== undefined && b !== undefined) {
      items[i] = b;
      items[j] = a;
    }
  }
}
