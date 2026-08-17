# ADR-0014 — A measured RTP is a different claim, and the report has to say so

- **Status:** Accepted (design; the first game type to use it is cascades, S-next)
- **Extends:** [ADR-0006](ADR-0006-rtp-verification-must-be-sized-to-the-tolerance.md)
  and [ADR-0009](ADR-0009-rtp-is-computed-not-sampled.md). Neither is superseded.
- **Changes a gate:** yes — the market `rtp-in-tolerance` check gains a second
  form. Written before the change, per constitution #3.

## Context

Every game type shipped so far has an exact return.

- A reel slot decomposes, because reels are independent columns and a payline
  reads one cell per reel (ADR-0009).
- A scratch card states its distribution outright, so the return is the prize
  weights summed.
- A draw game enumerates its outcome space, so the return is a sum over it
  (ADR-0013).

`analyticRtpBpsFor` in the orchestrator carries a comment saying that this is
not a coincidence — it is what makes a five basis point tolerance a meaningful
thing to check. A figure with an error bar cannot be compared against a 5 bps
band without stating the bar, and ADR-0006 measured exactly how badly that goes
wrong: at 10⁸ spins the tolerance _is_ one standard error, and two runs on
identical strips differ by more than the whole band.

The next tranche of mechanics breaks the property:

| mechanic                    | why the exact method fails                                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **cascades / tumbles**      | winning symbols are removed and the grid refills, so a round is a state-dependent sequence. The columns are no longer independent _across the sequence_. |
| **hold-and-spin / respins** | sticky symbols carry state between sub-spins; the same objection.                                                                                        |
| **cluster pays**            | a cluster is a connected region of the whole grid. Adjacency spans columns, so there is no per-column marginal to convolve.                              |

**Megaways is not on this list, and that was a claim to verify rather than
assume.** It has since been verified and shipped — see the addendum below. It is
left phrased as an open question here because the _habit_ is the point: the
mechanic looks like it belongs on the list, and the only reason it does not is
that somebody read the code instead of the description.

Exhaustive enumeration is not an escape. A five-reel game with 500-cell strips
has 500⁵ ≈ 3×10¹³ stop combinations, and cluster evaluation has to see the whole
grid.

## Decision 1 — a second method, named `measured-simulation`, never mixed with the first

`RtpReport.analytic` is already a union discriminated on `method`. It gains a
member:

```ts
{
  method: 'measured-simulation',
  rtpBps, deltaBps, inTolerance,
  standardErrorBps,          // 1σ of the estimate
  confidenceSigmas,          // the multiplier the interval was built at
  intervalBps: [lo, hi],     // rtpBps ± confidenceSigmas · standardErrorBps
  rounds, seed,
  basis: 'measured',         // literal; every other member carries basis: 'exact'
}
```

`basis` is redundant with `method` and is required anyway. A reader — human or
downstream tool — that does not switch on `method` must still be unable to
mistake a measured figure for an exact one. The failure this prevents is
specific and quiet: a sampled number sitting in the same `rtpBps` field an exact
number used to occupy, in a document a regulator reads.

**Rejected: reuse `exact-decomposition` with an added error field.** Optional
precision is precision nobody reads. The two are different kinds of claim and
they get different shapes.

**Rejected: a separate report document for sampled game types.** ADR-0012 kept
one envelope so pools, compliance and provenance stay game-agnostic. That still
holds; only the `analytic` block varies.

## Decision 2 — the gate checks the interval, not the point estimate

Today: `|rtpBps − targetRtpBps| ≤ toleranceBps`.

For a measured method that is wrong, because it passes whenever the noise
happens to land the right way. The check becomes:

```
|rtpBps − targetRtpBps| + confidenceSigmas · standardErrorBps ≤ toleranceBps
```

— the **whole interval** must sit inside the tolerance band. This is
deliberately conservative: a game whose measurement is too noisy to prove
compliance fails, rather than passing on a coin flip. That is the correct
default for a certification artefact.

