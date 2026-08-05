# SlotForge architecture

A slot game is a **decision** followed by a **retelling**. SlotForge keeps those
two things in separate packages with one serializable contract between them, and
every gate in the repo exists to prove they still agree.

---

## The contract chain

```
                    GameSpec  (validated: structure + 27 semantic rules)
                        │
                        ▼
                  compileGame()            typed arrays, integer indices
                        │
          ┌─────────────┴─────────────┐
          ▼                           ▼
   LiveRngSource                 PoolSource            ← OutcomeSource
   seed → runRound()             ticket → runRound()
          │                           │
          └─────────────┬─────────────┘
                        ▼
                 ┌──────────────┐
                 │ RoundScenario│   versioned · serializable · the whole truth
                 └──────────────┘   steps[] · totals · provenance
                        │
                        ▼
            PresentationDirector          timing + emphasis ONLY
              (DefaultDirector,           seeded from roundId
               deterministic)
                        │
                        ▼
              scenario.presentation        PresentationScript
                        │
                        ▼
                 ScenarioPlayer            walks steps, emits events
                        │
          ┌─────────────┴─────────────┐
          ▼                           ▼
     PixiStage                  PresentationBus.log
   (draws; holds no             (the machine-checkable
    game state)                  retelling)
                                        │
                                        ▼
                              verifyEventLog(log, scenario)
                                  → ContractViolation[]
```

**The one-way rule.** Data flows down. `RoundScenario` is the only thing that
crosses from maths to presentation, and nothing below it may compute an outcome.
`ScenarioPlayer` enforces this by asserting rather than deriving: a script whose
win amounts disagree with the scenario throws `PresentationContractError`
instead of rendering a plausible screen.

### Why `OutcomeSource` is an interface

A market build picks exactly one implementation and tree-shakes the other. Live
RNG and pool play produce the *same* `RoundScenario` shape, differing only in
`provenance`:

```ts
{ mode: 'live-rng'; seed }                              // UKGC
{ mode: 'pool'; poolId; ticketIndex; poolHash }         // US-CLASS2
```

A client can therefore never confuse the two, and every downstream layer —
director, player, stage, event log, contract test — is identical across markets.

---

## Package map

| package | may import | must never | proven by |
|---|---|---|---|
| `spec` | — | anything | layering test |
| `engine-core` | `spec` | pixi, DOM, `node:*`, upward imports | `tsconfig` (`lib: ES2023`, `types: []`), eslint `no-restricted-*`, source scan, gate s02 |
| `math` | `spec`, `engine-core` | pixi, DOM | layering test |
| `presentation` | `spec`, `engine-core` | `math`, `orchestrator` | layering test |
| `asset-pipeline` | `spec` | everything else | layering test |
| `orchestrator` | all of the above | — | — |

`engine-core`'s headlessness is not a convention. It compiles with no `lib.dom`
and no `@types/node`, so `document`, `process` and `Buffer` **do not typecheck**
there. Gate s02 asserts those compiler settings directly, because a relaxed
`tsconfig` would silently re-open the door.

Packages resolve to **TypeScript source**, not `dist` (ADR-0001) — no build step
can go stale, and each package keeps its own `lib`/`types`.

---

## Determinism

One seed fully determines a round. Concretely:

- **RNG**: xoshiro256\*\* on 32-bit halves, state *is* the 64-hex seed format.
  Pinned against a from-the-paper `bigint` reference in the test suite.
- **Consumption pattern**: exactly one `nextBelow(stripLength)` per reel, in
  reel order, once per spin. Nothing else in the engine touches the RNG.
- **Serialization**: gate s02 asserts 10,000 seeds produce byte-identical
  `JSON.stringify`, not merely deep-equal objects — the scenario crosses a JSON
  boundary on its way to a pool file and to the client.
- **Simulation**: rounds are partitioned into a *fixed* 64 shards, so a run on
  4 cores and a run on 14 cores produce the same accumulators.
- **Presentation**: the director is seeded from `roundId`; the browser gate
  loads the same seed twice in independent pages and diffs the scripts.

