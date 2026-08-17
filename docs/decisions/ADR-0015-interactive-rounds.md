# ADR-0015 — Rounds that contain a player decision

- **Status:** Proposed. **Design and plan only — nothing here is implemented.**
- **Extends:** [ADR-0005](ADR-0005-round-scenario-contract.md),
  [ADR-0007](ADR-0007-pools-store-seeds-and-are-constructed.md),
  [ADR-0012](ADR-0012-game-type-is-a-discriminator.md).
- **Touches the constitution.** Point #1 as written does not survive this
  unchanged. That is why it is proposed rather than accepted, and why it should
  not be built until the restatement below is agreed.

## Context

ADR-0012 drew the line that has governed every game type since:

> Games whose rounds are fully determined by a seed — slots, cascades, instant
> win, keno, bingo, crash — fit that model. Games with a player decision
> _inside_ the round — video poker's hold, blackjack's hit — do not, because the
> round cannot be computed before the decision exists.

It also said the distinction "should be settled before the contract is opened a
second time". The contract has since been opened twice (`card-reveal`,
`draw-reveal`) without settling it, because both additions stayed on the
determined side. This is the settlement.

**Two mechanics have shipped since, and neither needed this ADR.** Cascades and
hold-and-spin are state-dependent _within_ a round but contain no decision, so
they stayed on the seed side of the line and cost only their return's exactness
([ADR-0014](./ADR-0014-sampled-rtp.md)). That is worth stating because it is the
easy mistake to make about this ADR: "the round has state" is not the criterion.
"The round cannot be computed until a person chooses" is.

**A correction to ADR-0012's list while we are here.** It places **crash** among
the fitting games. Cashing out is a decision inside the round, so on the
criterion the same sentence states, it belongs on the other side. It fits only
if modelled as "the round decided where it breaks and the player watches" —
which is a real design, but it is a _choice_, not a classification. It should be
built under this ADR, not under the assumption that it is already covered.

## What actually breaks

Four things depend on a round being complete the moment it starts:

1. **`playRound(game, seed) → RoundScenario`.** The signature has no place to
   put a decision.
2. **Pools** (ADR-0007) store a seed and replay it to a known win. If the win
   depends on how the player plays, the pool's aggregate return is not a
   property of the pool.
3. **Visual baselines** seek through a precomputed scenario by event index.
   Nothing to seek through until the round is over.
4. **The presentation contract** asserts the log is an exact retelling of a
   decision already made. Half of it has not been made yet.

Only the first is a signature problem. The other three are the actual design.

## Decision 1 — restate the invariant precisely, do not weaken it

Constitution #1 currently reads that one seed fully determines a round. The
restatement:

> **One seed fully determines a round's randomness. A round is determined by
> `(seed, decisions)`.**

For every game type shipped so far `decisions` is empty and the two statements
are identical, so nothing existing changes meaning. Replay, provenance and the
golden corpus all keep working on `(seed, [])`.

This is deliberately _not_ "rounds are non-deterministic now". The engine stays
a pure function; it simply takes a second argument that has been empty until
now.

**The card-sequence observation that makes this cheap.** For a card game, the
seed determines the shuffled shoe, and decisions determine only _how much of it
is consumed_. Hitting draws the next card; standing draws none. So there is no
decision tree to precompute and no branching randomness to store — a round is a
prefix of one fixed sequence, and `(seed, decisions)` reproduces it exactly.
This is why Option "precompute the whole tree" below is unnecessary rather than
merely expensive.

## Decision 2 — the scenario becomes append-only, with decision points as steps

`RoundScenario` gains two step kinds and one field:

```ts
interface DecisionRequiredStep {
  // the round pauses here
  kind: 'decision-required';
  index: number;
  decisionId: string; // 'hit-or-stand', 'hold'
  options: readonly string[]; // what the player may choose
  /** State the choice is made against — the hand, the dealt cards. */
  context: unknown; // typed per game
}

interface DecisionTakenStep {
  kind: 'decision-taken';
  index: number;
  decisionId: string;
  chosen: string;
  /** Where it came from: the player, or the strategy the certification assumes. */
  source: 'player' | 'strategy';
}

interface RoundScenario {
  // ...
  /** Absent or empty for every non-interactive game type. */
  readonly decisions?: readonly DecisionTakenStep[];
  /** False until the round has reached settlement. */
  readonly settled: boolean;
}
```

Neither new step awards money, so `isAwardingStep` is unchanged — and the parity
test in `scenario.test.ts` will demand a sample of each anyway, which is the
mechanism working as designed.

The engine interface gains a resumable form beside the existing one:

```ts
openRound(game, seed, options): RoundScenario           // settled: false
advanceRound(scenario, decision): RoundScenario         // append-only
```

`playRound` survives as `openRound` plus an auto-advance under a supplied
strategy, which is what every non-interactive caller wants and what the RTP
computation needs.

**The contract test's rule changes by one clause.** Today: the log is an exact
retelling of the scenario. Tomorrow: the log is an exact retelling of the
scenario _up to the point it has reached_, and every `decision-taken` in the
log must appear in the scenario with the same `chosen`. A presentation that
showed a hit the engine never took is exactly the class of lie the contract
already exists to catch, and it needs no new machinery to catch it.

