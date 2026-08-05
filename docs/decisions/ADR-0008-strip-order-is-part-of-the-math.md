# ADR-0008 — Strip order is part of the math, not a cosmetic detail

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S3
- **Deciders:** architect, math-dev

## What happened

The tuner produced strips that verified at **96.423%**. Re-running the tuner on
that committed spec, the very first high-precision anchor measured **96.257%** —
a 16.6 bps gap between two 900M-round measurements whose individual standard
errors are 1.7 bps. That is a ~7σ discrepancy, far too large to be sampling
noise, and it was reported in the iteration log as `(no change)`.

## Why

The visible window on a reel is `rows` **consecutive** strip cells. Two strips
with identical symbol *counts* therefore describe different games: the counts
fix each cell's marginal distribution, but the ordering fixes the joint
distribution across the three rows, which is what multi-line and scatter
outcomes depend on.

The tuner's `buildCandidate(tilt)` rebuilt strips from counts via `buildStrip`
for every tilt, including `tilt = 0`. The committed strips had been produced by
the fine phase, which edits individual cells. So "zero tilt" was not the
committed game — it was a re-derived game with the same histogram and a
different arrangement, worth 16.6 bps.

## Decision

1. `buildCandidate(0)` returns the spec's strips **verbatim**. Only a tilt that
   actually changes counts re-derives them. Re-tuning an already-tuned spec now
   starts from the game that was verified, not from a lookalike.
2. Strip diffs report ordering. `describeStripDelta` falls back to
   `(same counts, N cell(s) reordered)` when the histograms match but the arrays
   do not — the reporting gap is what let a 16.6 bps change be logged as
   `(no change)`.
3. `buildStrip` remains fully deterministic (fractional-rank interleave with a
   per-symbol phase offset). Given ordering is load-bearing, a generator whose
   output depended on iteration order or hash seeding would make specs
   irreproducible.

## Consequences

- A `GameSpec` is not interchangeable with its symbol counts. Any future tool
  that "normalises" or "recompresses" strips is changing the game's RTP and must
  re-verify. This is now stated in the spec's own strip documentation.
- The fine phase's cell-level edits are the *only* moves precise enough to hit
  ±5 bps (~0.65 bps each). They are also, for the same reason, the moves most
  easily destroyed by a rebuild — hence rule 1.
- Ordering is an unexploited tuning lever: at ~17 bps of range for a fixed
  histogram, a future tuner could search arrangements as well as counts. Not
  done here; noted because the range is large enough to matter.