Strip **order** is part of this: the visible window is `rows` consecutive strip
cells, so two strips with identical symbol counts are different games (measured
at ~17 bps on `classic-5x3`). See ADR-0008.

---

## The market build model

```
brief / spec
     │
     ▼
spec authoring ──► semantic validation (27 rules, localized paths)
     │
     ▼
math ──► tuneAnalytic() per rtpConfig ──► RTP report (exact + cross-check)
     │
     ▼
assets ──► generate ──► validate ──► pack
     │
     ▼
assembly
     │
     ├──────────────┬──────────────┐   market fan-out (parallel)
     ▼              ▼              ▼
   UKGC        US-CLASS2         MT …
 live-rng      pool-backed      live-rng
     │              │              │
     │         generatePool()      │
     │         + 12 pool gates     │
     ▼              ▼              ▼
  games/{id}/{market}/  + compliance package
```

Math is tuned **per `rtpConfig`**, not per market: several markets commonly
share one config, and re-tuning per market would produce different strips for
the same declared return.

---

## Gate map

| gate | proves | cost |
|---|---|---|
| s00 | install, typecheck, lint, test, gate-runner convention | ~10 s |
| s01 | 27 semantic rules, each with a negative case pinning its error path | ~2 s |
| s02 | determinism (10k seeds, byte-identical), round invariants, state machine, headlessness | ~5 s |
| s03 | tuner converges from a detuned start; verification sized so ±0.05% is ≥3σ | ~15-30 min |
| s04 | 10⁶-ticket pool: 12 gates, exact aggregate replay, tamper detection | ~1 min |
| s05 | event log is an exact retelling of the scenario, in Node **and** in a browser | ~40 s |
| s06 | 50-case golden corpus, 8 visual baselines at 0.1%, asset audit, 60 fps smoke, fault injection | ~2 min |
| s07 | generate → validate → pack; S5 and S6 green on the generated pack | ~3 min |
| s08 | `slotforge build` from a spec and from a brief; self-healing in exactly one iteration | ~35 s |
| s09 | 3 distinct briefs, 6 market builds, fully autonomous | ~20 s |

Full suite from clean: **628 s**, all ten green.

Gate protocol (ADR-0002): `gates/sNN.sh` sources `_lib.sh`, wraps work in
`run_step`, and the `ERR` trap names the failing step. Machine-readable failure
detail is emitted by the inner tool as a `SLOTFORGE_FAILURE {json}` line, not
scraped from bash output — bash cannot describe "symbol H1 on reel 3 is missing
from the paytable"; the tool that found it can.

---

## What each gate can see

S6's fault injection makes the division of labour explicit. The two fault
classes land on **disjoint** sets of gates:

| fault | visual | golden corpus | contract |
|---|---|---|---|
| recoloured symbol (pixels, no numbers) | **fails** | passes | passes |
| changed payout (numbers, no pixels) | passes | **fails** | **fails** |

Two consequences worth internalising:

- **Visual regression cannot see a payout change.** A changed amount moves a few
  text glyphs — a few hundred pixels out of 921,600, well under the 0.1%
  threshold. It is not the gate for numeric correctness.
- **A consistency check cannot catch a bad paytable.** `verifyEventLog` stays
  clean under the payout fault, because the event log and the scenario both come
  from the same corrupted spec and agree with each other perfectly while being
  wrong together. The golden corpus is the only correctness *anchor* in the
  system; everything else verifies that the parts agree.

## Where the honest numbers live

Every artefact states its own strength rather than only its verdict:

- **RTP report** carries `standardErrorBps` and `toleranceInSigmas` alongside
  `inTolerance`. A green `inTolerance` at 1σ is noise wearing a rosette; the
  report makes that visible (ADR-0006).
- **Tuner iteration log** records every measurement including rejected ones,
  with the strip delta that produced it — and reports cell *reordering*, not
  just count changes (ADR-0008).
- **Pool manifest** records `generation.replacements`, so "this pool was
  constructed onto its target" is stated, not hidden (ADR-0007).
