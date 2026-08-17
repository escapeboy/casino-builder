import {
  asDrawGame,
  drawOutcomeIds,
  getDrawGameRtpConfig,
  payoutMap,
  totalBetMinor,
  type Draw,
  type DrawGameRtpConfig,
  type DrawGameSpec,
  type GameSpec,
} from '@slotforge/spec';
import {
  binomial,
  hypergeometricWays,
  makeOutcomeSpace,
  type OutcomeSpace,
  type WeightedOutcome,
} from './outcome-space';
import { baccaratCounts, bankerDraws, type BaccaratCounts, type BaccaratResult } from './baccarat';
import type { Rng } from './rng';
import type { DealtHand, DrawRevealStep, Provenance, RoundScenario } from './scenario';
import { ROUND_SCENARIO_CONTRACT_VERSION } from './scenario';

export interface CompiledDraw {
  readonly spec: DrawGameSpec;
  readonly config: DrawGameRtpConfig;
  readonly totalBet: number;
  readonly maxWin: number;
  readonly space: OutcomeSpace;
  /** Outcomes in enumeration order, with the running total that selects them. */
  readonly selector: readonly { readonly outcome: WeightedOutcome; readonly upTo: bigint }[];
}

/**
 * Builds the outcome space a draw game runs on.
 *
 * Every branch here returns counts over a stated denominator rather than
 * probabilities, and `makeOutcomeSpace` then checks that the two agree. An
 * enumerator that forgets a case would otherwise produce a space whose
 * probabilities quietly renormalise over what it did remember — an exactly
 * correct RTP for a game nobody is shipping.
 */
export function enumerateDraw(draw: Draw, payouts: ReadonlyMap<string, number>): OutcomeSpace {
  const multiplierFor = (id: string): number => payouts.get(id) ?? 0;

  switch (draw.kind) {
    case 'keno': {
      const { ways, totalWays } = hypergeometricWays(draw.population, draw.picks, draw.draws);
      return makeOutcomeSpace(
        ways.map((count, hits) => {
          const id = `hit-${String(hits)}`;
          return { id, ways: count, multiplierX: multiplierFor(id) };
        }),
        totalWays,
      );
    }
    case 'roulette': {
      // Two levels of chance in one space: which bet is placed, and whether it
      // comes in. Multiplying the bet's weight by the whole wheel gives both a
      // common denominator, so a straight-up bet and an even-money bet sit in
      // the same distribution without either being renormalised.
      const pockets = BigInt(draw.pockets);
      const total = draw.bets.reduce((sum, b) => sum + BigInt(b.weight) * pockets, 0n);
      return makeOutcomeSpace(
        draw.bets.flatMap((bet) => {
          const weight = BigInt(bet.weight);
          const covers = BigInt(new Set(bet.pockets).size);
          return [
            {
              id: `${bet.id}-win`,
              ways: weight * covers,
              multiplierX: multiplierFor(`${bet.id}-win`),
            },
            {
              id: `${bet.id}-lose`,
              ways: weight * (pockets - covers),
              multiplierX: multiplierFor(`${bet.id}-lose`),
            },
          ];
        }),
        total,
      );
    }
    case 'dice': {
      // Convolution, not enumeration of every face combination: `sides^count`
      // grows past anything reasonable by six dice, while the sum distribution
      // stays `count · sides` wide.
      let ways = [1n];
      for (let die = 0; die < draw.count; die++) {
        const next = new Array<bigint>(ways.length + draw.sides - 1).fill(0n);
        for (let i = 0; i < ways.length; i++) {
          for (let face = 0; face < draw.sides; face++) {
            next[i + face] = (next[i + face] ?? 0n) + (ways[i] ?? 0n);
          }
        }
        ways = next;
      }
      const total = BigInt(draw.sides) ** BigInt(draw.count);
      return makeOutcomeSpace(
        ways.map((count, i) => {
          const id = `sum-${String(draw.count + i)}`;
          return { id, ways: count, multiplierX: multiplierFor(id) };
        }),
        total,
      );
    }
    case 'bingo': {
      // `N(at least one of patterns 0..k)` by inclusion–exclusion, then
      // differenced. The cumulative form is what makes precedence work: the
      // ways for pattern k are the draws that complete *it* and none better,
      // which is exactly `cum[k] - cum[k-1]`.
      const total = binomial(draw.population, draw.calls);
      const cumulative: bigint[] = [];
      for (let k = 0; k < draw.patterns.length; k++) {
        cumulative.push(atLeastOneComplete(draw, k));
      }

      const outcomes: WeightedOutcome[] = draw.patterns.map((pattern, k) => ({
        id: pattern.id,
        ways: (cumulative[k] ?? 0n) - (k > 0 ? (cumulative[k - 1] ?? 0n) : 0n),
        multiplierX: multiplierFor(pattern.id),
      }));
      outcomes.push({
        id: 'no-pattern',
        ways: total - (cumulative[cumulative.length - 1] ?? 0n),
        multiplierX: multiplierFor('no-pattern'),
      });

      return makeOutcomeSpace(outcomes, total);
    }
    case 'baccarat': {
      const counts = baccaratCounts(draw.decks);
      const total = draw.bets.reduce((sum, b) => sum + BigInt(b.weight) * counts.total, 0n);

      return makeOutcomeSpace(
        draw.bets.flatMap((bet) => {
          const weight = BigInt(bet.weight);
          const { win, push, lose } = resultSplit(counts, bet.backs);
          return [
            {
              id: `${bet.id}-win`,
              ways: weight * win,
              multiplierX: multiplierFor(`${bet.id}-win`),
            },
            {
              id: `${bet.id}-push`,
              ways: weight * push,
              multiplierX: multiplierFor(`${bet.id}-push`),
            },
            {
              id: `${bet.id}-lose`,
              ways: weight * lose,
              multiplierX: multiplierFor(`${bet.id}-lose`),
            },
          ];
        }),
        total,
      );
    }
    case 'wheel': {
      const total = draw.segments.reduce((sum, s) => sum + BigInt(s.weight), 0n);
      return makeOutcomeSpace(
        draw.segments.map((segment) => ({
          id: segment.id,
          ways: BigInt(segment.weight),
          multiplierX: multiplierFor(segment.id),
        })),
        total,
      );
    }
    default:
      return assertNever(draw);
  }
}

