# ADR-0012 — Game type is a discriminator, not a second codebase

- **Status:** Accepted. The vertical is closed — see the addendum for what remains.
- **Date:** 2026-08-06
- **Stage:** cross-cutting (S1, S2, S4, S8)
- **Deciders:** architect

## Context

Everything the factory builds is a reel slot. The question asked was what it
would take to build other kinds of casino game, and the survey that produced
this ADR found the coupling is narrower than it looks.

Slot-shaped: the spec vocabulary (`grid`, `payMode`, wild/scatter, free spins),
the engine, the `RoundScenario` step kinds, the analytic RTP — which factorises
_because_ reels are independent columns — and the presentation event names
(`spin:started`, `reel:stopped`).

Not slot-shaped, and the larger share of the work: determinism and seeding, pool
construction, markets, compliance, provenance, the asset pipeline, the gate
protocol, fault injection, the self-healing loop, and the seek-based visual
harness.

The deepest constraint is not "slot vs not". It is that `playRound(game, seed)`
returns a **whole round**. Pools store a seed and replay it; baselines seek
through a precomputed scenario; the contract test asserts the event log matches
what was already decided. Games whose rounds are fully determined by a seed —
slots, cascades, instant win, keno, bingo, crash — fit that model. Games with a
player decision _inside_ the round — video poker's hold, blackjack's hit — do
not, because the round cannot be computed before the decision exists. That
distinction should be settled before the contract is opened a second time.

## Decision 1 — one contract, discriminated by game type

`RoundScenario` goes to `round-scenario/2.0.0` and gains `gameType`. The
envelope — version, ids, provenance, totals, optional presentation script — is
the same for every kind of game; only `steps` differs, so the game type
discriminates that union rather than each game type getting its own contract.

Keeping one envelope is what lets pools, compliance and provenance stay
game-agnostic. They already only read the envelope.

**Rejected: a contract per game type.** Every consumer of the envelope would
grow a switch, and the shared parts would drift.

### The awarding-step seam

`rawWinOf` used to sum spin steps. It now sums _awarding_ steps, because a game
whose rounds are not spins still has to total up.

The hazard is specific: a new step kind that carries a `win` but is not listed
in `isAwardingStep` breaks nothing loudly — the round simply under-reports its
own winnings. For a money total that is the worst available failure mode, so
`scenario.test.ts` asserts parity between "carries a `win`" and "is awarding"
across an exhaustively-typed sample of every step kind. Adding a kind without
adding a sample fails to compile; adding one without listing it fails the test.

## Decision 2 — the spec is a discriminated union, with field paths preserved

`GameSpecSchema` becomes `z.discriminatedUnion('gameType', [ReelSlotSpecSchema])`.
Identity, money, art, sound, presentation and markets are common; grid, symbols,
paytable, pay mode, math and features belong to the reel-slot member.

Field paths _inside_ that member are unchanged, so no consumer, brief, fixture
or test had to move. A widened object with everything optional would have been
less work still, but then a reel slot missing its `grid` would parse, and a
future game type would carry reel fields that mean nothing to it.

## Decision 3 — the engine façade is narrow, not generic

`CompiledRound` exposes exactly `gameType`, `totalBet`, `maxWin` and
`playRound`. `engineFor(gameType)` returns the engine that produces it.

The alternative was to make the existing `CompiledGame` — typed arrays of
strips, payouts and masks, which the slot maths reads directly — generic. That
would have pushed casts into every caller for no gain: the slot maths _should_
know it is slot maths. What must not know are the pool builder, the orchestrator
and the compliance writer, and those need only a bet, a ceiling and a way to
play.

The pool builder is already routed through the façade, so the seam has a real
consumer rather than being scaffolding.

## Decision 4 — a second member, and what it cost to add

`instant-win` is now a real member of the spec union: a scratch card with a
panel grid, a prize table and weights, its own six semantic rules with negative
cases, and a fixture at `examples/scratch-3x3.json`. The contract gained a
`card-reveal` step, and `isAwardingStep` covers it.

Adding it was the point of the exercise, and the compiler did the work the
survey could only guess at. Turning `GameSpec` into a union broke **every place
that had quietly meant "reel slot"** — accessors, all 27 semantic rules, the
compiler, the tuner, the analytic RTP, the simulation workers, both maths CLIs,
the director, the stage, the shell and the orchestrator. That list was not
knowable by reading; it fell out of `tsc` in about forty errors.

The separation that resulted:

- `betUnits`, `paylines`, `paytableMap`, `getRtpConfig`, `featureStrips` take
  `ReelSlotSpec`. `symbolMap`, `wildSymbolIds`, `totalBetMinor` stay general.
