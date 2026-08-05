# ADR-0005 — `RoundScenario`: cap-as-a-step, in-band step indices, seed-per-round

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S2
- **Deciders:** architect, engine-dev, presentation-dev

## Context

`RoundScenario` is the single interface between math and presentation
(constitution #4), and the S5 contract test asserts the rendered event log
matches it exactly. Three details of its shape were contested.

## Decision 1 — the win cap is a step, not a silent adjustment

The brief fixes `totals: { bet: number; win: number }`. A capped round therefore
has nowhere in `totals` to say *that* it was capped. Mutating `win` silently
would make the scenario internally inconsistent: the spin steps would sum to
more than the declared total, and both the replay property test and any auditor
reading the JSON would be right to call that a bug.

So capping emits a `cap-applied` step carrying `{ rawWin, cappedWin, capX }`.
`totals.win` stays exactly `min(sum of spin wins, maxWin)`, which is checkable
from the steps alone — `replayTotalWin()` does precisely that, and the S2
property test asserts it for every generated round.

The presentation layer gets the clipping as an event it can dramatise ("MAX
WIN") rather than a discrepancy it has to paper over.

**Rejected:** adding `totals.rawWin`. It changes the declared interface, and the
information belongs on the timeline where it happened.

## Decision 2 — steps carry their own index

Every step has `index`, equal to its position in `steps`. This is redundant
data, which normally earns its removal. It stays because the S5 event contract
is specified in terms of `stepIndex` (`win:presented {stepIndex, lineId,
amount}`): carrying the index in-band means the event log and the scenario are
correlated by a value both sides *state*, rather than by a position both sides
have to count to independently. A property test asserts `step.index === i` for
every round, so the redundancy cannot drift.

## Decision 3 — every round carries a standalone seed

`LiveRngSource` takes one master seed and derives each round's seed from it. A
round's provenance records **its own** seed, not the master's plus an offset.

Consequence: a session replays from the master seed, *and* any single round
replays on its own — `playRound(spec, config, round.provenance.seed)` reproduces
it byte-for-byte with no session context. That is what makes a support ticket
("this round paid wrong") reproducible from the scenario alone, and it is
asserted in `round.test.ts`.

## Decision 4 — randomness is consumed in exactly one pattern

One `nextBelow(stripLength)` per reel, in reel order, once per spin. Nothing
else in the engine touches the RNG. Feature spins draw from the feature strips
but in the same pattern. This is the invariant that makes a seed a complete
description of a round; any future feature that needs randomness (a wheel, a
pick) must extend the pattern explicitly and version the contract, not sneak an
extra draw into an existing step.

## Bounding the round

`retrigger.maxTotalSpins` is the only thing that terminates a retrigger chain.
It is enforced in the engine (`granted = min(wanted, maxTotalSpins - awarded)`),
required by the schema, and cross-checked by the `FEATURE_RETRIGGER_CAP_TOO_LOW`
semantic rule. An unbounded feature would violate constitution #6's "never loop
silently" at the level of the game itself, not just the build pipeline.