/** How a hand's three results split for a bet backing one of them. */
function resultSplit(
  counts: BaccaratCounts,
  backs: 'banker' | 'player' | 'tie',
): { win: bigint; push: bigint; lose: bigint } {
  switch (backs) {
    case 'banker':
      return { win: counts.banker, push: counts.tie, lose: counts.player };
    case 'player':
      return { win: counts.player, push: counts.tie, lose: counts.banker };
    case 'tie':
      // A tie bet has no push: it wins or it does not.
      return { win: counts.tie, push: 0n, lose: counts.banker + counts.player };
  }
}

/** The distinct card cells a set of patterns covers between them. */
function unionSize(patterns: readonly { readonly cells: readonly number[] }[]): number {
  const cells = new Set<number>();
  for (const pattern of patterns) for (const cell of pattern.cells) cells.add(cell);
  return cells.size;
}

/**
 * How many `calls`-sized draws complete **at least one** of patterns `0..upTo`.
 *
 * Inclusion–exclusion over subsets: for a subset `T`, every cell in the union of
 * `T` must be called, and the remaining calls come from anywhere else — so that
 * term is `C(population − |∪T|, calls − |∪T|)`. Signs alternate with `|T|`.
 *
 * Exact integer arithmetic throughout, including the subtraction: the terms
 * alternate in sign and are individually enormous, so doing this in doubles
 * would lose the answer to cancellation long before it lost it to overflow.
 */
