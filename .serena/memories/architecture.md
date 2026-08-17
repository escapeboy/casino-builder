# SlotForge — where things branch

17 ADRs, 11 stage reports. This is only what a file listing does **not** tell
you: where a new game type or mechanic attaches, and which seams are
load-bearing.

## Certification basis, not game type, is the real split

`GameSpec` is a discriminated union on `gameType` (ADR-0012), but what decides
how a game is _certified_ is whether its round factorises into independent reel
columns.

| shape                                                          | certified how                        | `basis`    |
| -------------------------------------------------------------- | ------------------------------------ | ---------- |
| `reel-slot` — lines · ways · **megaways**                      | exact decomposition                  | `exact`    |
| `instant-win`                                                  | exact — prize weights summed         | `exact`    |
| `draw-game` — keno · wheel · roulette · dice · bingo · baccarat | exact — sum over an enumerated space | `exact`    |
| `reel-slot` + `cascade` / `holdAndSpin` / **cluster**          | **measured**, with a stated interval | `measured` |

The criterion is **not** "does the round have state" — megaways and cascades
both do. It is whether columns stay independent:

- **Megaways survives.** The ways identity needs `E[h_r]` and `P(h_r = 0)` per
  reel; a drawn height is one more thing to average over _within_ a reel.
- **Cascades and hold-and-spin do not.** The next board depends on the previous.
- **Cluster pays does not.** A cluster is a region of the whole grid.

`analyticRtp` refuses all three by name rather than returning a wrong number.

## Branch map by layer

| layer        | file                                                                   | branches on                                                                  |
| ------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| spec         | `spec/src/schema.ts`                                                   | `gameType`, then `draw.kind` / `payMode.kind`                                |
| rules        | `spec/src/semantic.ts`                                                 | `SEMANTIC_RULES` (+`MEGAWAYS_RULE`) / `INSTANT_WIN_RULES` / `DRAW_GAME_RULES` |
| engine       | `engine-core/src/engine.ts`                                            | `ENGINES` map → `compileRound`                                               |
| evaluate     | `engine-core/src/evaluate.ts`                                          | lines / cluster / ways                                                       |
| enumerate    | `engine-core/src/draw.ts` (+`baccarat.ts`)                             | `draw.kind`                                                                  |
| contract     | `engine-core/src/scenario.ts`                                          | step kinds; `isAwardingStep`                                                 |
| maths        | `math/src/{report,instant-win-report,draw-game-rtp,measured-report}.ts` | one builder each                                                             |
| orchestrator | `build.ts` — `needsMeasuring`                                          | cascade ∥ holdAndSpin ∥ cluster                                              |
| presentation | `player`/`card-player`/`draw-player`; `stage`/`card-stage`/`draw-stage` | game type — **and `draw-stage` branches again on `draw.kind`**               |

**Not branched, on purpose:** pools, compliance, provenance, markets,
determinism, the gate protocol, the asset pipeline.

`draw-stage.ts` is the second-level branch and the one that was wrong for a
year: `makeBoard(draw.kind)` returns `NumberBoard` (keno) · `RouletteTable` ·
`DiceBoard` · `BingoCard` · `BaccaratBoard` · `WheelBoard`. Sharing a board
across kinds is only safe where the kinds share a *geometry*, not merely a step:
keno and bingo both produce `draw-reveal`, and bingo's payout is a shape on a
card while keno has no card at all.

## Properties that are not obvious from the code

1. **Outcome-first is the shared inversion.** Scratch card, draw game and (per
   ADR-0015) any pool-market interactive game draw the outcome _first_. Only the
   reel slot goes the other way. The presentation is the only place a lie is
   possible.

2. **A ragged grid needed no evaluator changes.** Cells past a reel's height are
   `-1`; `evaluateWays` already guarded `cell >= 0`. Leaving the tail _stale_
   would have paid on the previous spin's symbols. The **stage** did need
   changes: a megaways board is a fixed *window* each reel fills, not a grid of
   equal cells, and `#cellRect(col,row)` is the single place that geometry
   lives — the win highlight reads it too, or it would ring an empty patch.

