# Design — analytic RTP

**Feature:** exact RTP computation, replacing simulation as the tuner's objective.
**Why now:** ADR-0006 established that ±0.05% at 10⁸ spins is a 0.98σ claim, and
sizing verification honestly costs ~16 minutes per game. S8 tunes every
`rtpConfig` on every build and S9 does it three times over, so the simulator's
noise floor is now the pipeline's cost floor. Computing RTP removes both.

---

## What is exactly computable, and what is not

| term                   | exact?  | why                                                                  |
| ---------------------- | ------- | -------------------------------------------------------------------- |
| line wins              | **yes** | reels are independent, and a payline takes exactly one cell per reel |
| scatter / total pays   | **yes** | per-reel window counts enumerate over all stops, then convolve       |
| free-spins expectation | **yes** | Wald's identity over a bounded retrigger chain                       |
| **max-win cap**        | **no**  | needs the full win distribution, not its mean                        |

The cap is the single term that does not decompose. It fired **0 times in 946M
rounds** on `classic-5x3`, so the analytic figure is reported explicitly as
_uncapped_, and the simulator remains the cross-check that the cap's contribution
is negligible. A number that quietly ignored a term would be worse than a slow one.

---

## 1. Line wins

Stops are uniform over the strip, so the cell a payline takes from reel `r` has
marginal `P(s) = count_r(s) / L_r` — independent of which row the line uses, and
independent across reels. `E[total] = Σ_lines E[line]` by linearity, needing no
independence _between_ lines.

The engine's line rule considers at most two candidate symbols, so the
expectation decomposes by conditioning on the first cell:

**Case A — first cell is not wild** (and not a scatter, which pays no line).
The only candidate is that symbol `t`. With
`m_i(t) = P(cell i matches t) = Σ_s matchMask[s][t] · p_i(s)`:

```
P(run = k) = (Π_{i=1..k-1} m_i(t)) · (1 − m_k(t))      k < cols
P(run = cols) = Π_{i=1..cols-1} m_i(t)
E = Σ_k P(run = k) · payout(t, k)
```

**Case B — first cell is wild.** Condition on `j`, the index of the first
non-wild cell, and on the symbol `t` there:

- all cells wild → `payout(W, cols)`
- `t` is a scatter, or `W` does not substitute `t` → `payout(W, j)`
- otherwise → `max(payout(W, j), payout(t, k_t))`, where `k_t` continues past `j`

This mirrors `evaluateLines` exactly, including that a wild run breaks at the
first non-wild cell. Cost: `O(cols² · symbols)` per line.

**Rejected:** enumerating all `symbols^cols` tuples. It is 100k per line here and
obviously correct, but 15 symbols on 6 reels is 11M per line — the approach would
have quietly stopped scaling right when S9 introduces a differently-shaped game.

## 2. Scatter and total pays

A reel's visible window is `rows` **consecutive** cells, so counts within a reel
are correlated and cannot be treated as independent draws. They are still exact:
scan all `L_r` stops, count scatters in each window, and you have that reel's
count distribution outright. Reels are independent, so convolve across reels for
the grid-wide distribution. `E = Σ_k P(count = k) · payoutAtOrBelow(k) · totalBet`.

The same distribution gives the feature trigger probabilities.

## 3. Free spins

Let `w` = expected win of one free spin (line + scatter on the feature strips,
times the feature multiplier) and `q_k` = P(scatter count = k) on those strips.

Spins are i.i.d., and `N` — the number played — is a **stopping time**: whether
the feature continues after spin `i` depends only on spins `1..i`. Wald's identity
therefore gives `E[Σ_{i≤N} w_i] = E[N] · w` **exactly**, even though `N` and the
per-spin win are correlated through the scatter count. This is the one step where
the obvious objection ("more scatters means both more spins and more scatter pay")
turns out not to matter.

`E[N]` comes from a finite chain over `(remaining, awarded)`, bounded by
`retrigger.maxTotalSpins`:

```
f(0, a) = 0
f(r, a) = 1 + Σ_k q_k · f(r − 1 + g, a + g),   g = min(award_k, maxTotal − a)
```

~10⁴ states. Instant.

---

## Test plan

| #   | check                                                                         | why it would catch a real bug                        |
| --- | ----------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | analytic vs simulated RTP on `classic-5x3` agrees within 3σ of the simulation | the headline claim                                   |
| 2   | agreement holds on `minimal-3x3` (3×3, no feature)                            | exercises the no-feature path                        |
| 3   | agreement holds on a ways-mode spec                                           | ways is implemented but no example ships it          |
| 4   | line-only game (scatters stripped) matches a brute-force tuple enumeration    | isolates the line decomposition from everything else |
| 5   | scatter count distribution sums to 1 and matches an empirical histogram       | catches a convolution error                          |
| 6   | `E[N]` matches the simulator's measured spins-per-trigger                     | catches a Wald or chain-bounds error                 |
| 7   | a spec whose cap actually binds reports `capExcluded` and diverges            | the known limitation must be visible, not silent     |
| 8   | analytic RTP is a pure function — same spec, same answer, no seeds            | it replaces a sampler; it must not smuggle one in    |

Acceptance: tests 1–3 within 3σ, 4–6 exact, and the tuner reaching ±5 bps in
**seconds** on the s03 gate.

## Consequences

- `tuneRtp` gains an analytic objective; simulation becomes the independent
  verifier rather than the search signal. The two never share a code path, which
  is what makes the cross-check meaningful.
- Gate s03 collapses from ~16 min to seconds, unblocking S8/S9's cost problem.
- The tolerance stops being a statistical claim and becomes an arithmetic one.
