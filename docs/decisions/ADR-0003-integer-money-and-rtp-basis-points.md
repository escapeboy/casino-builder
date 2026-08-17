# ADR-0003 — Money in minor units, RTP in basis points, payouts as coin multipliers

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S1
- **Deciders:** architect, math-dev

## Context

Constitution #8 forbids floats for money. That is easy to say and easy to
violate accidentally: a paytable that stores "0.5× the bet" is a float, and an
RTP target of `96.5` compared against a simulated `96.49999999999999` is a gate
that fails for no reason — or worse, passes for no reason.

Three quantities needed a representation decision: bets/wins, paytable entries,
and RTP targets/tolerances.

## Decision

**Bets and wins: integer minor units.** `bet.betPerUnit` is minor units (cents).
`totalBetMinor(spec) = betPerUnit × betUnits`, where `betUnits` is
`lines.length` for lines mode and `payMode.betUnits` for ways mode. Every win in
`RoundScenario.totals` is an integer in the same unit.

**Paytable entries: integer coin multipliers, not money.** A payout of `1000`
for five `H1` means 1000 × the _per-unit_ bet. `paysOn: 'line' | 'total'`
selects the base: line pays multiply `betPerUnit`, scatter pays multiply the
whole bet. Both operands are integers, so every product is exact — no rounding
rule is needed anywhere in evaluation, which also removes a whole class of
"presentation shows a different number than math computed" bugs.

**RTP: integer basis points of 1%.** `targetRtpBps: 9650` is 96.50%.
`toleranceBps: 5` is ±0.05% — exactly the S3 gate tolerance, expressed as an
integer comparison rather than a float epsilon. Simulated RTP is compared as
`|actualBps − targetBps| ≤ toleranceBps` where `actualBps` is computed once from
`bigint` accumulators (`totalWin × 10000n / totalBet`).

## Consequences

- The S3 convergence gate is an exact integer predicate. There is no float
  epsilon anywhere in the pass/fail path.
- Specs are slightly less readable (`9650` vs `96.5%`). Mitigated by the field
  name carrying the unit (`targetRtpBps`) and by a `MAX_WIN_CAP_BELOW_TOP_PAY`
  semantic rule that catches the most likely unit confusion (a cap authored in
  coins instead of ×total-bet).
- `maxWinCapX` is a multiple of the **total** bet, matching how regulators and
  marketing both quote win caps ("5000× max win").
- Currency formatting is a presentation concern only; `bet.currencyMinorDigits`
  is carried in the spec for display and is never used in arithmetic.