`inTolerance` therefore means something slightly different in each member, and
each member's doc comment says which. The alternative — one meaning, computed
from the point estimate — would have made the field comparable across game types
by making it dishonest for half of them.

## Decision 3 — the sample is sized from the tolerance, and its cost is stated

ADR-0006's formula returns, unchanged, because its analysis was never wrong —
ADR-0009 escaped its _remedy_, not its arithmetic:

```
requiredRounds(σ, toleranceBps, sigmas) = (sigmas · σ / (toleranceBps / 10000))²
```

σ comes from a pilot run rather than a guess, because a cascading game's
volatility is not knowable before it is measured. A worked figure, so nobody is
surprised later: a cascade game at volatility index 20 (σ ≈ 10.2) against ±5 bps
at 3σ needs **3.7×10⁹ rounds**. At the measured slot throughput of ~431M
rounds/min that is roughly nine minutes _per config_ — and a cascade round costs
several sub-spins, so the real figure is worse.

Three honest responses, and the factory must pick per config rather than
pretending the cost away:

1. **Pay it.** Correct for a final certification build; too slow for every gate run.
2. **Widen the tolerance** to what the sample supports, and say so in the report.
   A cascade game certified at ±20 bps is a normal industry outcome; a cascade
   game _claiming_ ±5 bps off a 10⁸ sample is not.
3. **Reduce the variance rather than the honesty.** The first grid of a cascading
   round still has an exactly known distribution. Conditioning on it and
   simulating only the continuation is a stratified estimator with the same
   expectation and materially smaller error. This is the interesting direction
   and the one to try first — it is the only option that buys precision instead
   of trading it.

Whatever is chosen is recorded in the report. A tolerance that was widened to
fit the budget must never look like a tolerance that was met.

## Decision 4 — tuning may fit a fixed seed; verification may not

A cascading game's strips have to be tuned against something, and the only
objective available is a simulation. Tuning therefore runs on a **fixed seed**,
which makes the objective deterministic and the search reproducible.

That is fitting to a sample, and ADR-0006 is explicit that a figure verified on
its own tuning seed is meaningless. So the split is absolute: **the tuner's seed
and the verifier's seed are different, and the verifier's is the one in the
report.** The gate compares them; a spread beyond the stated interval means the
strips were fitted to noise rather than to the game.

That over-fitting is a real risk here in a way it is not for an exact method,
and it gets named rather than assumed away: single-cell strip moves against a
10⁷-round objective can find a configuration that happens to suit that sample.
The independent verification seed is the only thing that catches it.

## Consequences

- **Two kinds of game exist in the compliance package from now on**, and the
  distinction is visible in `basis` without reading anything else.
- **`analyticRtpBpsFor` stops returning a bare number.** Its current signature
  encodes the assumption that a return is a scalar; a measured return is an
  interval. The switch must return the interval, and the market gate must take
  it — otherwise the sampled type slips in behind a signature that quietly drops
  the error bar, which is exactly the failure this ADR exists to prevent.
- **Gate runtime becomes a per-config property**, not a constant. s09's budget
  has to account for one cascade brief costing more than the six around it.
- **The scratch card, the draw game and the slot are untouched.** They keep
  `basis: 'exact'`, and nothing about their reports changes.

## Addendum — what building it actually surfaced

Cascades shipped under this ADR (`quarry-and-quartz`, certified at 95.2754%
measured, ±35.11 bps at 3σ over 8×10⁶ rounds). Four things came out of the build
that the design above did not anticipate.

**The refill source turned out to be the whole design.** Taking the refill from
further up the same strip, rather than from a fresh random draw, means a cascade
consumes **no randomness at all**. A cascading round is therefore still a
function of its seed, and pools, replay, provenance and the golden corpus needed
no special case whatsoever. The exact method is lost either way; this way
nothing else is. A test asserts the stop vectors of a cascading and a
non-cascading round are identical for the same seed, which is the property
stated as a claim rather than left as an intention.

