# SlotForge — conventions and operational traps

## Running things

```bash
pnpm build                      # REQUIRED before any CLI; workers load from dist
pnpm --filter @slotforge/orchestrator build   # after ANY spec/engine/art change
pnpm typecheck && pnpm lint && pnpm test
./gates/run-all.sh              # ~700-840s, ten gates
```

The second line is the one that bites. `dist/cli.mjs` bundles spec, engine-core
**and** asset-pipeline, so a schema field, an engine rule or a change to the stub
art is invisible to the CLI until it is rebuilt — and the symptom is a build that
succeeds while producing the old thing. Cost time five separate times in one
session: `cardCols` rejected as an unknown key, and symbol art that would not
change no matter how many times the game was rebuilt.

`pnpm format:check` now passes and **runs as a step in s00**. It never had until
2026-08-07: 138 files out of style because the script shipped and nothing called
it. Running `pnpm format` moved no spec or pack hash — both are computed from
canonicalised content, not file bytes — so it was safe, but that was verified
before running it, not assumed. `dist-shell` is in `.prettierignore`; build
output is not source.

Art generation needs the key from 1Password — never hardcode it:

```bash
OPENAI_API_KEY="$(op read 'op://AI Agent/OpenAI API/credential')" \
  node packages/orchestrator/dist/cli.mjs build --brief briefs/X.md \
  --out games --art openai --art-cache art-cache
```

`--art cached` is the default for rebuilds: offline, free, byte-identical.
**The `art-cache/` directory must be committed** — losing it means paying again
_and_ getting different pixels, because the model is not seeded.

Regeneration flags: `SLOTFORGE_UPDATE_VISUAL=1`, `SLOTFORGE_UPDATE_GOLDEN=1`.
Always review what regenerated — enshrining a rendering bug in a baseline has
happened here.

## Hard rules

- Money is integer minor units; `bigint` for simulation accumulators and for
  every outcome-space count. RTP in basis points, never floats for comparisons.
- `@resvg/resvg-js` must stay **external** in any bundle that pulls in
  asset-pipeline — it dynamically requires a `.node` binary.
- The orchestrator parses `--spec` **structurally only**. Validating
  semantically at load meant the self-healing loop never saw the failures it
  exists for.
- Never weaken a gate to pass it. The one documented exception is in ADR-0012:
  s09's distinct-volatility check became _unsatisfiable_ at five briefs against
  a four-value enum, and was replaced by a coverage check. Unsatisfiable ≠ strict.

## Design rules learned the hard way

**Don't keep an unexercised path.** `ways` sat implemented in the engine, the
analytic RTP and the paytable for months while every brief was `lines` — and the
presentation highlighted _nothing at all_ for a ways win. s09 now asserts all
four pay modes, all three game types, all six draw kinds, and both measured
mechanics.

**"Allowed" is not "exercised".** `feature -> feature` was added so a round could
carry hold-and-spin _and_ free spins. At the shipping thresholds the two co-occur
about once in fifteen thousand rounds, and 40,000 found none — legal and never
taken. The test now lowers both thresholds so the handover actually happens.

**A validator encodes an assumption; check the assumption.** `ASSET_FRAME_BLOCKED`
assumed the reel frame composites _over_ the grid. It renders _behind_ it. The
check rejected three good frames before anyone read five lines of the stage. A
wrong check does not fail loudly — it silently rejects good work.

**An exact figure that is exactly wrong needs an _external_ check.** No internal
test catches a mis-transcribed baccarat third-card rule: every branch produces a
legal-looking game and only the aggregate moves. The published eight-deck
figures (banker 45.8597 / player 44.6247 / tie 9.5156) were written _before_ the
enumerator and are what made it safe to write at all.

**Precision irrelevant to a value can be decisive for a difference.** `rtpBpsOf`
truncates to a 0.01 bps grain; two independent 8e6-round samples then agreed to
0.0044 bps and the package printed `deltaBps: 0`, which reads as a no-op check.
Use `rtpBpsPreciseOf` whenever two figures are compared.

**Suspect correlated seeds before believing a coincidence — then check.** That
same zero looked like two "independent" samples sharing a stream. It wasn't: the
pair differs by 10 bps at 2e5 rounds and 15 bps at 2e6.

**Sigma must come from the sample.** A cross-check with a hardcoded volatility
index called a 1.5σ agreement a 378 bps failure.

**Mutation order is not a design decision.** `cascadeChain` overwrites
`result.triggerCount`; read afterwards, free spins would trigger on the last
cascade's grid instead of the spin's. Both are defensible — deciding it by line
order is not.