3. **`payoutStride` is compiled, not `cols + 1`.** Cluster pays counts cells and
   a cluster can exceed the grid's width.

4. **A cell joins one cluster _per symbol_.** A wild substitutes for several, so
   the `seen` mask resets per target. A cluster of pure wilds pays nothing.

5. **A cascade consumes no randomness; hold-and-spin and megaways heights do.**
   All stay functions of their seed.

6. **Round states mean what they say.** `cascading` = refills, draws nothing.
   `spinning` = drew from the RNG. `feature → feature` exists so a round can
   carry two features.

7. **Hold-and-spin pays once**, through `hold-award`, and pays the **sum of the
   rounded per-cell prizes** — not the rounded sum. The board shows four
   amounts and a player adds them up; rounding once at the end left the paid
   figure a minor unit away from what is on screen.

8. **A tie in baccarat _pushes_.** Three outcomes per bet, not two — folding the
   push into the loss costs nearly a whole percentage point and still looks
   plausible.

9. **`ways: bigint` throughout the outcome space**, and `makeOutcomeSpace`
   verifies the stated denominator against the sum.

10. **Three spec fields exist only for the picture** (ADR-0013 addendum 4):
    `roulette.bets[].pockets` (which pockets, not how many),
    `bingo.cardCols` (the card's width — `cardSize: 25` does not say 5×5), and
    `DrawRevealStep.hands` (whose card is whose; the fifth card belongs to
    whichever hand the *rules* told to draw). None moves a certified figure.
    All three were missing because nothing numeric needed them.

## Two conditional samplers, two different right answers

Both bingo and baccarat draw the outcome first and must then construct a board
showing it. They use opposite techniques, and the reason is the outcome's
rarity:

- **Bingo: a dynamic program.** Its rare pattern is one draw in millions, so
  rejection sampling would never terminate. The DP walks the pattern cells
  carrying "which patterns have had no cell excluded", `2^k` states, and is
  **memoised** — it depends only on the draw and the outcome, and rebuilding it
  per round cost 142s on a 2M-round cross-check against 60s cached.
- **Baccarat: rejection.** Its rarest result is a tie at one in ten and a half,
  so a handful of deals finds any of the three. The bound in the code is a
  guard, not an expected path.

Neither is house style. Pick by how rare the conditioned event is.

## Three resolution floors, same shape

- **Draw paytable:** one step on the rarest paying outcome (`resolutionBps`).
- **Measured slot:** one integer coin on the _scaled_ paytable — declaring
  bigger payouts does not help, the solved scale shrinks to match.
- **Exact slot:** one strip cell. On a megaways board that cell moves the whole
  ways product for its reel, which is why `kilnwright` targets 96.10%.

## Where the compiler works — and where it does not

Adding a step kind fails to _compile_ without a sample in `scenario.test.ts`'s
parity table; adding a semantic rule fails a test without a negative case.
**A chain of ternaries is where the compiler stops helping** — a fourth pay mode
fell silently through to `ways` there. Switches with `assertNever` instead.

**What the compiler cannot see, and s09 must therefore demand:** that a brief
exercises each path. s09 requires all four pay modes, all three game types, all
six draw kinds, and both measured mechanics.

**What no gate could see until s06 grew one:** whether any of it renders.
Every game type shipped certified and unlooked-at, and six of them were broken.
`e2e/game-type-visual.spec.ts` now photographs one per kind from real factory
output, and its parity test reads the kinds **off the Zod schema** so a seventh
fails the gate the moment it is declared (ADR-0016).

**And what no test can see:** an exact figure that is exactly wrong. Baccarat is
the case where that was a real risk, and the answer was an _external_ check —
the published eight-deck figures — written before anything else.

## Pointers

ADR-0012 → 0013 → 0014 → 0015, in order. 0013 carries **four** addenda (roulette
and dice; bingo; baccarat; the three fields the picture needed), 0014 four. 0015
is **proposed only**. 0016 (a game type is not covered until a gate has looked
at it) and 0017 (a cap is not a prize) both came from opening the game rather
than reading the report.