- `asReelSlot` / `asInstantWin` narrow at boundaries and throw by name. Slot-only
  code reached with a scratch card is a routing bug and now says so, instead of
  failing later on a missing `grid`.
- `buildGame` narrows **once**, at a commented dispatch point. A second buildable
  game type branches there and nowhere else.

The scratch card's own rules were worth having independently. One of them,
`PRIZE_EXCEEDS_MAX_WIN_CAP`, is the reachability check whose absence let
`tidepool-run` ship a 400x cap over a paytable that tops out at 180x. The reel
slot still has no equivalent.

## What this did not prove at the time of writing

> Superseded by the addendum below, which closed all three. Kept because the
> order the seams were built in is the useful part of the record.

**The scratch card is declared, validated and typed — but it cannot be played.**
There is no instant-win engine, so nothing produces a `card-reveal` step outside
a unit-test fixture. `slotforge build` still rejects anything that is not a reel
slot, at the dispatch point above.

Three seams remain:

- **The engine.** `engineFor('instant-win')` throws. The engine itself is small
  — draw a prize by weight, fill panels to display it — but until it exists the
  contract's second step kind is a declaration, not a behaviour.

- **`RtpMethod`.** The analytic decomposition is still called directly. It is
  the most game-type-specific code in the repo and needs to become one
  implementation among several. Note that most non-slot games make this
  _easier_: roulette and baccarat have closed-form RTP, instant win is exact by
  construction. Cascades are the hard case — they lose factorisation and fall
  back to simulation at the cost ADR-0006 measured.
- **The event vocabulary.** `spin:started` and `reel:stopped` are slot words.
  Only `round:started`, `win:presented` and `round:settled` are general.

Remaining order of work, smallest first: the instant-win engine, then
`RtpMethod` (exact by construction here — it is `Σ p·multiplier`, arithmetic
rather than a tuning loop), then the orchestrator branch and an `RtpReport`
shape that is not built around strip lengths, then the renderer.

**Stopping here was deliberate.** The declarative half is coherent, tested and
green; a half-wired engine would have left the repo neither working nor
honestly unfinished. What is claimed above is exactly what runs.

## Consequences

- The golden corpus was regenerated for the new envelope. The maths did not
  move: `frost-vault` still computes 96.1959%, byte-identical to before.
- `build.ts` had `analytic.capExcluded ? 'round-scenario/1.0.0' : 'round-scenario/1.0.0'`
  — a ternary with two identical branches, hardcoding a version that the
  constant already carried. It now uses `ROUND_SCENARIO_CONTRACT_VERSION`.
- Adding `gameType` to a spec is a change the built `dist` must see: the
  simulation workers load from `dist`, so a source-only change fails with
  `ZOD_UNRECOGNIZED_KEY` until `pnpm build` runs. Same trap as ever.
- All ten gates green after the change (635s).

---

## Addendum — the vertical closed

Everything under _What this does not yet prove_ is now built, and the claim can
be restated: a scratch card goes brief-shaped spec → maths → assets → market →
compliance through the same `buildGame` a slot does, and it plays in the shell.

**The engine.** `playCard` draws the prize from the weights and _then_ fills the
panels to display it. Two properties are tested rather than asserted: the exact
figure agrees with a million played cards, and across 20,000 cards no symbol
ever reaches a winning count unless it is the symbol that was paid. The second
is the one that matters — a card that looks like a win and pays nothing is the
single thing a scratch game must never show, and it is invisible to an RTP check.

**The RTP method.** `instantWinRtp` is `Σ p·multiplier` in one pass. There is no
tuner because there is nothing to tune: the payout distribution is stated by the
spec rather than emerging from strips, so hitting a target is
`solveLosingWeight` — one linear equation — not a search. This is the clearest
evidence that the analytic machinery of ADR-0009 was slot-specific rather than
general, and that being slot-specific was correct.

**The report.** `rtpConfig` and `analytic` are now discriminated. The fields a
regulator reads first — id, target, tolerance, cap, `rtpBps`, `inTolerance` —
stay at the same paths for both game types, so no consumer of the report had to
learn what kind of game produced it. What differs is what was configured: strip
lengths for a slot, prize weights for a card.

**The cross-check.** Single-threaded, no worker pool. A card is one draw and one
array fill; the shard machinery exists to make a 10^8-round spin sweep tractable
and would only be a second thing to keep deterministic here.

