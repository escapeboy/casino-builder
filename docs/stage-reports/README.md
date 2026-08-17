# Stage reports

One report per stage: what was built, what the gate actually printed, which
decisions were recorded, where the implementation deviates from the brief, and —
the part worth reading — what is still risky.

| stage             | status | headline                                                                     |
| ----------------- | ------ | ---------------------------------------------------------------------------- |
| [s00](s00.md)     | green  | monorepo, gate protocol, headlessness enforced by the compiler               |
| [s01](s01.md)     | green  | 27 semantic rules, each with a negative case pinning its error path          |
| [s02](s02.md)     | green  | 10,000 seeds byte-identical; 80M spins/min on one thread                     |
| [s03](s03.md)     | green  | RTP verified at 3.01σ — after **four** design defects were found and fixed   |
| [s04](s04.md)     | green  | 10⁶-ticket pool, 12 gates, one flipped byte detected                         |
| [s05](s05.md)     | green  | browser event log is an exact retelling of the scenario                      |
| [s06.5](s06.5.md) | green  | RTP computed exactly: 0.46σ from a 500M-round simulation; s03 16 min → 2 min |
| [s06](s06.md)     | green  | 50-case corpus, 8 visual baselines, fault injection lands on disjoint gates  |
| [s07](s07.md)     | green  | generated packs replace fixtures; S5/S6 green on real pipeline output        |
| [s08](s08.md)     | green  | brief → built, tuned, market-split game in ~6 s                              |
| [s09](s09.md)     | green  | 15 briefs, 30 builds, 212/212 gates first attempt, 210.9 s total             |

## Reading them in order

If you only read one thing, read **[s03](s03.md)**. Four of its findings
changed the design, and each is the same species of bug: a check that looked
green while measuring the wrong thing — or a step that could not reach what it
was aiming at.

- ±0.05% at 10⁸ spins is a 0.98σ claim — the gate was a coin flip.
- A cheapest-to-dearest cell swap moves RTP ~20 bps, four times the tolerance,
  so the hill-climb could not physically land inside the band it was aiming at.
- The tuner was optimising its own sampling noise: it converged to 96.521% and
  verified at 96.423%.
- The fine phase only ever took its smallest step, so recovering from a
  deliberate detune needed ~48 moves against a 50-measurement budget. With an
  adaptive stride it takes 8.

None of those are visible from a passing test. They were found by making each
artefact state its own error bar and then reading it.

**[s06](s06.md)** is the same lesson in a different medium. Its fault-injection
table shows visual regression cannot see a payout change, and a consistency
check cannot catch a bad paytable — the event log and the scenario agree with
each other perfectly while being wrong together. The golden corpus is the only
correctness anchor; everything else checks that the parts agree.

Generating the visual baselines also found two rendering bugs (clipped symbol
labels, a banner cutting through the reel frame) that every automated check had
passed. A baseline records what you accept, so both would have been defended
forever by the suite that was supposed to catch them.