function atLeastOneComplete(draw: Extract<Draw, { kind: 'bingo' }>, upTo: number): bigint {
  const patterns = draw.patterns.slice(0, upTo + 1);
  let total = 0n;

  for (let mask = 1; mask < 1 << patterns.length; mask++) {
    const chosen = patterns.filter((_, i) => (mask & (1 << i)) !== 0);
    const covered = unionSize(chosen);
    if (covered > draw.calls) continue; // this combination cannot be completed at all

    const ways = binomial(draw.population - covered, draw.calls - covered);
    total += popcount(mask) % 2 === 1 ? ways : -ways;
  }

  return total;
}

function popcount(value: number): number {
  let count = 0;
  for (let v = value; v !== 0; v >>= 1) count += v & 1;
  return count;
}

export function compileDraw(spec: GameSpec, rtpConfigId: string): CompiledDraw {
  const game = asDrawGame(spec);
  const config = getDrawGameRtpConfig(game, rtpConfigId);
  const space = enumerateDraw(game.draw, payoutMap(config));

  let running = 0n;
  const selector = space.outcomes.map((outcome) => {
    running += outcome.ways;
    return { outcome, upTo: running };
  });

  const totalBet = totalBetMinor(game);
  return {
    spec: game,
    config,
    totalBet,
    maxWin: config.maxWinCapX * totalBet,
    space,
    selector,
  };
}

/**
 * Plays one draw.
 *
 * The **outcome is chosen first**, from the enumerated space, and the draw is
 * then constructed to display it — the same inversion the scratch card uses,
 * and for the same reason: the certified figure is a statement about the
 * outcome distribution, so the engine samples that distribution directly rather
 * than simulating physics and hoping the two agree.
 *
 * The alternative — draw twenty balls and count the hits — would be equally
 * correct here, because the enumeration *is* the physics. It is not what runs,
 * because it stops being equally correct the moment a draw kind has a house
 * rule the enumerator has to model anyway.
 */
export function playDraw(
  game: CompiledDraw,
  rng: Rng,
  options: { readonly roundId: string; readonly provenance: Provenance },
): RoundScenario {
  const roll = randomBelow(rng, game.space.totalWays);
  const chosen =
    game.selector.find((s) => roll < s.upTo) ?? game.selector[game.selector.length - 1];
  if (!chosen) throw new Error('the outcome space enumerates nothing at all');

  const win = Math.round(chosen.outcome.multiplierX * game.totalBet);
  const { drawn, picked, matched, hands } = presentDraw(game.spec.draw, chosen.outcome.id, rng);

  const step: DrawRevealStep = {
    kind: 'draw-reveal',
    index: 0,
    drawn,
    picked,
    matched,
    outcomeId: chosen.outcome.id,
    win,
    ...(hands ? { hands } : {}),
  };

  return {
    contractVersion: ROUND_SCENARIO_CONTRACT_VERSION,
    gameType: 'draw-game',
    gameId: game.spec.id,
    roundId: options.roundId,
    provenance: options.provenance,
    steps: [step],
    totals: { bet: game.totalBet, win },
  };
}

/**
 * Builds a draw that displays the chosen outcome and nothing else.
 *
 * For keno that means: choose which numbers are held, choose exactly the
 * required number of them to come up, and fill the rest of the draw from the
 * numbers nobody holds. A player counting the balls must reach the same hit
 * count the round was paid for — a draw that shows six matches and pays five is
 * the one thing this game must never do, and it is the reason the filler draws
 * from the complement rather than from the whole population.
 */
