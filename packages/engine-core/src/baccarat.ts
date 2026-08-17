/**
 * Punto banco, enumerated exactly over a finite shoe.
 *
 * Only a card's *value* matters — ten, jack, queen and king all count zero — so
 * the shoe is thirteen ranks collapsed into ten values, with sixteen zeros and
 * four of each other value per deck. That collapse is what makes an exact
 * enumeration tractable: four initial cards over ten values is ten thousand
 * combinations, and the third cards add at most a hundred more.
 *
 * Everything is counted **without replacement and in exact integers**. An
 * infinite-deck approximation would have been far simpler and is a different
 * game: the published house edges are eight-deck figures, and a certified return
 * that quietly modelled an infinite shoe would be wrong in the fourth decimal
 * while looking authoritative — which is the specific failure this repo names
 * about exact methods.
 *
 * The whole thing is checkable from outside, and that is the reason it is safe
 * to write at all: an eight-deck shoe must come out at banker 45.86%, player
 * 44.62%, tie 9.52%. A test asserts exactly that, so a slip in the third-card
 * table is loud rather than quiet.
 */

export type BaccaratResult = 'banker' | 'player' | 'tie';

export interface BaccaratCounts {
  readonly banker: bigint;
  readonly player: bigint;
  readonly tie: bigint;
  /** `P(52d, 6)` — every ordered six-card draw, the common denominator. */
  readonly total: bigint;
}

/** Falling factorial `n · (n−1) · … · (n−m+1)`, exact. */
function falling(n: number, m: number): bigint {
  let out = 1n;
  for (let i = 0; i < m; i++) out *= BigInt(n - i);
  return out;
}

/**
 * Whether the banker draws, given its total and the player's third card.
 *
 * `playerThird < 0` means the player stood. The standard punto banco table,
 * and **exported** so the enumeration and the deal read the same one: a second
 * copy would be invisible when it drifted, because every branch produces a
 * legal-looking game and only the aggregate figures move.
 */
export function bankerDraws(bankerTotal: number, playerThird: number): boolean {
  if (playerThird < 0) return bankerTotal <= 5;
  switch (bankerTotal) {
    case 0:
    case 1:
    case 2:
      return true;
    case 3:
      return playerThird !== 8;
    case 4:
      return playerThird >= 2 && playerThird <= 7;
    case 5:
      return playerThird >= 4 && playerThird <= 7;
    case 6:
      return playerThird === 6 || playerThird === 7;
    default:
      return false; // 7 stands; 8 and 9 are naturals and never reach here
  }
}

/**
 * Exact counts of banker, player and tie results over a `decks`-deck shoe.
 *
 * Enumerated over the *first four cards in deal order* — player, banker,
 * player, banker — then the third cards where the rules call for them. Hands
 * that use fewer than six cards are scaled by the ordered ways to draw the
 * cards they never used, so every branch lands on the same denominator and the
 * three counts sum to it exactly.
 */
export function baccaratCounts(decks: number): BaccaratCounts {
  const shoe = new Array<number>(10).fill(4 * decks);
  shoe[0] = 16 * decks; // ten, jack, queen, king
  const cards = 52 * decks;

  let banker = 0n;
  let player = 0n;
  let tie = 0n;

  const taken = new Array<number>(10).fill(0);
  const available = (value: number): number => (shoe[value] ?? 0) - (taken[value] ?? 0);

  const settle = (playerTotal: number, bankerTotal: number, ways: bigint): void => {
    if (playerTotal > bankerTotal) player += ways;
    else if (bankerTotal > playerTotal) banker += ways;
    else tie += ways;
  };

  for (let p1 = 0; p1 < 10; p1++) {
    if (available(p1) === 0) continue;
    const w1 = BigInt(available(p1));
    taken[p1] = (taken[p1] ?? 0) + 1;

    for (let b1 = 0; b1 < 10; b1++) {
      if (available(b1) === 0) continue;
      const w2 = w1 * BigInt(available(b1));
      taken[b1] = (taken[b1] ?? 0) + 1;

      for (let p2 = 0; p2 < 10; p2++) {
        if (available(p2) === 0) continue;
        const w3 = w2 * BigInt(available(p2));
        taken[p2] = (taken[p2] ?? 0) + 1;

        for (let b2 = 0; b2 < 10; b2++) {
          if (available(b2) === 0) continue;
          const w4 = w3 * BigInt(available(b2));
          taken[b2] = (taken[b2] ?? 0) + 1;

          const playerTotal = (p1 + p2) % 10;
          const bankerTotal = (b1 + b2) % 10;

          if (playerTotal >= 8 || bankerTotal >= 8) {
            // A natural ends the hand at once; the two unused cards can be
            // anything, which is what `falling` accounts for.
            settle(playerTotal, bankerTotal, w4 * falling(cards - 4, 2));
          } else if (playerTotal <= 5) {
            for (let p3 = 0; p3 < 10; p3++) {
              if (available(p3) === 0) continue;
              const w5 = w4 * BigInt(available(p3));
              taken[p3] = (taken[p3] ?? 0) + 1;
              const newPlayer = (playerTotal + p3) % 10;

              if (bankerDraws(bankerTotal, p3)) {
                for (let b3 = 0; b3 < 10; b3++) {
                  if (available(b3) === 0) continue;
                  settle(newPlayer, (bankerTotal + b3) % 10, w5 * BigInt(available(b3)));
                }
              } else {
                settle(newPlayer, bankerTotal, w5 * falling(cards - 5, 1));
              }

              taken[p3] = (taken[p3] ?? 0) - 1;
            }
          } else if (bankerDraws(bankerTotal, -1)) {
            for (let b3 = 0; b3 < 10; b3++) {
              if (available(b3) === 0) continue;
              settle(
                playerTotal,
                (bankerTotal + b3) % 10,
                w4 * BigInt(available(b3)) * falling(cards - 5, 1),
              );
            }
          } else {
            settle(playerTotal, bankerTotal, w4 * falling(cards - 4, 2));
          }

          taken[b2] = (taken[b2] ?? 0) - 1;
        }
        taken[p2] = (taken[p2] ?? 0) - 1;
      }
      taken[b1] = (taken[b1] ?? 0) - 1;
    }
    taken[p1] = (taken[p1] ?? 0) - 1;
  }

  return { banker, player, tie, total: falling(cards, 6) };
}
