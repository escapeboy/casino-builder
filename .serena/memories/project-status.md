# SlotForge — status, measurements, next steps

As of 2026-08-05. Built from scratch in one session. See `mem:architecture` and
`mem:codebase-conventions`.

## Stages

**S0–S6 built, all gates green. S7–S9 not built.**

| gate | proves | cost |
|---|---|---|
| s00 | install, ci:all, gate convention, no scratch tests | ~10 s |
| s01 | 27 semantic rules, each with a negative case pinning its error path | ~2 s |
| s02 | determinism (10k seeds byte-identical), invariants, headlessness | ~5 s |
| s03 | tuner converges from a detuned start, verified at ≥3σ | **~16 min** |
| s04 | 10⁶-ticket pool, 12 gates, exact replay, tamper detection | ~1 min |
| s05 | event log is an exact retelling of the scenario (Node + browser) | ~40 s |
| s06 | 50-case golden corpus, 8 visual baselines, assets, perf, fault injection | ~2 min |

`pnpm ci:all` = 2.3 s, 172 tests. Not built: S7 asset pipeline, S8 orchestrator
(`slotforge build`), S9 factory validation.

## Measured numbers (dev box: M-series, 14 cores, Node 25.9.0, pnpm 10.33.2)

- Simulator: **431M rounds/min** with 12 workers (target was 2M — 215×);
  80.4M spins/min single-threaded on the fast path.
- `classic-5x3` verified RTP **96.494%** over 946M rounds, ±1.66 bps standard
  error = **3.01σ**. VI 10.00, hit rate 37.88%, feature 1/507, max win 953×.
- Pool: 10⁶ tickets in 13 s, 40 MB, 3,462 balancing replacements, verify 14 s.

## The findings that changed the design

Every one is the same species: **a check that looked green while measuring the
wrong thing.** Full write-ups in `docs/stage-reports/s03.md` and `s06.md`.

1. **±0.05% at 10⁸ spins is a 0.98σ claim** — the gate was a coin flip. Two runs
   on identical strips differed by 10.8 bps. Verification is now *sized from the
   tolerance* (ADR-0006).
2. **A cheapest→dearest cell swap moves RTP ~20 bps** — four times the tolerance,
   so the hill-climb could not land inside the band it aimed at. Fine moves now
   use adjacent-value symbol pairs (~0.65 bps).
3. **The fine phase only ever took its smallest step** — recovering from a
   deliberate detune needed ~48 moves against a 50-measurement budget. Adaptive
   stride (learns each rung's effect) does it in 8.
4. **The tuner was optimising its own noise** — converged 96.521%, verified
   96.423%. Fixed by anchoring the absolute level at high precision and taking
   *steps* from cheap common-random-number runs.
5. **Visual regression cannot see a payout change** (sub-threshold text glyphs),
   and **a consistency check cannot catch a bad paytable** — `verifyEventLog`
   stays clean because log and scenario come from the same corrupted spec. The
   golden corpus is the **only correctness anchor**; everything else checks that
   the parts agree.

## Known gaps / next steps

- **`minimal-3x3` has never been tuned.** Its committed strips are untuned
  placeholders; only `classic-5x3` is at target. S8/S9 must tune every spec.
- **Analytic RTP is the highest-value next build.** Exactly computable for this
  game class (line expectations factorise across independent reels, scatter
  counts convolve, the feature is a finite Markov chain). Removes the noise floor
  and turns the 16-minute s03 into an instant one — which is also the main cost
  blocker for S8/S9, where every build tunes every rtpConfig. Derivation is in
  ADR-0006.
- **Visual baselines are machine-specific** (text rasterisation + GPU). CI on
  another platform needs its own baselines or a text-free render mode.
- `?headlessFast=1` means no gate exercises real-time playback except the perf
  smoke — animation-timing bugs are invisible.
- The wild's paytable entry in `classic-5x3` is **unreachable** (WILD is only on
  reels 2–4, and a run must start on reel 1). Recorded and re-checked as
  `absentBehaviours` in the golden corpus.
