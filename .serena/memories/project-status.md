# SlotForge — status

**389 tests / 35 files, `pnpm ci:all` clean.** s09: 15 briefs, 30 market builds,
**212/212 market gates on first attempt, 0 self-healing iterations**. Nine of
ten gates green in a full `run-all`; s06 passes standalone and fails only its
perf smoke at the tail of a full run — see "The one gate that is not
deterministic".

## What the factory can build today

| brief             | type / mechanic                            | RTP      | basis        |
| ----------------- | ------------------------------------------ | -------- | ------------ |
| frost-vault       | reel-slot lines                            | 96.1959% | exact        |
| tidepool-run      | reel-slot, no feature                      | 95.5020% | exact        |
| emberwright       | reel-slot, very-high vol                   | 96.7991% | exact        |
| nightjar-bazaar   | reel-slot ways (243)                       | 96.0019% | exact        |
| kilnwright        | reel-slot **megaways** (6 reels, 2–7 rows) | 96.1003% | exact        |
| foil-and-flame    | instant-win                                | 94.5000% | exact        |
| harbour-ledger    | draw-game keno 80/10/20                    | 92.0000% | exact        |
| verdigris-wheel   | draw-game wheel                            | 94.0000% | exact        |
| marble-orbit      | draw-game roulette (`payoutMode: fixed`)   | 97.2973% | exact        |
| bone-and-salt     | draw-game dice 3d10                        | 93.5000% | exact        |
| parish-hall       | draw-game **bingo** 75/30, 4 patterns      | 90.9975% | exact        |
| salt-and-shoe     | draw-game **baccarat**, 8-deck shoe        | 97.5411% | exact        |
| quarry-and-quartz | reel-slot **+ cascade**                    | ~95.3%   | **measured** |
| tallow-and-tin    | reel-slot **+ hold-and-spin**              | 94.8886% | **measured** |
| lichen-and-lead   | reel-slot **cluster pays**                 | ~94.4%   | **measured** |

Four pay modes · three game types · **six** draw kinds · two certification
bases. s09 demands every one of them, and s06 now **renders** every one of them.

## Levels 1 and 2 are complete, and now they are also _looked at_

Every game type had shipped certified and unrendered. The first gate to
photograph them found six broken: the wheel had no wheel, bingo drew the
caller's board instead of the card, baccarat was six bare digits, roulette was a
9×5 number grid whose "column" bet covered a scattered dozen, megaways hung its
short reels from an oversized frame, and hold-and-spin showed no cell values.
All six fixed. **ADR-0016** is the rule that came out of it; ADR-0013's fourth
addendum records the three spec fields that had to exist for the picture and
never for the maths (`roulette.bets[].pockets`, `bingo.cardCols`,
`DrawRevealStep.hands`).

**ADR-0017**: ten market builds advertised a top prize that could not be won.
Two new checks — `advertised-top-prize-exists` (enumerable game types) and
`pool:advertised-top-prize-reachable` (any pool market).

**Level 3** is ADR-0015, **proposed only** — it touches constitution #1 and
should not be built until that restatement is agreed.

## Art: all fifteen themes are generated, and the gate photographs them

`art-cache/` covers **every** theme (127 PNGs). Ten were generated on
2026-08-07 via `--art openai` for ~$20–25; the six that existed before were
untouched. Builds now use `--art cached` — offline, free, byte-identical — and
`s06`'s fixture step passes `--art cached` too, so what the visual gate
photographs is **what the factory ships**, not a stub that resembles it. A theme
with no cached art now fails s06, which is the correct reading of ADR-0016.

The stub generator is still what `--art stub` (the default) produces and what
the committed `packages/presentation/assets/*` packs hold. It is deterministic
and offline, which is why the fault-injection experiments still use it.

**A symbol name must be depictable.** `marble-orbit`'s colour bet was named
`Red`; the model returned a flat red blob and `ASSET_LOW_CONTRAST` rejected it
at 0.0999 against a 0.10 floor. Renamed to `Red Lozenge` — the thing on the
cloth, not the property of it. This is the only build of the ten that failed.

## The one gate that is not deterministic

`s06` step "assets + performance" asserts a 60 fps median (≤17 ms) in **real
time**. Same code, one machine, five sequence runs and five standalone runs:

| context           | median frame                        | verdict |
| ----------------- | ----------------------------------- | ------- |
| `s06` alone       | ~16 ms (×5)                         | green   |
| tail of `run-all` | 17.2 / 17.6 / 17.8 / 19.2 / 19.7 ms | red     |

Two hypotheses were tested and both failed. Moving the measurement ahead of
s06's own thirteen fixture builds: 19.2 → 19.7 ms. Removing everything this
session added to the classic-5x3 render path (one empty `Graphics`, now attached
only for a hold-and-spin game): 17.2 → 17.6 ms. What is left is accumulated
machine load from s00–s05, and the assertion cannot tell that apart from a slow
renderer.

**The threshold has not been touched** — constitution #3, and it should not be
until someone decides what the test is for. The principled fix is a _relative_
measure — render an empty scene in the same run and require the game scene
within N× of it — which cancels machine speed and is a statement about the
renderer, which is what the test's name claims. That is a design change and
wants an ADR first.

## Open

Nothing else. Both prior open questions are closed: the advertising defect
became ADR-0017 plus two gates, and `format:check` now passes and runs as a
step in s00.

## Traps that have cost time (all still live)

1. **Build before running any CLI** — `dist` is stale otherwise. Cost time
   **five** times this session alone: the orchestrator bundles spec, engine
   _and_ asset-pipeline, so a schema, engine or art change needs
   `pnpm --filter @slotforge/orchestrator build` before the CLI shows it.
2. **No WebGL tab open during gates** — s06 perf fails.
3. **`art-cache/` must stay committed**, and so must
   `packages/presentation/assets/{classic-5x3,minimal-3x3}` — s07 regenerates
   them in place and fails if the hash moves, so any stub-generator change
   means regenerating both packs _and_ the eight canonical baselines.
4. **Stub art needs a mid-luminance `primary`.**
5. **A union imposes itself on artefacts built before it** — fix the boundary.
6. **`rtpBpsOf` truncates to 0.01 bps** — use `rtpBpsPreciseOf` for differences.
7. **A measured brief is _shaped_, not just scaled.**
8. **Sigma must come from the sample**, never a hardcoded volatility index.
9. **The measured tuner clamps its scale at 4×.**
10. **Anything seed-independent must be memoised out of the round loop.**
11. **A brief's declared RTP under `payoutMode: "fixed"` is a claim to be
    checked, not a target.** Roulette and baccarat both had it wrong first.
12. **A measured mechanic cannot certify on a small cross-check sample** —
    ADR-0006 sizes it from the tolerance and prints the number needed (cascade
    wanted 2.7e6). Fixture builds for the visual gate use 4e6 for that reason.
13. **Vitest path filters do not restrict the run** — `pnpm vitest run <path>`
    still executed every file, including `.slow`, whose contention produced
    seven bogus 5-second timeouts that looked like real failures.

## Measured numbers

~110 ms analytic tune (fixed grid) · ~431M rounds/min simulation ·
art ≈ $20–25 for 10 themes / ~99 images, 85–171 s per theme ·
measured build ≈ 8–13s · megaways ≈ 10.6s · cluster ≈ 12.9s · baccarat ≈ 10.9s ·
bingo ≈ 62s at 4e6 spins but **5.2s at 2e5** (the board DP is memoised; the
cross-check is the cost) · s09 ≈ 212s · s06 ≈ 385s (it now builds 13 fixtures) ·
full gates ≈ 700–840s.
