# ADR-0013 — A draw game nests its enumerator instead of becoming six game types

**Status.** Accepted.
**Supersedes nothing. Extends ADR-0012.**

## Context

ADR-0012 established `gameType` as the discriminator of both the spec union and
the `RoundScenario` step union, and shipped two members: `reel-slot` and
`instant-win`. It also drew the line that matters for everything after it — a
round fully determined by its seed fits the contract; a round containing a
player decision does not.

The next tranche of games is keno, a prize wheel, roulette and dice. All four
sit comfortably on the seed side of that line. They also share something the
first two members do not share with each other: **their probabilities are fixed
by the game, and the paytable is the only thing anyone designs.** Thirty-seven
pockets are thirty-seven pockets. C(80,20) is not a tuning parameter.

The question this ADR settles is whether each becomes its own `gameType`.

## Decision — one `draw-game` type, with the enumerator nested inside it

```ts
gameType: 'draw-game'
draw: { kind: 'keno' | 'wheel', ... }        // discriminated
math.rtpConfigs[].payouts: { outcomeId, multiplierX }[]
```

The four games differ in **exactly one thing**: how the set of outcomes and
their relative frequencies is enumerated. Everything else is common and would
have been copied four times — one bet, one paytable keyed by outcome id, one
`draw-reveal` step, one closed-form return, one renderer shape.

This is a deliberate departure from the one-type-per-member reading of
ADR-0012, so it is worth being precise about which rule is actually being
followed. The invariant ADR-0012 protects is that **a spec must not carry
fields that mean nothing to it** — a scratch card must not have a `grid`. A
nested discriminated union satisfies that invariant exactly as well as a
top-level one: a `wheel` spec cannot carry `population`, and a `keno` spec
cannot carry `segments`. What a nested union additionally gets is that
`gameType` keeps tracking _the shape of the contract_, which is what the rest of
the pipeline switches on.

The rule, stated so the next person does not have to re-derive it:

> `gameType` varies **the step kinds a round can contain**. A nested
> discriminator varies **what fills them**. If a candidate game needs a new step
> kind, it is a game type. If it only needs a different way to reach the same
> step, it nests.

Keno and a wheel produce the same `draw-reveal` step. Roulette and dice will
too. A cascading slot will not, and so will not nest here.

**Rejected: six top-level game types.** `GameTypeId` would have reached ten
members to express four games, and every switch in the pipeline — the report
builder, the orchestrator dispatch, the renderer — would have grown five
identical branches. The duplication would then be load-bearing: the day someone
fixed a paytable bug in the keno branch and not the roulette one, nothing would
have caught it.

**Rejected: one generic `outcome-space` game type with no `draw` at all**,
where a brief supplies the outcome list directly. That is strictly more general
and strictly worse: the whole value of naming the enumerator is that
`hypergeometricWays(80, 10, 20)` is checkable and `[a table of 21 numbers
somebody pasted]` is not. The enumerator is the part a regulator would want to
audit.

## The outcome space is the shared machinery

`OutcomeSpace` is a list of `{ id, ways: bigint, multiplierX }` over a stated
`totalWays`. Three properties of that shape are load-bearing:

**Counts, not probabilities.** Keno's denominator is C(80,20) ≈ 3.5e18, and
2^53 ≈ 9.0e15. A float implementation is not approximately right here, it is
wrong — and it would be wrong quietly, since every probability would still look
like a plausible small number. The expectation is accumulated entirely in
`bigint`; the single division at the end is a double, carrying a relative error
near 1e-16, or about 1e-12 bps against a tolerance measured in whole basis
points.

**The denominator is stated and then checked.** `makeOutcomeSpace(outcomes,
totalWays)` throws if the two disagree. An enumerator that dropped a case would
otherwise produce a perfectly well-formed space whose probabilities silently
renormalise over what it did remember — an _exactly correct RTP for a game
nobody is shipping_. That is the worst failure mode available to this design,
and it is the one an exact method invites, because exactness makes a wrong
answer look authoritative.

