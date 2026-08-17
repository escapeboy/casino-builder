# ADR-0009 — RTP is computed, not sampled

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S6.5 (between S6 and S7)
- **Deciders:** architect, math-dev
- **Supersedes:** the operative part of
  [ADR-0006](ADR-0006-rtp-verification-must-be-sized-to-the-tolerance.md).
  ADR-0006's _analysis_ stands and is why this exists; its remedy is no longer
  needed.
- **Changes a gate:** yes — `gates/s03.sh`, rewritten. Per constitution #3, this
  is written before the change.

## Context

ADR-0006 established that ±0.05% at 10⁸ spins is a **0.98σ** claim for a
volatility-index-10 game, and that stating the tolerance honestly costs ~946M
rounds per verification. That was correct, and it made gate s03 a 16-minute
gate. S8 tunes every `rtpConfig` on every build and S9 does it three times over,
so the simulator's noise floor had become the pipeline's cost floor.

ADR-0006 named the way out and did not take it. This takes it.

## Decision

RTP is **computed exactly** and simulation is demoted to an independent
verifier. The two never share a code path, which is the only reason the
cross-check means anything.

The decomposition (derivation in `docs/design-analytic-rtp.md`):

- **Line wins** — reels are independent and a payline reads exactly one cell per
  reel, so a cell's marginal is that reel's symbol frequency. Conditioning on
  the first cell splits the engine's "best of at most two candidates" rule into
  two closed forms. `O(cols² · symbols)` for the whole grid, because every
  payline has the _same_ expectation.
- **Scatter / total pays** — a reel's window is `rows` consecutive cells, so
  counts within a reel are correlated. Enumerating all `L` stops gives that
  reel's exact count distribution; reels convolve.
- **Free spins** — spins are i.i.d. and the spin count `N` is a stopping time,
  so **Wald's identity** gives `E[Σ w_i] = E[N]·E[w]` exactly, despite `N` and
  the per-spin win being correlated through the scatter count. `E[N]` comes from
  a finite chain bounded by `retrigger.maxTotalSpins`.
- **The max-win cap does not decompose.** It needs the full win distribution,
  not its mean. It is reported as `excludesMaxWinCap: true` and the gate fails if
  the cross-check ever observes a capped round — the omission is only harmless
  while capping never happens.

## Consequences

**Measured.**

|                                            | before                   | after                                       |
| ------------------------------------------ | ------------------------ | ------------------------------------------- |
| tune `classic-5x3` from a −3000 bps detune | ~16 min, 15 measurements | **107 ms**, 55 evaluations                  |
| confirm an already-tuned spec              | ~2.5 min                 | **14 ms**, 1 evaluation                     |
| gate s03                                   | ~16 min                  | ~2 min (dominated by one 5×10⁸ cross-check) |
| convergence precision                      | ~2 bps, noise-limited    | ~1 bps, grid-limited                        |

- **The tolerance became an arithmetic claim.** `±0.05%` no longer needs a sample
  size to be meaningful; it is a property of the strips.
- **`minimal-3x3` is tuned for the first time.** It had been carrying untuned
  placeholder strips since S1 because tuning it was never worth 16 minutes. It
  now sits at 94.0181%, cross-checked at 0.79σ.
- **The simulation tuner was deleted.** Keeping it would have meant either a
  16-minute gate or an untested code path, and it is entirely superseded.
  `simulate()` remains, and is exercised by every gate.
- **Strip length is now the binding constraint, not noise.** A single-cell swap
  is the finest move available, so the achievable RTP grid has a granularity set
  by strip length. `minimal-3x3` went 150 → 450 cells for this reason (the same
  reason `classic-5x3` went 50 → 500). This is a real limit and the tests state
  it: convergence is asserted to within _half the tolerance_, which is what the
  grid can deliver, rather than an arbitrary tighter number.

## Why the cross-check is still there

An exact model of the _wrong engine_ is worth nothing. The cross-check answers
one question — does the analytic model still describe what `runRound` actually
does — and it answers it with a 5×10⁸-round simulation whose error bar is small
enough (~1.6 bps) that a systematic model error cannot hide inside it. At 4M
rounds the error bar is 25 bps and a biased model would pass comfortably; that is
why the fast suite is a smoke test and the slow one is the gate.

Result on `classic-5x3`: analytic **96.5018%** against two independent
high-precision simulations at 96.494% and 96.515%, each ±1.7 bps. The computed
figure sits between them.

## What this does not fix

- Volatility, hit rate, max-win and the win distribution are still measured.
  Only the _mean_ decomposes; the shape does not, and simulation remains the
  right tool for it.
- The approach is specific to this game class (independent reels, left-to-right
  line runs, scatter counts, i.i.d. free spins). A feature with state carried
  between spins — sticky wilds, a progressive multiplier — would break the
  i.i.d. assumption Wald's identity rests on, and would need either an extended
  chain or a return to simulation for that term. The model must be re-derived,
  not merely re-run, when the feature set grows.
