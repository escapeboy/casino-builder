# Architecture decision records

One file per contested decision: the context, what was chosen, what was
rejected and why, and what it costs.

| #                                                                       | decision                                                                    | stage |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----- |
| [0001](ADR-0001-internal-packages-resolve-to-source.md)                 | Workspace packages resolve to TypeScript source, not `dist`                 | S0    |
| [0002](ADR-0002-gate-protocol.md)                                       | Gate protocol, and where structured failure data lives                      | S0    |
| [0003](ADR-0003-integer-money-and-rtp-basis-points.md)                  | Minor units for money, basis points for RTP, coin multipliers for paytables | S1    |
| [0004](ADR-0004-semantic-rules-as-a-parity-enforced-registry.md)        | Semantic rules are a registry, and rule/test parity is itself a test        | S1    |
| [0005](ADR-0005-round-scenario-contract.md)                             | `RoundScenario`: cap-as-a-step, in-band step indices, seed-per-round        | S2    |
| [0006](ADR-0006-rtp-verification-must-be-sized-to-the-tolerance.md)     | RTP verification is sized from the tolerance, not fixed at 10⁸ spins        | S3    |
| [0007](ADR-0007-pools-store-seeds-and-are-constructed.md)               | Pool tickets store seeds, and pools are constructed rather than sampled     | S4    |
| [0008](ADR-0008-strip-order-is-part-of-the-math.md)                     | Strip order is part of the maths, not a cosmetic detail                     | S3    |
| [0009](ADR-0009-rtp-is-computed-not-sampled.md)                         | RTP is computed, not sampled (supersedes 0006's remedy)                     | S6.5  |
| [0010](ADR-0010-asset-scoring-is-honestly-stubbed.md)                   | Rasteriser choice; asset scoring stubbed and labelled as such               | S7    |
| [0011](ADR-0011-generated-art-is-cached-not-called.md)                  | Generated art is cached and committed, not called per build                 | S7    |
| [0012](ADR-0012-game-type-is-a-discriminator.md)                        | `gameType` discriminates the spec, the contract and the report              | S9+   |
| [0013](ADR-0013-draw-games-nest-their-enumerator.md)                    | A draw game nests its enumerator instead of becoming six game types         | S9+   |
| [0014](ADR-0014-sampled-rtp.md)                                         | A measured RTP is a different claim, and the report has to say so           | S9+   |
| [0015](ADR-0015-interactive-rounds.md)                                  | Rounds that contain a player decision (**proposed — design only**)          | —     |
| [0016](ADR-0016-a-game-type-is-not-covered-until-a-gate-has-seen-it.md) | A game type is not covered until a gate has looked at it                    | S9+   |
| [0017](ADR-0017-a-cap-is-not-a-prize.md)                                | A cap is not a prize: the advertised top win must be reachable              | S9+   |

## The two that came from opening the game

**0016** and **0017** are what happened when someone stopped reading the reports
and looked at the screen. Ten gates were green and 386 tests passed while six
game types rendered wrong and ten market builds advertised a prize that could
not be won. Neither class is a number, and every gate in this repo up to that
point was pointed at numbers.

They are worth reading as a pair with 0006 and 0007 below: the same failure —
a check that reads like a guarantee and is not — found four more times.

## The three that came from being wrong

**0006** changes a gate. Constitution #3 forbids weakening a gate to make it
pass and requires an ADR _before_ changing one that is genuinely wrong — this
was written first, with the arithmetic showing that ±0.05% at 10⁸ spins is a
0.98σ claim for a volatility-index-10 game. It also records the alternatives
that were rejected, including the tempting one (reuse the tuning seed for
verification), and the analytic-RTP approach that would remove the problem
entirely.

**0007** exists because "aggregate RTP within tolerance" is unsatisfiable for a
_sampled_ pool — 10⁶ tickets carry ~51 bps of spread against a ±5 bps
tolerance. The resolution was not to widen the gate but to notice that a pool is
not a sample.

**0008** exists because a 16.6 bps change in the game was reported as
`(no change)`. Two strips with the same symbol counts are different games, and
both the tuner and its diff output were treating them as identical.

## Reading order for the game-type series

**0012 → 0013 → 0014 → 0015** are one argument in four parts, and they are
worth reading in order.

0012 makes `gameType` the seam and pays the cost of the _second_ game type —
about forty compiler errors, every one of them a place that had quietly meant
"reel slot". 0013 collects the return on that: the third type cost **two**. 0014
is where the series stops being free, because the mechanics after it cannot be
computed exactly and a measured figure is a different kind of claim. 0015 is
the one that touches the constitution, and it is proposed rather than accepted
for that reason.

The three that shipped code close with addenda written _afterwards_, recording
what the design did not anticipate — 0012 has three, 0013 four, 0014 four.
(0015 has none, and should not: nothing has been built.)

0013's fourth was written last, after the first gate ever rendered a draw game,
and it is the one that connects this series to 0016: three fields the certified
return never needed and the picture always did.

The most useful is 0014's first: a `deltaBps: 0` that looked like a broken
cross-check and turned out to be a rounding grain, and a mutation-order bug that
would have made the free-spins feature trigger on the wrong grid without any
test noticing.