**The ids are enumerated twice, on purpose.** `drawOutcomeIds` lives in
`@slotforge/spec` so the semantic rules can check a paytable covers every
outcome without that package growing a bigint binomial; the real enumerator
lives in `@slotforge/engine-core`, which the engine samples from. They are kept
honest by a parity test rather than by inspection, because the drift would be
silent: a paytable validated against one list and paid against the other.

## The paytable is solved, not searched

A reel slot searches for strips because its distribution is emergent. Here the
distribution is fixed, so the _payouts_ are the only free variable, and RTP is
linear in them. `solvePaytable` therefore scales the brief's declared shape by
`target / current` and then repairs the rounding, because a published paytable
has to pay in numbers a player recognises — `12.5`, not `11.83274`.

The repair is a bounded greedy pass over single steps. It is not an
approximation of something better: each move changes the return by exactly
`step · p · 10000` bps, so the reachable returns form a lattice and the only
question is which lattice point is nearest.

**`resolutionBps` is reported because it bounds the exercise.** No paytable on a
given space can be tuned finer than one step on its rarest paying outcome. For
the keno fixture that is about 0.0011 bps — four thousand times finer than the
tightest tolerance any brief has asked for. For the wheel fixture it is 10 bps,
which is _twice_ its 5 bps tolerance: that config only satisfies its tolerance
because the solver happened to land exactly on target, and a different target on
the same segment weights could be unsatisfiable. Stating the floor is what lets
the factory say so instead of looping.

The test for this asserts the strong form — the solver lands within
`resolutionBps`, not merely within tolerance. Weakening it to
`max(resolutionBps, 5)` would let the solver regress by three orders of
magnitude and still pass, which is precisely the shape of a check that measures
the wrong thing while looking green.

## The engine draws the outcome first

`playDraw` selects the outcome from the enumerated space and _then_ constructs a
draw that displays it — the same inversion the scratch card uses. Drawing twenty
balls and counting the hits would be equally correct **for keno specifically**,
because there the enumeration is the physics. It is not what runs, because that
equivalence stops holding the moment a draw kind has a house rule the enumerator
has to model anyway, and a presentation that sometimes derives the outcome and
sometimes displays it is a presentation nobody can reason about.

Two consequences worth recording:

- **Selection needs a wide uniform draw.** The space is 3.5e18 across, past what
  one 32-bit value can address. A modulo would over-represent the low outcomes
  very slightly — a bias that survives every test except one that counts. The
  selector builds a wide value from several 32-bit words and rejects the ragged
  tail; a 200k-round test checks the observed frequencies against the exact ones
  at five sigma.

- **The presentation is where the only lie is possible.** The certified figure
  is computed from the outcome distribution and never looks at the board. So a
  board showing six of the player's numbers on a round paid for five would leave
  the RTP untouched and break nothing downstream. `never shows a hit count the
round was not paid for` is the only check that would catch it, and it is the
  keno analogue of the scratch card's layout audit.

## Player picks come from the seed

Keno's held numbers are drawn from the round's own stream rather than supplied
by a player. That is sound rather than convenient: a hypergeometric return
depends only on **how many** numbers are held, never on which, so the certified
figure is identical either way.

It is what keeps `playRound(game, seed)` whole, and with it pools, replay and
the seek-based visual baselines. A game where the selection _did_ change the
return would not be a draw game under this ADR — it would be the Level 3
problem, and it belongs to the design in [ADR-0015](./ADR-0015-interactive-rounds.md).

## What this cost

Adding the type produced **two** compiler errors, against roughly forty when
`instant-win` was added. That is the seam from ADR-0012 paying out, and it is
worth stating plainly because it is the evidence for the claim that ADR made:
the second game type is expensive and the third is not.

The two errors were `GameTypeId` and the semantic dispatch. Everything else —
pools, compliance, provenance, markets, the gate protocol, the asset pipeline —
compiled untouched, because it only ever reads the envelope.

Three places were tightened while passing through, each because a ternary's
`else` branch would have silently absorbed the new type:

- `totalBetMinor` and `rtpTargetOf` became exhaustive switches with
  `assertNever`. "The stake is one bet unit" happens to be true for a card and a
  draw, but it is not a law, and a fourth type should have to say so.