function presentDraw(
  draw: Draw,
  outcomeId: string,
  rng: Rng,
): { drawn: string[]; picked: string[]; matched: string[]; hands?: DealtHand[] } {
  switch (draw.kind) {
    case 'keno': {
      const hits = Number(outcomeId.slice('hit-'.length));
      const numbers = Array.from({ length: draw.population }, (_, i) => String(i + 1));
      shuffle(numbers, rng);

      const picked = numbers.slice(0, draw.picks);
      const unpicked = numbers.slice(draw.picks);

      const pickedShuffled = [...picked];
      shuffle(pickedShuffled, rng);
      const matched = pickedShuffled.slice(0, hits);

      const filler = [...unpicked];
      shuffle(filler, rng);
      const drawn = [...matched, ...filler.slice(0, draw.draws - hits)];
      shuffle(drawn, rng);

      return {
        drawn,
        picked,
        // Reported in reveal order so a renderer highlighting as balls land
        // does not have to re-derive the intersection itself.
        matched: drawn.filter((n) => matched.includes(n)),
      };
    }
    case 'roulette': {
      const won = outcomeId.endsWith('-win');
      const betId = outcomeId.slice(0, outcomeId.lastIndexOf('-'));
      const bet = draw.bets.find((b) => b.id === betId);
      if (!bet) throw new Error(`outcome "${outcomeId}" names no declared bet`);

      // The pocket is chosen *within* the half the outcome already fixed: one
      // of the covered pockets on a win, one of the rest on a loss. Rolling the
      // wheel freely and hoping it agreed with the outcome would be a second
      // source of truth for the same fact.
      //
      // The covered set is the bet's own, in ascending pocket order. It used to
      // be "shuffle the wheel, take the first `covers`", which gives the same
      // certified return and a board on which a bet labelled Column covered a
      // different scattered dozen every spin.
      const owned = [...new Set(bet.pockets)].sort((a, b) => a - b);
      const covered = owned.map(String);
      const coveredSet = new Set(covered);
      const uncovered = Array.from({ length: draw.pockets }, (_, i) => String(i)).filter(
        (p) => !coveredSet.has(p),
      );
      const landed = won
        ? covered[rng.nextBelow(covered.length)]
        : uncovered[rng.nextBelow(uncovered.length)];
      if (landed === undefined) throw new Error(`bet "${bet.id}" covers no pocket to land on`);

      return {
        drawn: [landed],
        picked: covered,
        matched: won ? [landed] : [],
      };
    }
    case 'dice':
      return {
        drawn: uniformComposition(
          draw.count,
          draw.sides,
          Number(outcomeId.slice('sum-'.length)),
          rng,
        ),
        picked: [],
        matched: [],
      };
    case 'bingo': {
      const numbers = Array.from({ length: draw.population }, (_, i) => String(i + 1));
      shuffle(numbers, rng);
      const card = numbers.slice(0, draw.cardSize);
      const offCard = numbers.slice(draw.cardSize);

      const covered = sampleCoveredCells(draw, outcomeId, rng);
      const calledFromCard = [...covered].map((cell) => card[cell] ?? '');

      // The rest of the calls come from anywhere the outcome does not constrain
      // — off the card, or on it but outside every pattern. Both are equally
      // free, so they are pooled and shuffled together rather than favouring
      // one, which would show a player a board whose *shape* leaked the outcome.
      const patternCells = new Set(draw.patterns.flatMap((p) => p.cells));
      const freeCardNumbers = card.filter(
        (_, cell) => !patternCells.has(cell) && !covered.has(cell),
      );
      const uncoveredPatternNumbers = card.filter(
        (_, cell) => patternCells.has(cell) && !covered.has(cell),
      );
      void uncoveredPatternNumbers; // deliberately never called: they must stay uncovered

      const pool = [...offCard, ...freeCardNumbers];
      shuffle(pool, rng);

      const drawn = [...calledFromCard, ...pool.slice(0, draw.calls - calledFromCard.length)];
      shuffle(drawn, rng);

      const held = new Set(card);
      return { drawn, picked: card, matched: drawn.filter((n) => held.has(n)) };
    }
    case 'baccarat': {
      const suffix = outcomeId.slice(outcomeId.lastIndexOf('-') + 1);
      const betId = outcomeId.slice(0, outcomeId.lastIndexOf('-'));
      const bet = draw.bets.find((b) => b.id === betId);
      if (!bet) throw new Error(`outcome "${outcomeId}" names no declared bet`);

      const wanted: BaccaratResult =
        suffix === 'push'
          ? 'tie'
          : suffix === 'win'
            ? bet.backs
            : bet.backs === 'tie'
              ? // A losing tie bet is any non-tie hand; which side won is free,
                // so it is left to the deal rather than forced.
                'banker'
              : bet.backs === 'banker'
                ? 'player'
                : 'banker';

      // Rejection sampling, and here it is the right tool rather than a
      // shortcut. Bingo needed a dynamic program because its rare pattern is
      // one draw in millions; baccarat's *rarest* result is a tie at one in
      // ten and a half, so a handful of deals finds any of them. The bound
      // below is a guard against a pathological shoe, not an expected path.
      for (let attempt = 0; attempt < 500; attempt++) {
        const deal = dealBaccarat(draw.decks, rng);
        const isLosingTieBet = bet.backs === 'tie' && suffix === 'lose';
        const matches = isLosingTieBet ? deal.result !== 'tie' : deal.result === wanted;
        if (!matches) continue;
        return {
          drawn: deal.cards.map(String),
          picked: [bet.id],
          matched: [deal.result],
          hands: [
            { label: 'Player', cards: deal.player.map(String), total: deal.playerTotal },
            { label: 'Banker', cards: deal.banker.map(String), total: deal.bankerTotal },
          ],
        };
      }
      throw new Error(`could not deal a "${wanted}" hand for outcome "${outcomeId}" in 500 tries`);
    }
    case 'wheel':
      return { drawn: [outcomeId], picked: [], matched: [] };
    default:
      return assertNever(draw);
  }
}