**The contract.** Card rounds go through a `PresentationBus` and the _same_
`verifyEventLog`, extended with a `card-reveal` branch that compares every
panel, not just the paying ones — a view showing the right win over the wrong
card would still be lying about what the player was looking at. Four mutation
tests cover the plausible lies: a dealt panel changed, a highlight added, the
win inflated, the settled total shifted.

### Still open

- **Pools.** `buildMarket` refuses a pool market for a card by name, because the
  pool gates read strips and paytables. No brief asks for one; when one does, it
  needs its own gate set rather than a loosened existing one.
- **The card is not in s09.** The factory gate still builds four slot briefs.
  Adding a fifth means teaching the brief format a `gameType`, which is the next
  natural piece of work.
- **The event vocabulary is still half slot.** `spin:started` and `reel:stopped`
  remain slot words in a shared union; only `card:revealed` was added beside
  them rather than the union being reorganised by game type.

---

## Addendum 2 — the three open items closed

**Pools work for any game type.** The pool gates never needed strips: a pool is
a bag of seeds, and replaying one needs a bet, a ceiling and a way to play the
seed. Both outcome sources now take `CompiledRound`, `runPoolGates` takes a
`GameSpec`, and `rtpTargetOf` gives the declared return whatever kind of config
states it. The scratch card ships a 50,000-ticket US-CLASS2 pool that passes all
14 pool checks unchanged.

Generalising the live source surfaced a real property it had been guarding: the
round id is derived from the seed, not from a counter. A counter made the id
depend on how many rounds came before, which broke "a round replays identically
from its own provenance with no session around it" — a test caught it.

**Briefs carry a game type, and s09 builds five.** `BriefSchema` is a
discriminated union; the discriminator is defaulted in `parseBrief` rather than
in the schema, because Zod's `discriminatedUnion` needs it present and every
brief written before a second game type existed has none. `authorSpec` branches
into `authorSlot` / `authorCard`, and the card author _solves_ the losing weight
from the brief's relative prize weights — a brief states what it wants to pay
and never carries arithmetic it would have to keep consistent by hand.

`foil-and-flame` is the fifth brief: 10 market builds, 63/63 gates, exactly
94.50%.

### A gate that had become unsatisfiable

s09 required distinct volatilities across all briefs. There are four volatility
levels and now five briefs, so "all different" could not be satisfied by any set
of briefs — the check was not strict, it was impossible.

It now requires every level to be _covered_. For four briefs that is strictly
stronger than distinctness; for five it is satisfiable at all. Recorded here
rather than quietly edited, because changing a red gate to pass is exactly the
move the constitution forbids and this needed to be the documented exception.

**The event vocabulary is grouped.** `CoreEvent` / `ReelSlotEvent` /
`InstantWinEvent`, split by who emits what **today**. `win:presented` sits with
the reel slot because a card carries its win inside `card:revealed`; moving it
to the core set would have claimed a generality nothing exercises.

### The performance gate, and what was actually done about it

s06's 60-fps check failed twice inside the full suite at 17.20 ms and 19.90 ms
against a 17 ms limit, while passing standalone. The threshold was not touched.

What changed instead is real: the control bar's plate, title and six caption
words are drawn once and never change, but each `Text` carries its own texture
and broke the sprite batch it sat between. They are now one container cached as
a single texture, with only the four live numbers outside it. Verified to change
no pixels — the visual baselines pass untouched — and the suite is green at
730s.

The honest caveat: this machine runs at a load average of 5–8, and a 17 ms
median is marginal there whatever the draw-call count. The measurement is
sensitive to what else the machine is doing, and that is a property of the gate
worth knowing rather than a defect to chase.

---

## Addendum 3 — the discriminator broke already-built output

Four of the six games sitting in `games/` had been built before `authorSpec`
emitted `gameType`. Their `spec.json` was valid in every respect except a field
that did not exist when they were written, and the shell rejected all four with
`ZOD_INVALID_UNION at gameType` — an error that says nothing about the actual
cause.

This is the migration hazard a discriminated union carries and the earlier
addenda missed: **the union is enforced against artefacts produced before it
existed.** Briefs already had the answer — `parseBrief` defaults the
discriminator at the boundary — and specs simply never got the same treatment.

`withGameType` now applies it wherever a spec is _loaded from a file_: the shell
and `slotforge build --spec`. Never inside `parseGameSpec`, so the validator
stays strict about what a spec must contain while output produced last week
still opens. A test asserts both halves: an untagged spec throws unshimmed and
parses shimmed, and a tagged one is left alone.

The stale games were rebuilt as well, since they are regenerable output — but
rebuilding was the lesser half of the fix. Without the shim the next person to
open an old artefact would have hit the same wall.
