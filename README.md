# SlotForge

A factory for slot games: a spec goes in, a certifiable, playable PixiJS game
comes out — and every claim along the way is checked by a script that exits
non-zero when it is wrong.

The premise is not that a model can write a slot game. It is that **the parts
worth trusting are the ones a machine can re-check**: one seed fully determines
a round, the maths and the rendering are separated by a serializable contract,
and a test asserts the rendered event log is an exact retelling of the decided
outcome.

---

## Status

**All ten stages are built and every gate is green.**

| stage                   | what it is                                                            | gate              |
| ----------------------- | --------------------------------------------------------------------- | ----------------- |
| S0 Scaffold             | pnpm monorepo, TS strict, gate protocol                               | ✅ `gates/s00.sh` |
| S1 GameSpec             | schema + 27 semantic rules                                            | ✅ `gates/s01.sh` |
| S2 Engine core          | RNG, evaluation, state machine, `RoundScenario`                       | ✅ `gates/s02.sh` |
| S3 Simulator + tuner    | 431M rounds/min; RTP **computed exactly**, simulation as verifier     | ✅ `gates/s03.sh` |
| S4 Pools                | 10⁶-ticket pools, 12 integrity gates                                  | ✅ `gates/s04.sh` |
| S5 Presentation         | PixiJS shell, event-log contract test in a browser                    | ✅ `gates/s05.sh` |
| S6.5 Analytic RTP       | RTP computed exactly, not sampled — 0.46σ vs a 500M-round simulation  | ✅ `gates/s03.sh` |
| S6 Verification harness | 50-case golden corpus, visual regression, perf smoke, fault injection | ✅ `gates/s06.sh` |
| S7 Asset pipeline       | procedural generator, pixel validators, maxrects packer               | ✅ `gates/s07.sh` |
| S8 Orchestrator         | `slotforge build`, market fan-out, self-healing                       | ✅ `gates/s08.sh` |
| S9 Factory validation   | 15 briefs × 2 markets, every game type/draw kind/pay mode, autonomous | ✅ `gates/s09.sh` |

`README` claims nothing a gate does not check. See
[`docs/stage-reports/`](docs/stage-reports/) for what each stage actually
measured, including its open risks.

### What the factory builds today

Three game types, four pay modes, six draw kinds, two certification bases —
`gates/s09.sh` requires every one of them to appear across the brief set, not
merely to be implemented:

| game type     | mechanic / draw kind covered                                             | certification                          |
| ------------- | ------------------------------------------------------------------------ | -------------------------------------- |
| `reel-slot`   | `lines`, `ways`, `megaways`, `cluster` pay modes; cascade, hold-and-spin | exact (analytic) or measured (sampled) |
| `instant-win` | scratch-card style, no reels                                             | exact                                  |
| `draw-game`   | `keno`, `wheel`, `roulette`, `dice`, `bingo`, `baccarat`                 | exact                                  |

Fifteen briefs in [`briefs/`](briefs/) exercise every cell of that table —
grids from 3×4 to a variable-row megaways set, volatility from low to
very-high, RTP targets from 90.998% to 97.541%. See
[`docs/stage-reports/s09.md`](docs/stage-reports/s09.md) for the full
per-brief table and [`docs/decisions/`](docs/decisions/) (ADR-0012–0017) for
why the discriminators are shaped the way they are.

---

## Quickstart

```bash
pnpm install
pnpm ci:all          # typecheck + lint + test across every package
./gates/run-all.sh   # every gate, in order, stopping at the first red one
```

Run a single gate:

```bash
./gates/run-all.sh s02
```

### Brief to playable game, one command

```bash
pnpm --filter @slotforge/math build
pnpm --filter @slotforge/asset-pipeline build
pnpm --filter @slotforge/orchestrator build
node packages/orchestrator/dist/cli.mjs build --brief briefs/frost-vault.md --out games
```

Authors the spec, tunes every RTP config, generates and validates the art, fans
out across markets (generating a pool where a market needs one) and writes a
compliance package. ~6 seconds.

### Play a round in a browser

```bash
pnpm --filter @slotforge/presentation dev
# http://127.0.0.1:5178/?seed=<64-hex-or-any-label>
```

Query parameters: `?seed=`, `?scenario=<base64 RoundScenario>`, `?config=`,
`?pack=`, `?autoplay=0`, `?headlessFast=1`. The page exposes
`window.__slotforge` — `{ready, done, error, scenario, eventLog, replay()}` —
which is the only surface the Playwright gate uses.

### Tune a game's RTP

```bash
pnpm --filter @slotforge/math build
node packages/math/dist/tune-cli.mjs \
  --spec examples/classic-5x3.json --config standard-9650 \
  --write --out rtp-report.json
```

Converges in milliseconds — RTP is computed, not sampled (ADR-0009) — then runs
one independent simulation as a cross-check and emits a schema-validated
compliance report stating the sigma distance between the two.

### Generate and verify an outcome pool

```bash
node packages/math/dist/pool-cli.mjs generate \
  --spec examples/classic-5x3.json --pool-id demo --count 1000000 --out tmp/pools
node packages/math/dist/pool-cli.mjs verify \
  --spec examples/classic-5x3.json --manifest tmp/pools/demo.manifest.json
```

---

## Layout

```
packages/
  spec/            GameSpec schema + semantic validation (the contract)
  engine-core/     headless: RNG, evaluation, state machine, RoundScenario
  math/            simulator, RTP tuner, pool generator + pool gates
  presentation/    PixiJS player, director, event bus, Vite shell, fixtures
  asset-pipeline/  generator, rasteriser, validators, spritesheet packer
  orchestrator/    brief parsing, spec authoring, market fan-out, self-healing
e2e/               Playwright browser gates, golden corpus, visual baselines
gates/             s00 … s09, run-all.sh
docs/              architecture.md, decisions/ (17 ADRs), stage-reports/
briefs/            15 briefs spanning reel-slot, instant-win and draw-game
examples/          classic-5x3.json, minimal-3x3.json, plus one raw spec
                   per draw kind (keno, roulette, dice, bingo, ...)
tools/             fault injection used by the S6 gate
```

Start with [`docs/architecture.md`](docs/architecture.md) for the contract
diagram and the gate map.

---

## The rules this repo is built to

1. **Determinism everywhere.** One seed → reel stops → evaluation → event
   sequence. Same seed, byte-identical output.
2. **Headless-first.** `engine-core` compiles with no DOM and no Node types, so
   platform leakage does not typecheck.
3. **Gates are executable.** Exit 0 or it did not pass. A gate is never weakened
   to make it pass; when one is genuinely wrong, an ADR is written _first_
   (see [ADR-0006](docs/decisions/ADR-0006-rtp-verification-must-be-sized-to-the-tolerance.md)).
4. **Scenario is the contract.** Clients replay; they never compute outcomes.
5. **Presentation cannot lie.** `verifyEventLog` is the machine replacement for
   "does the game look right".
6. **Money is integers.** Minor units for cash, basis points for RTP, coin
   multipliers for paytables — no float touches a pass/fail path.

The most useful thing in this repo is probably
[`docs/decisions/`](docs/decisions/): several of those seventeen ADRs exist
because a gate was measuring noise, a hill-climb could not fit inside its own
tolerance, or a "no change" diff was hiding a 17 bps change in the game — and
two more (ADR-0016, ADR-0017) exist because ten green gates and 386 passing
tests still shipped six game types that rendered wrong and ten market builds
advertising a prize nobody could win. A gate that checks a number is not the
same claim as a gate that has looked at the result.
