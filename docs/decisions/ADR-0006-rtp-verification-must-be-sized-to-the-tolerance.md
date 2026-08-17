# ADR-0006 — RTP verification is sized from the tolerance, not fixed at 10⁸ spins

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S3
- **Deciders:** architect, math-dev
- **Changes a gate:** yes — `gates/s03.sh`. Written **before** the change, per
  constitution #3.

## The problem

The S3 brief specifies: converge to `target ± 0.05%` at 10⁷ spins per iteration,
then _"final verification at 10⁸ spins in-tolerance"_.

Measured on the tuned `classic-5x3` (volatility index **9.99**, i.e. per-round
standard deviation σ = VI/1.96 = **5.10** in bet units):

| verification spins | 1σ of the RTP estimate | ±0.05% expressed in σ |
| ------------------ | ---------------------- | --------------------- |
| 10⁷                | 16.12 bps              | **0.31σ**             |
| 10⁸                | 5.10 bps               | **0.98σ**             |
| 3×10⁸              | 2.94 bps               | 1.70σ                 |
| 10⁹                | 1.61 bps               | **3.10σ**             |

At 10⁸ spins the tolerance _is_ one standard error. A pass or fail at that size
carries essentially no information about the game's true RTP: two runs with
different seeds on **identical strips** will differ by ~7 bps (σ√2) — more than
the whole tolerance band.

This is not hypothetical. The first full tuner run converged to 96.548% on the
tuning seed at 10⁸ and measured 96.440% on the verification seed at 10⁸ — a
10.8 bps spread, 1.5σ, from strips that never changed. The gate would have been
a coin flip.

There is a second, subtler consequence: the _tuner_ cannot place the true RTP
inside ±5 bps if its own measurements are only accurate to ±5 bps. Verification
size is not just a reporting choice; it bounds what the optimiser can achieve.

## Decision

Verification spins are **derived from the tolerance and the measured volatility**
rather than fixed:

```
requiredSpins(σ, toleranceBps, sigmas = 3) = (sigmas × σ / (toleranceBps / 10000))²
```

clamped to `[10⁸, 10⁹]`. For `classic-5x3` this yields 9.35×10⁸ → 10⁹, at which
±0.05% is a 3.1σ claim. For a low-volatility game (say VI 3) it yields 2×10⁸,
and the gate stays cheap. The tuner uses the same size for its final refinement
steps, because it cannot aim more precisely than it can measure.

The **iteration** budget stays exactly as the brief specifies: coarse search runs
at 10⁷ spins per iteration, within 50 iterations.

## Why not the alternatives

- **Keep 10⁸ and reuse the tuning seed for verification.** Trivially green,
  and meaningless: it verifies that the strips were fitted to that sample. The
  entire point of a separate verification seed is that it is a separate sample.
- **Widen the tolerance to match the evidence** (e.g. ±0.15% at 10⁸). This is
  the honest reading of a 10⁸ measurement, but it weakens the brief's actual
  requirement rather than meeting it.
- **Lower the game's volatility until 10⁸ suffices.** VI would have to fall to
  ~3.3, which makes `classic-5x3` a low-volatility game. Reshaping the product
  so the test passes is the wrong direction of causation.
- **Compute RTP analytically instead of simulating.** This is the _right_ long-
  term answer and it is genuinely tractable for this game class — see below.
  It is a larger build than S3 has room for, and the brief specifies a
  simulation-driven tuner, so it is recorded as follow-up rather than done here.

## Cost

10⁹ rounds at the measured 431M rounds/min is ~2.3 minutes. Gate s03 runs a
coarse phase (~20 s) plus two to three high-precision measurements, landing
around 6-9 minutes. That is the real price of the tolerance the brief asked for;
it was previously being paid in false confidence instead of in wall-clock.

## Follow-up: exact RTP without simulation

The noise floor disappears entirely if RTP is computed rather than sampled, and
for this game class it is computable **exactly**:

- **Line wins** — reels are independent and a payline takes exactly one cell per
  reel, so the expected win on a line depends only on each reel's marginal
  symbol frequencies. `E[total] = Σ_lines E[line]` by linearity, with no
  independence assumption between lines. Direct enumeration is ~10⁵ tuples per
  line; a prefix DP is far less.
- **Scatter pays and feature triggers** — the number of scatters in a reel's
  visible window has an exact distribution obtained by scanning all `L` stop
  positions; reels convolve because stops are independent.
- **Free spins** — expected win per free spin is the same linear computation on
  the feature strips; expected spin count under retriggers is a finite Markov
  chain bounded by `maxTotalSpins`.
- **The max-win cap** is the one term that does not decompose (it needs the full
  win distribution, not its mean). At current settings capping occurred in 0 of
  10⁸ rounds, so an analytic figure would carry a stated "excludes capping"
  caveat and simulation would remain the cross-check.

Recommended for v2: analytic RTP as the tuner's objective, simulation retained
as an independent verifier. That inverts the current cost structure — tuning
becomes instant and exact, and simulation is spent on distribution shape
(volatility, max win, hit rate) where sampling is genuinely the right tool.
