import { asReelSlot, type GameSpec } from '@slotforge/spec';
import { compileGame } from './compile';
import { compileDraw, playDraw } from './draw';
import { compileCard, playCard } from './instant-win';
import type { Rng } from './rng';
import { runRound, type PlayRoundOptions } from './round';
import type { GameTypeId, Provenance, RoundScenario } from './scenario';

/** Everything a round needs beyond the RNG: who it is, and where its randomness came from. */
export type RoundIdentity = PlayRoundOptions & {
  readonly roundId: string;
  readonly provenance: Provenance;
};

/**
 * A compiled game, seen through the narrowest interface a caller needs to play
 * rounds of it.
 *
 * Deliberately opaque. The reel-slot compiler produces a structure full of
 * typed arrays that the slot maths reads directly, and that is fine — but the
 * orchestrator, the pool builder and the compliance writer need none of it.
 * They need a bet, a ceiling, and a way to play. Keeping the façade this thin
 * is what lets a second game type arrive without those three learning what a
 * reel is.
 */
export interface CompiledRound {
  readonly gameType: GameTypeId;
  /** Total stake for one round, in minor units. */
  readonly totalBet: number;
  /** Round win ceiling in minor units, cap already applied. */
  readonly maxWin: number;
  /** The same ceiling as a multiple of the total bet, for reporting. */
  readonly maxWinCapX: number;
  playRound(rng: Rng, options: RoundIdentity): RoundScenario;
}

export interface GameEngine {
  readonly gameType: GameTypeId;
  compile(spec: GameSpec, rtpConfigId: string): CompiledRound;
}

const REEL_SLOT_ENGINE: GameEngine = {
  gameType: 'reel-slot',
  compile(spec, rtpConfigId) {
    const game = compileGame(asReelSlot(spec), rtpConfigId);
    return {
      gameType: 'reel-slot',
      totalBet: game.totalBet,
      maxWin: game.maxWin,
      maxWinCapX: game.maxWinCapX,
      playRound: (rng, options) => runRound(game, rng, options),
    };
  },
};

const INSTANT_WIN_ENGINE: GameEngine = {
  gameType: 'instant-win',
  compile(spec, rtpConfigId) {
    const card = compileCard(spec, rtpConfigId);
    return {
      gameType: 'instant-win',
      totalBet: card.totalBet,
      maxWin: card.maxWin,
      maxWinCapX: card.config.maxWinCapX,
      playRound: (rng, options) => playCard(card, rng, options),
    };
  },
};

const DRAW_GAME_ENGINE: GameEngine = {
  gameType: 'draw-game',
  compile(spec, rtpConfigId) {
    const game = compileDraw(spec, rtpConfigId);
    return {
      gameType: 'draw-game',
      totalBet: game.totalBet,
      maxWin: game.maxWin,
      maxWinCapX: game.config.maxWinCapX,
      playRound: (rng, options) => playDraw(game, rng, options),
    };
  },
};

const ENGINES = new Map<GameTypeId, GameEngine>([
  ['reel-slot', REEL_SLOT_ENGINE],
  ['instant-win', INSTANT_WIN_ENGINE],
  ['draw-game', DRAW_GAME_ENGINE],
]);

export function engineFor(gameType: GameTypeId): GameEngine {
  const engine = ENGINES.get(gameType);
  if (!engine) throw new Error(`no engine registered for game type "${gameType}"`);
  return engine;
}

/** Compiles whatever kind of game the spec declares. */
export function compileRound(spec: GameSpec, rtpConfigId: string): CompiledRound {
  return engineFor(spec.gameType).compile(spec, rtpConfigId);
}

export function registeredGameTypes(): readonly GameTypeId[] {
  return [...ENGINES.keys()];
}