/**
 * Deals one hand forward from a fresh shoe, under the punto banco rules.
 *
 * The third-card rule is imported from `baccarat.ts` rather than repeated, so
 * the deal and the enumeration cannot disagree about it. A second copy would
 * have needed a test to guard it; no copy needs none.
 */
function dealBaccarat(
  decks: number,
  rng: Rng,
): {
  cards: number[];
  player: number[];
  banker: number[];
  playerTotal: number;
  bankerTotal: number;
  result: BaccaratResult;
} {
  const shoe: number[] = [];
  for (let value = 0; value < 10; value++) {
    const copies = value === 0 ? 16 * decks : 4 * decks;
    for (let i = 0; i < copies; i++) shoe.push(value);
  }

  // Only the first six cards can matter, so only those are drawn — a full
  // shuffle of 416 cards per hand would be the same distribution at ten times
  // the cost.
  const drawn: number[] = [];
  const used = new Set<number>();
  const next = (): number => {
    for (;;) {
      const at = rng.nextBelow(shoe.length);
      if (used.has(at)) continue;
      used.add(at);
      const value = shoe[at] ?? 0;
      drawn.push(value);
      return value;
    }
  };

  const p1 = next();
  const b1 = next();
  const p2 = next();
  const b2 = next();

  // Kept alongside `drawn` rather than reconstructed from it: deal order is
  // P B P B, but the fifth card belongs to whichever hand the rules told to
  // draw, and that is knowable here and only guessable later.
  const player = [p1, p2];
  const banker = [b1, b2];

  let playerTotal = (p1 + p2) % 10;
  let bankerTotal = (b1 + b2) % 10;

  if (playerTotal < 8 && bankerTotal < 8) {
    let playerThird = -1;
    if (playerTotal <= 5) {
      playerThird = next();
      player.push(playerThird);
      playerTotal = (playerTotal + playerThird) % 10;
    }
    if (bankerDraws(bankerTotal, playerThird)) {
      const bankerThird = next();
      banker.push(bankerThird);
      bankerTotal = (bankerTotal + bankerThird) % 10;
    }
  }

  const result: BaccaratResult =
    playerTotal > bankerTotal ? 'player' : bankerTotal > playerTotal ? 'banker' : 'tie';
  return { cards: drawn, player, banker, playerTotal, bankerTotal, result };
}

/**
 * Which pattern cells the calls covered, sampled uniformly among the sets that
 * produce `outcomeId` and no better pattern.
 *
 * Rejection sampling is not an option: the outcome has *already been chosen*, so
 * this is sampling conditioned on it, and a rare pattern is rare precisely
 * because almost no draw completes it. A dynamic program over
 * `cell × surviving-patterns × cells-covered` gives every valid set its correct
 * weight in bounded time.
 *
 * The state is "which patterns have had none of their cells excluded so far".
 * That is decidable incrementally — a pattern leaves the set the moment one of
 * its cells is skipped and never returns — and at the end the surviving set is
 * exactly the set of completed patterns. Each terminal state is weighted by
 * `C(population − |U|, calls − covered)`: the ways to spend the remaining calls
 * on cells the outcome does not constrain.
 */
