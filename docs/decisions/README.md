# Architecture decision records

One file per contested decision: the context, what was chosen, what was
rejected and why, and what it costs.

| # | decision | stage |
|---|---|---|
| [0001](ADR-0001-internal-packages-resolve-to-source.md) | Workspace packages resolve to TypeScript source, not `dist` | S0 |
| [0002](ADR-0002-gate-protocol.md) | Gate protocol, and where structured failure data lives | S0 |
| [0003](ADR-0003-integer-money-and-rtp-basis-points.md) | Minor units for money, basis points for RTP, coin multipliers for paytables | S1 |
| [0004](ADR-0004-semantic-rules-as-a-parity-enforced-registry.md) | Semantic rules are a registry, and rule/test parity is itself a test | S1 |
| [0005](ADR-0005-round-scenario-contract.md) | `RoundScenario`: cap-as-a-step, in-band step indices, seed-per-round | S2 |
| [0006](ADR-0006-rtp-verification-must-be-sized-to-the-tolerance.md) | RTP verification is sized from the tolerance, not fixed at 10⁸ spins | S3 |
| [0007](ADR-0007-pools-store-seeds-and-are-constructed.md) | Pool tickets store seeds, and pools are constructed rather than sampled | S4 |
| [0008](ADR-0008-strip-order-is-part-of-the-math.md) | Strip order is part of the maths, not a cosmetic detail | S3 |
| [0009](ADR-0009-rtp-is-computed-not-sampled.md) | RTP is computed, not sampled (supersedes 0006's remedy) | S6.5 |
| [0010](ADR-0010-asset-scoring-is-honestly-stubbed.md) | Rasteriser choice; asset scoring stubbed and labelled as such | S7 |

## The three that came from being wrong

**0006** changes a gate. Constitution #3 forbids weakening a gate to make it
pass and requires an ADR *before* changing one that is genuinely wrong — this
was written first, with the arithmetic showing that ±0.05% at 10⁸ spins is a
0.98σ claim for a volatility-index-10 game. It also records the alternatives
that were rejected, including the tempting one (reuse the tuning seed for
verification), and the analytic-RTP approach that would remove the problem
entirely.

**0007** exists because "aggregate RTP within tolerance" is unsatisfiable for a
*sampled* pool — 10⁶ tickets carry ~51 bps of spread against a ±5 bps
tolerance. The resolution was not to widen the gate but to notice that a pool is
not a sample.

**0008** exists because a 16.6 bps change in the game was reported as
`(no change)`. Two strips with the same symbol counts are different games, and
both the tuner and its diff output were treating them as identical.