**The round state machine had to learn a new state, not reuse one.** A cascade
runs `presenting → cascading → evaluating`, and `cascading` is its own state
rather than a second pass through `spinning`. Reusing `spinning` would have been
one line shorter and would have made "the round drew from the RNG here" stop
being true of that state — the one fact the machine exists to keep honest.

**A mutation-order bug that no test would have caught.** `cascadeChain`
re-evaluates the grid, overwriting `result.triggerCount`. Read afterwards, the
free-spins feature would have triggered on whatever the _last cascade_ happened
to show rather than on the spin. Both readings are defensible designs; what was
not defensible was having it decided by which line ran first. The spin's own
count now wins, explicitly and with the reason written down.

**`deltaBps: 0` was a rounding artefact, and it read as a broken check.**
`rtpBpsOf` truncates to a 0.01 bps grain. Two independent 8×10⁶-round samples
agreed to 0.0044 bps — inside the grain — so the compliance package reported a
delta and a sigma of exactly zero, which reads as a cross-check that does
nothing. The grain is irrelevant to a _reported_ figure and very relevant to the
_difference_ between two, so the comparison now runs at full precision
(`rtpBpsPreciseOf`).

That agreement was itself worth chasing: two samples should differ by about
√2 × 11.7 ≈ 16 bps, and 0.004 bps is a 1-in-5000 event. It was checked rather
than assumed — the same seed pair differs by 10 bps at 2×10⁵ rounds and 15 bps
at 2×10⁶, so they are not correlated and the coincidence is real. Worth
recording because the next person to see two matching figures should suspect
correlated seeds first, as this did.

## Addendum 2 — the second measured mechanic

Hold-and-spin shipped under the same path (`tallow-and-tin`, 94.8307% measured,
±14.96 bps at 3σ over 8×10⁶ rounds). Everything the report and the gate needed
was already there — which was the point of building the machinery once. What it
did surface was four things about the **tuner**, none of them visible while only
one mechanic used it.

**The tuner must scale everything that pays, not the paytable.** A hold-and-spin
game pays almost entirely from its value ladder. A tuner that scaled only the
paytable would have run its full search, moved the return by almost nothing, and
reported a converged scale that did nothing at all — the most expensive possible
way to fail silently. `withScaledPayouts` now covers both surfaces, and its doc
comment says that any future paying surface has to be added at the same time it
is added to the engine.

**Bisection was the wrong search.** Return is very nearly proportional to the
scale, so a fixed-point step `k · target / measured` lands close on the first
correction and converges in two or three probes. The bisection it replaced spent
its whole twelve-probe budget, stopped at the bracket width with a 55 bps miss,
and reported `ok: true` because 55 was inside a 60 bps tolerance. Correct by its
own definition and useless in practice.

**The reported scale and the returned spec had drifted apart.** The result
carried the final bracket midpoint while the spec came from whichever probe had
been closest. They diverge whenever an earlier probe won, and the number in the
build log then described a game nobody was shipping.

**Declaring larger payouts does not buy a finer lattice.** The reachable returns
are a lattice set by the _scaled_ integer coins, and the scale is inversely
proportional to what was declared — multiply the brief's payouts by ten and the
solved scale drops by ten, landing the final coins in the same place. The lever
is the game's shape: a coin value is fixed by `RTP · lines / probability`, so
more lines or a rarer trigger is what moves it. `tallow-and-tin` needed exactly
that (twenty lines, a rarer mould) and the brief records why.

One contract-level change came with it: `feature -> feature` is now a legal
transition. A round may carry a hold-and-spin _and_ a free-spins trigger from
the same base board, and that handover is a real transition rather than a
loophole. The compiler also caught a stage guard that had quietly meant "a step
with a grid pays" — true until `hold-respin` arrived with a board and no wins.

## Addendum 3 — Megaways keeps the exact method, and now it is proven