- The market gate's RTP branch became a switch returning the certified figure.
  Its doc comment states the property that makes the gate meaningful: every
  branch is exact and closed form. A game type whose return can only be measured
  must arrive with its own machinery rather than slipping in behind that
  signature — which is exactly what [ADR-0014](./ADR-0014-sampled-rtp.md)
  arranges, and it did indeed have to widen that signature from a `number` to a
  `CertifiedRtp` to do it.

## Addendum — roulette, dice, and a paytable that is not a free variable

Two more draw kinds shipped after the ADR was written, and between them they
forced one addition the design above did not have.

**`payoutMode: 'fixed'`.** Everything up to roulette assumed the paytable is the
thing the factory _solves_. Roulette's is not: 35 to 1 is a two-hundred-year-old
convention, and the return falls out of the number of pockets. Pointing the
solver at it produces either a table no player would recognise or an outright
refusal — one whole step on a one-in-thirty-seven outcome moves the return by
270 basis points, fifty times any tolerance worth declaring. So a brief may
declare its payouts as **published**, and the factory checks where they land
instead of scaling them. The two failure messages differ deliberately: a solved
table fails because the target is unreachable at the declared granularity, and
telling a roulette author to "widen the tolerance" would be advice about the
wrong number entirely.

**The resolution floor stopped being theoretical.** Two six-sided dice have
thirty-six combinations, so one whole step of payout on the rarest outcome moves
the return by 278 bps. No paytable a player could read lands inside five basis
points, and the author refuses with the arithmetic rather than looping.
`bone-and-salt` is three ten-sided dice at a quarter-step for exactly that
reason, and the brief says so.

**Roulette's bet is seed-drawn for the same reason keno's picks are.** Every
standard bet on a single-zero wheel carries the identical house edge, so which
one the round places cannot move the certified figure. That equivalence is a
property of _this_ wheel, not of roulette — an American wheel's five-number bet
breaks it — which is why the bets are enumerated individually rather than
assumed interchangeable, and why a test asserts the 36/37 identity across every
bet the table offers.

## Addendum 2 — bingo, where the presentation was the hard half

`parish-hall` ships exact at 90.9975% against 91.00%. The RTP was the easy part
and the board was not, which is the reverse of every other draw kind so far and
worth recording.

**The enumeration is inclusion–exclusion over pattern subsets.** Only the cells
a pattern uses affect the outcome, so the probabilities depend on pattern sizes
and overlaps and never on which numbers the card holds. For a subset `T` of
patterns, every cell in `∪T` must be called and the rest of the calls come from
anywhere: `C(population − |∪T|, calls − |∪T|)`, signs alternating with `|T|`.
Cumulative counts are then differenced, which is what makes **declaration order
mean precedence**: the ways for pattern `k` are the draws completing it and
nothing better.

All of it in exact integers, and that is not fastidiousness. The terms alternate
in sign and are individually enormous — `C(75,30)` is about 3×10²⁰ — so a double
implementation would have lost the answer to cancellation long before it lost it
to overflow.

**The board needed a dynamic program.** Outcome-first means the card and the
calls have to be _constructed_ to show exactly the pattern that was paid for and
no better one. Rejection sampling is not available: the outcome has already been
chosen, and a rare pattern is rare precisely because almost no draw completes
it. The DP walks the pattern cells carrying "which patterns have had none of
their cells excluded so far" — decidable incrementally, `2^k` states — and
weights each terminal state by the ways to spend the remaining calls elsewhere.
Sampling backwards through it gives every valid board its correct weight.

The alternative was to draw the balls forward and let the outcome fall out, which
for bingo would have been _correct_ — the enumeration is the physics. It was
rejected because a presentation that sometimes derives the outcome and sometimes
displays one it was handed is a presentation nobody can reason about, which is
the rule this ADR set out in "The engine draws the outcome first".

**Two things this cost.**

The DP depends only on the draw and the outcome, never on the seed, and building
it per round took a two-million-round cross-check from a few seconds to 142.
Memoising it is the whole fix; the tables are a few thousand `bigint`s and there
are at most nine of them.