**Baselines** get a canonical state per decision point. A seek target is still
an event index; there are simply more of them, and a round can be seeked to
"awaiting decision".

## Decision 3 — a pool market runs the game outcome-first

This is the part with a real-world answer rather than an invented one.

A pool guarantees a fixed prize distribution across a finite ticket set. That
guarantee is incompatible with a return that depends on how well the player
plays. The industry's resolution is not a compromise, it is the actual
regulatory design: **Class II video poker draws the prize from the pool, and the
player's holds rearrange the display of a result already decided.**

Which is precisely the inversion this codebase already implements twice — the
scratch card draws the prize and then fills the panels, the draw game selects
the outcome and then builds the board (ADR-0013). An interactive game in a pool
market is the same shape with a longer reveal.

So the rule:

| market `outcome.mode` | how the round runs                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `live-rng`            | decisions determine the outcome                                                                                 |
| `pool`                | the outcome is drawn from the pool; the deal is constructed to display it, and decisions choose _which_ display |

**This means one game has two engines, and that must be stated loudly rather
than discovered.** The certified return differs between the two modes and each
market's report says which mode produced its figure. A contract test has to
cover both, because "the presentation cannot lie" has to hold in the mode where
the presentation is doing considerably more work.

**Rejected: forbid interactive games in pool markets.** Class II video poker is
one of the largest categories the factory could target. Excluding it to avoid
the second engine would be scoping the product around an implementation
preference.

## Decision 4 — certification is against a named strategy, and it can stay exact

"The RTP of blackjack" is not a number; it is a number _per strategy_. The
report grows a required field:

```ts
rtpConfig: {
  // ...
  strategy: {
    id: string;
    description: string;
  } // interactive game types only
}
```

The good news, and it is worth stating because it is not obvious: **this does
not need ADR-0014's sampled method.**

- **Video poker** is exactly computable. For each of the C(52,5) = 2,598,960
  deals, evaluate all 2⁵ hold patterns against the exact draw distribution and
  take the best. **Not cheap** — the inner enumeration runs to C(47,5) ≈ 1.5M
  draws for the hold-nothing case, so the honest figure is minutes with a
  ranked-hand cache, not the milliseconds the slot decomposition takes. It is
  still a closed-form optimal-play return rather than an estimate, which is the
  property that matters.
- **Blackjack** is exactly computable under a fixed strategy by dynamic
  programming over shoe composition and hand state. More expensive again, but
  exact, and the same class of computation ADR-0009 already commits this repo to
  preferring.

Both belong in the build's slow path rather than in a gate that runs on every
change. That is a scheduling consequence, not a reason to sample them.

So an interactive game plausibly ships with `basis: 'exact'`. ADR-0014 exists
for cascades, not for this.

**Certify at optimal play.** A player who plays better than the certified
strategy would otherwise return more than the certified figure. Certifying the
optimum makes the published number an upper bound the operator has accepted,
which is the only version of the claim that cannot be embarrassed by a good
player. If a basic-strategy figure is also wanted, it is a second `rtpConfig`,
not a footnote.

## Rejected alternatives

**Precompute the whole decision tree at `openRound`.** Superficially attractive
— it would keep `playRound` returning a complete object and leave pools
untouched. Unnecessary, per the card-sequence observation in Decision 1: the
randomness does not branch, only the consumption does. Building a tree would be
storing the same shoe many times over.

**Let the client decide and send the result to the server.** Breaks the property
the whole repo is built on — that the server decided and the client replayed.
Not a trade worth discussing further.

**A separate contract for interactive games.** ADR-0012 rejected a contract per
game type and the reasons have not changed: every consumer of the envelope would
grow a switch, and the shared parts would drift.

## Plan

Sequenced smallest-first, so each step is independently shippable and each one
is provable before the next depends on it.

1. **Restate constitution #1** and record it. Nothing builds until this is
   agreed — it is the only step that is not a code change.
2. **Contract v3.** Add the two step kinds, `decisions`, and `settled`. Add the
   parity samples. Existing game types are untouched and the golden corpus must
   regenerate byte-identically except for `settled: true` — that equality is the
   check that the change was additive.
3. **`openRound` / `advanceRound`** in `engine-core`, with `playRound` rebuilt on
   top under a strategy. Prove on the existing three types first, where the
   decision list is always empty: if the slot still produces byte-identical
   scenarios through the new path, the seam is sound before any new game exists.
4. **Video poker, `live-rng` only.** The smaller of the two, exactly computable,
   and it exercises every new seam. Ship it with the exact optimal-play return
   and a contract test over both winning and losing deals.
5. **The pool mode**, as a second engine for the same game type, with its own
   contract test. This is the largest single step and the one most worth
   reviewing before it is written.
6. **Blackjack**, once the DP is derived and written up the way
   `docs/design-analytic-rtp.md` documents the slot decomposition.

Steps 1–3 are the ones that touch everything already shipped, and they are
where the risk is. Steps 4–6 are additive.