The open question above is closed. A variable-height grid **does not** cost the
decomposition, and `kilnwright` ships with `basis: 'exact'` at 96.1003% against
a 96.10% target — a 0.03 bps miss, inside the same ±5 bps every other exact game
holds.

**Why it survives, in one line:** the ways identity needs `E[h_r]` and
`P(h_r = 0)` per reel and nothing more, and a reel's drawn height is independent
of every other reel's. So a height is one more thing to average over _within_ a
reel, not a coupling _between_ reels. Cluster pays is the mechanic that really
does couple columns, and it is still on the measured side.

**What it cost in code was almost nothing, and that was checked rather than
hoped.** `windowCountDistribution` already took the window height as a
parameter; only `gridCountDistribution` was passing a global. And the evaluators
needed _no change at all_, because `evaluateWays` already guards `cell >= 0` and
`evaluateTotalPays` compares against a non-negative symbol index — so writing
`-1` into the cells past a reel's height was enough to make every reader treat a
ragged board correctly. Leaving that tail stale instead would have paid on
symbols from the previous spin.

**A degenerate-case test guards the folding.** A single-entry height table must
reproduce the fixed-grid figure to nine decimal places. A formula that only
worked for two or more heights would be a different formula, and this is what
would catch it.

**Two things went wrong on the way, both instructive.**

The cross-check test first failed at 378 bps against a "4 sigma" bound — but
the bound came from a hardcoded volatility index of 10, and the fixture (a lines
paytable run as ways) returns over 800% with nothing like that spread. Sigma is
now taken from the sample. An error bar you assumed is not an error bar.

The brief could not reach its first declared target: the analytic tuner stalled
between nine and thirteen basis points out across five strip lengths, and the
results did not improve monotonically with strip length — so the limit was the
_search_, not the grid. The tolerance was **not** widened. The target was moved
to 96.10%, where the tuner converges to a hundredth of a basis point, and the
brief says so. Widening the band would have hidden a tuner weakness inside a
number a regulator reads.

## Addendum 4 — cluster pays, and what "does not factorise" actually costs

Cluster pays shipped measured, as predicted: `lichen-and-lead` at 94.4036%
against 94.20%, `basis: 'measured'`. `analyticRtp` refuses it with a message
naming the reason — a cluster is a connected region of the whole grid and
adjacency crosses columns — so the three refusals now read as one family rather
than three special cases.

Nothing in the measured machinery needed changing. That is the return on
building it once for cascades: the second mechanic reused it, the third reused
it again, and the only new code was an evaluator.

**Two things the evaluator got right only because they were written down first.**

A cell belongs to one cluster _per symbol_, not one overall. A wild substitutes
for several symbols, so it legitimately counts inside a cluster of one and again
inside a cluster of another; the `seen` mask resets per target. Sharing one mask
would have made the answer depend on which symbol happened to be evaluated
first — reproducible, and wrong.

A cluster of pure wilds is not a win. It has no symbol to be a cluster _of_, and
paying it would award the same cells once for every symbol the wild stands in
for. The test for this initially failed, and the _test_ was what was wrong: it
walled the wild block off with regular symbols, which correctly joined the
cluster. Walling it off needed the scatter, which nothing substitutes for.

**One structural change reached outside the mechanic.** The compiled payout
table was indexed `symbol * (cols + 1) + count` everywhere, because every mode
until now counted symbols along reels. A cluster counts _cells_, and a cluster
can be larger than the grid is wide. The stride became a compiled property, and
`PAYTABLE_COUNT_EXCEEDS_REELS` learned that its ceiling is the cell count in
cluster mode. Left alone, a fifteen-cell cluster would have been clamped to a
seven-reel payout: the right shape of number, quietly wrong, and nothing
downstream would have noticed.

**And one near-miss worth recording.** The author's pay-mode selection was a
ternary chain. Adding a fourth arm to it silently fell through to `ways` — the
build failed with a paytable-ceiling error whose real cause was three lines
away. It is a switch now. A chain of ternaries is a place where a new case
disappears without a compiler error.