function sampleCoveredCells(
  draw: Extract<Draw, { kind: 'bingo' }>,
  outcomeId: string,
  rng: Rng,
): Set<number> {
  const { cells, membership, ways } = coverageTable(draw, outcomeId);
  const u = cells.length;

  const chosen = new Set<number>();
  let surviving = (1 << draw.patterns.length) - 1;
  let covered = 0;
  for (let i = 0; i < u; i++) {
    const include = covered + 1 <= u ? (ways[i + 1]![surviving]![covered + 1] ?? 0n) : 0n;
    const skip = ways[i + 1]![surviving & ~(membership[i] ?? 0)]![covered] ?? 0n;
    const total = include + skip;
    if (total === 0n) break;

    if (randomBelow(rng, total) < include) {
      chosen.add(cells[i] ?? 0);
      covered++;
    } else {
      surviving &= ~(membership[i] ?? 0);
    }
  }

  return chosen;
}

interface CoverageTable {
  readonly cells: readonly number[];
  readonly membership: readonly number[];
  readonly ways: bigint[][][];
}

/**
 * The dynamic program behind `sampleCoveredCells`, memoised.
 *
 * It depends only on the draw and the outcome — never on the seed — so building
 * it per round was pure waste, and expensive waste: a two-million-round
 * cross-check took 142 seconds before this cache and a few seconds after. The
 * table is a few thousand `bigint`s per outcome and there are at most nine
 * outcomes, so holding all of them costs nothing worth measuring.
 */
const coverageCache = new WeakMap<object, Map<string, CoverageTable>>();

function coverageTable(draw: Extract<Draw, { kind: 'bingo' }>, outcomeId: string): CoverageTable {
  let byOutcome = coverageCache.get(draw);
  if (!byOutcome) {
    byOutcome = new Map();
    coverageCache.set(draw, byOutcome);
  }
  const cached = byOutcome.get(outcomeId);
  if (cached) return cached;

  const built = buildCoverageTable(draw, outcomeId);
  byOutcome.set(outcomeId, built);
  return built;
}

function buildCoverageTable(
  draw: Extract<Draw, { kind: 'bingo' }>,
  outcomeId: string,
): CoverageTable {
  const cells = [...new Set(draw.patterns.flatMap((p) => p.cells))].sort((a, b) => a - b);
  const u = cells.length;
  const k = draw.patterns.length;
  const full = (1 << k) - 1;

  // membership[i] = bitmask of patterns that use cells[i].
  const membership = cells.map((cell) =>
    draw.patterns.reduce((mask, p, i) => (p.cells.includes(cell) ? mask | (1 << i) : mask), 0),
  );

  const winner = draw.patterns.findIndex((p) => p.id === outcomeId);
  const accepts = (surviving: number): boolean =>
    winner < 0
      ? surviving === 0
      : // the winner completed, and nothing ahead of it in precedence did
        (surviving & (1 << winner)) !== 0 && (surviving & ((1 << winner) - 1)) === 0;

  // ways[i][surviving][covered] — completions of cells i..u-1 from this state.
  const ways: bigint[][][] = Array.from({ length: u + 1 }, () =>
    Array.from({ length: full + 1 }, () => new Array<bigint>(u + 1).fill(0n)),
  );
  for (let surviving = 0; surviving <= full; surviving++) {
    for (let covered = 0; covered <= u; covered++) {
      if (!accepts(surviving)) continue;
      const remaining = draw.calls - covered;
      ways[u]![surviving]![covered] = remaining < 0 ? 0n : binomial(draw.population - u, remaining);
    }
  }
  for (let i = u - 1; i >= 0; i--) {
    for (let surviving = 0; surviving <= full; surviving++) {
      for (let covered = 0; covered + (u - i) <= u + 1 && covered <= u; covered++) {
        const include = covered + 1 <= u ? (ways[i + 1]![surviving]![covered + 1] ?? 0n) : 0n;
        const skip = ways[i + 1]![surviving & ~(membership[i] ?? 0)]![covered] ?? 0n;
        ways[i]![surviving]![covered] = include + skip;
      }
    }
  }

  return { cells, membership, ways };
}