And a design fault the arithmetic could not see. The first draft of the brief
ran **four corners** as the best pattern. Four cells against a row's five makes
it the _easiest_ thing on the card, so completing a row almost always completes
it too — and with four corners declared best, every row win would have paid the
consolation. The RTP comes out perfectly consistent either way, which is exactly
why it needed a semantic rule (`DRAW_BINGO_PRECEDENCE_INVERTED`) rather than a
number to check. It caught it on the first build.

## Addendum 3 — baccarat, and why it was safe to attempt

`salt-and-shoe` ships exact at 97.5411% over a real eight-deck shoe. Baccarat
was the one enumerator worth being nervous about, because a subtly wrong exact
figure is the worst failure this design admits — exactness is what makes a wrong
answer look authoritative — and the third-card table is exactly the sort of
thing where a transcription slip produces a perfectly legal-looking game whose
aggregate has moved.

**It was safe to write because it is externally checkable.** An eight-deck shoe
must come out at banker 45.8597%, player 44.6247%, tie 9.5156%. Those are the
first assertions in the test file, and they are the reason the rest of the work
could proceed at all. A rule-table slip is loud rather than quiet.

**Cards are counted without replacement.** An infinite-deck model would have
been far simpler and is a different game: the published edges are eight-deck
figures, and a shoe-free model would be wrong in the fourth decimal. A test
pins that the edge _changes_ with the deck count, which is what would fail if
the enumeration had quietly become independent draws.

**A tie pushes, and the push is enumerated.** Each bet has three outcomes rather
than two. Folding the push into the loss would take nearly a whole percentage
point off the return, and the resulting figure would still look entirely
plausible — no other check in the pipeline would have caught it.

**Two things about the presentation.**

Rejection sampling is used here and was correct here, which is worth contrasting
with bingo. Bingo needed a dynamic program because its rare pattern is one draw
in millions; baccarat's _rarest_ result is a tie at one in ten and a half, so a
handful of deals finds any of the three. The bound in the code is a guard, not
an expected path — and the difference between the two cases is the reason
neither choice is a house style.

The third-card rule is **imported** by the deal from the enumeration rather than
repeated. The first draft had two copies and a comment promising a test to keep
them honest. One copy needs no test.

**And the brief's declared return was wrong on the first attempt** — 97.43%
guessed against 97.5411% actual. `payoutMode: "fixed"` refused the build and
printed the real number. That is the same mechanism roulette needed, doing the
same job: some paytables are not a free variable, and the honest response to a
mismatch is to correct the claim rather than scale the game.

## Addendum 4 — three fields the maths never needed, and the picture always did

Written after the first gate ever rendered a draw game. All three are fields
added to the spec or the contract, and all three were missing for the same
reason: the certified return did not need them, so nothing noticed.

**A roulette bet now names its pockets, not how many.** `covers: 12` is
sufficient for the return — any twelve pockets out of thirty-seven carry the
identical house edge, which is exactly why the error survived. The engine
satisfied a bet labelled "Column" by shuffling the wheel and taking the first
twelve, so the cloth showed a different scattered dozen every spin. `pockets:
[1, 4, 7, … 34]` costs nothing, and the certified 97.2973% did not move by a
basis point when it changed — the proof that this was never a maths problem.

**A bingo card now states its width.** `cardSize: 25` does not say 5×5, and
`cells: [0, 4, 20, 24]` only reads as four corners once you know it. The
renderer was left to infer the shape and gave up, drawing the seventy-five-ball
caller's board instead of the card — a board on which no pattern can be seen,
for a game whose entire payout is a pattern. `sqrt` would have served this card
and silently mis-drawn a 3×8, so `cardCols` is declared and a semantic rule
rejects a card that does not divide into whole rows.

**A baccarat step now carries its hands.** `drawn` is six values in deal order
and the fifth belongs to whichever hand the _rules_ told to draw. A renderer
splitting that row itself would be re-running the third-card rule to work out
what it is looking at, and could disagree with the hand that was paid — so
`DrawRevealStep.hands` records the division the engine already made, and
`DRAW_HANDS_MISMATCH` checks the renderer was told the truth.

The shared shape of all three: **an exactly-certified game can be exactly
wrong to look at.** Nothing in this repo's numeric machinery has an opinion
about which pockets a bet covers, what shape a card is, or whose cards are
whose. See ADR-0016.