**A tuner must move every surface that pays.** Scaling only the paytable would
have been a silent no-op for a hold-and-spin game, which pays from its value
ladder. Any new paying surface goes into `withScaledPayouts` at the same time it
goes into the engine.

**Pick the algorithm for the shape of the problem.** Return is near-proportional
to the payout scale, so a fixed-point step converges in 2–4 probes; the bisection
it replaced spent 12 and stopped 55 bps out — then reported `ok: true` because 55
was inside a 60 bps tolerance. Likewise the two conditional board samplers:
bingo needs a DP (rare pattern), baccarat needs only rejection (rarest result is
1 in 10.5). Neither is house style.

**Memoise anything seed-independent out of the round loop.** The bingo board DP
depends only on the draw and the outcome; rebuilt per round it cost 142s on a
2M-round cross-check, and 60s cached.

**A chain of ternaries is where the compiler stops helping.** A fourth pay mode
fell silently through to `ways` in the author, and the build failed with a
paytable-ceiling error whose real cause was three lines away. Switches with
`assertNever`.

**Compiled strides beat hardcoded shapes.** `payouts` was indexed `cols + 1`
everywhere until cluster pays counted _cells_ — a 15-cell cluster would have been
clamped to a 7-reel payout. Right shape of number, quietly wrong.

**A discriminated union is enforced against artefacts made before it existed.**
Fix the boundary (`withGameType`, `parseBrief`'s default), not the stale files.

**Derive test expectations from the fixture.** A hardcoded
`art.assetSlots[12].id` went stale the moment the example grew a slot.

**A stub must declare it is a stub.** `AssetScorer.isRealJudgement: false`
travels into the compliance package.

## Writing a brief that will actually build

- **`primary` must be mid-luminance.** A `high`-tier stub symbol fills with
  `primary` and strokes with `text`; a pale primary fails `ASSET_LOW_CONTRAST`.
- **Check the resolution floor before choosing a tolerance.** A draw game cannot
  be tuned finer than one payout step on its rarest paying outcome; 2d6 moves
  278 bps per whole step, so it is unbuildable at 5 bps (hence 3d10).
- **Under `payoutMode: "fixed"` the declared RTP is a _claim_, not a target.**
  The factory computes the real figure and refuses the build if they disagree.
  Both roulette and baccarat had it wrong on the first attempt.
- **A measured brief is _shaped_, not just scaled.** Scaled integer coins set the
  lattice, and declaring bigger payouts does **not** help (the solved scale
  shrinks to match). Lines and trigger rarity are the levers.
- **A measured tolerance is a statement about the sample.** `quarry-and-quartz`,
  `tallow-and-tin` and `lichen-and-lead` all use 60 bps and all say why.
- **When the tuner stalls, move the target, not the tolerance.** `kilnwright`
  missed 96.30% by 9–13 bps across five strip lengths with no monotone trend —
  a search limit, not a grid limit — and converges to a hundredth of a basis
  point at 96.10%.
- **Order patterns by difficulty, not by headline.** Four corners is four cells
  against a row's five, so it is the _easiest_ pattern on a bingo card;
  declaring it best made every row win pay the consolation.
  `DRAW_BINGO_PRECEDENCE_INVERTED` caught it on the first build.

- **`maxWinCapDisplay` is a prize, not the cap.** It goes on the marketing, and
  until ADR-0017 nothing checked it: ten builds advertised a win that could not
  happen. Declare a figure the game can actually pay — for a pool market, one
  the _pool_ holds, which is usually far below the live-RNG figure and should be.

## The rule that came out of shipping six unrendered game types

**A number being right does not make the picture right, and only one gate looks
at pixels.** Every draw kind and pay mode shipped certified and never rendered;
six of them were broken. Concretely, when adding a game type:

- Add a case to `e2e/game-type-visual.spec.ts` — the parity test reads the kinds
  off the Zod schema, so a new one fails the gate until it has a baseline.
- **Pin a seed that exercises the mechanic**, not just the game. The first
  hold-and-spin baseline was a plain losing spin; the feature triggers once in
  ~240 rounds, so the case covered nothing. A green baseline about nothing is
  the same failure one level down.
- Ask what the _engine_ knows that the view would otherwise have to re-derive.
  Baccarat's fifth card belongs to whichever hand the rules told to draw; a view
  splitting that row itself is re-running the game to decide what it is looking
  at. The step carries `hands`, and the contract checks it.
- **Do not let the maths decide the spec's shape.** `covers: 12` is enough for
  the return and produced a "Column" bet covering a different scattered dozen
  every spin. `pockets: [...]` cost nothing and moved the RTP by zero.

## Test placement

Underscore-prefixed test files (`_foo.test.ts`) are scratch and s00 fails if any
survive. Slow tests go in `vitest.slow.config.ts`.