/**
 * A uniformly-chosen set of dice faces summing to `target`.
 *
 * Rolling dice until they happen to sum to the target would be the obvious
 * implementation and is unusable: the outcome has *already been selected*, so
 * this is sampling conditioned on it, and six twenty-sided dice summing to six
 * is one draw in 64 million. The loop would be correct and effectively
 * non-terminating — the worst combination.
 *
 * Instead each die is chosen against the exact number of ways the remaining
 * dice can finish the sum, which makes every composition equally likely in a
 * bounded `count · sides` steps. The table is the same convolution the outcome
 * space is built from, recomputed here rather than threaded through, because it
 * is a few dozen additions.
 */
function uniformComposition(count: number, sides: number, target: number, rng: Rng): string[] {
  // ways[d][s] = compositions of s from d dice, indexed from s = 0.
  const ways: bigint[][] = [[1n]];
  for (let d = 1; d <= count; d++) {
    const previous = ways[d - 1] ?? [];
    const next = new Array<bigint>(previous.length + sides).fill(0n);
    for (let s = 0; s < previous.length; s++) {
      for (let face = 1; face <= sides; face++) {
        next[s + face] = (next[s + face] ?? 0n) + (previous[s] ?? 0n);
      }
    }
    ways.push(next);
  }

  const faces: string[] = [];
  let remaining = target;
  for (let d = count; d >= 1; d--) {
    const table = ways[d - 1] ?? [];
    let total = 0n;
    for (let face = 1; face <= sides; face++) total += table[remaining - face] ?? 0n;
    if (total === 0n)
      throw new Error(`no way for ${String(d)} dice to sum to ${String(remaining)}`);

    let roll = randomBelow(rng, total);
    let chosen = sides;
    for (let face = 1; face <= sides; face++) {
      const weight = table[remaining - face] ?? 0n;
      if (roll < weight) {
        chosen = face;
        break;
      }
      roll -= weight;
    }
    faces.push(String(chosen));
    remaining -= chosen;
  }
  return faces;
}

/**
 * A uniform `bigint` below `bound`, from a stream that yields 32 bits at a time.
 *
 * Rejection sampling rather than modulo: the space can be 3.5e18 wide, far past
 * what one `nextBelow` can address without bias. Drawing whole 32-bit words and
 * rejecting out-of-range candidates keeps the distribution exactly uniform, and
 * keeps the draw a pure function of the seed.
 */
function randomBelow(rng: Rng, bound: bigint): bigint {
  if (bound <= 0n) throw new Error('bound must be positive');
  if (bound <= 0xffffffffn) return BigInt(rng.nextBelow(Number(bound)));

  let words = 0;
  for (let limit = bound - 1n; limit > 0n; limit >>= 32n) words++;

  // The smallest multiple of `bound` that fits the drawn width; candidates at
  // or above it are the ones that would skew the low outcomes if kept.
  const width = 1n << BigInt(words * 32);
  const limit = width - (width % bound);

  for (;;) {
    let value = 0n;
    for (let i = 0; i < words; i++) value = (value << 32n) | BigInt(rng.nextUint32());
    if (value < limit) return value % bound;
  }
}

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

/** The enumerated outcome ids, for the parity test against `drawOutcomeIds`. */
export function enumeratedIds(draw: Draw): readonly string[] {
  return enumerateDraw(draw, new Map()).outcomes.map((o) => o.id);
}

export { drawOutcomeIds };

function assertNever(value: never): never {
  throw new Error(`unhandled draw kind: ${JSON.stringify(value)}`);
}
