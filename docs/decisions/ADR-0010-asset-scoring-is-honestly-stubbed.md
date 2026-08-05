# ADR-0010 — Asset scoring is honestly stubbed, and rasterisation is a native dependency

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S7
- **Deciders:** architect, pipeline-dev

## Decision 1 — `@resvg/resvg-js` for rasterisation

The brief specifies rasterise → trim → alpha check → maxrects packing. Every one
of those is a question about **pixels**: alpha coverage, tight bounds, and
legibility contrast cannot be answered from an SVG source or a file size. So the
pipeline needs a rasteriser, and the repo previously had zero native
dependencies.

`@resvg/resvg-js` ships prebuilt platform binaries and needs no system libraries,
which keeps `pnpm install` a single step. It also exposes the raw pixel buffer
directly, so the validators never round-trip through a PNG decode.

**Rejected:** `sharp` (heavier, libvips, more capability than this needs) and
staying pure-JS by shipping SVG. The last option was tempting — no native dep at
all — but it makes the alpha, trim and spritesheet validators vacuous. A pipeline
whose validators cannot fail is not a pipeline.

### What rasterising immediately caught

The rasteriser does not have Georgia; it falls back to whatever font it carries.
A font-metric estimate of 0.6em per capital was wrong for that fallback (~0.82em)
and pushed "ANKH" from x=0 to x=253 in a 256px tile — clean through the border.

The fix is not a better estimate. Labels now set `textLength` with
`lengthAdjust="spacingAndGlyphs"`, which pins the rendered width regardless of
which fonts the machine has. **Generated output must not depend on the host's
font set**, and the only way to guarantee that is to stop asking the font how
wide it is.

This is the same bug class the S6 baselines caught by eye. It is now caught by
`ASSET_CLIPPED` automatically, on every asset, every run.

## Decision 2 — `AssetScorer` is a stub that says it is a stub

The brief asks for the VLM scoring gate to be "stubbed as an interface with a
threshold pass-through implementation". `ThresholdScorer` returns a fixed score
and declares `isRealJudgement: false`, and the pack manifest carries that flag
into the compliance package. Gate s07 asserts the flag is false, so a pack can
never claim judgement it did not receive.

**Rejected: a heuristic scorer.** Colour-histogram entropy, edge density,
"visual interest" — any of these would produce a plausible number that a reader
would take for an assessment. A metric that correlates with nothing is worse than
an absent one, because it launders an unmade decision into a compliance artefact.
The machine validators already cover the things that *are* mechanically decidable
(empty, clipped, invisible at play size, wrong dimensions, no alpha). What is left
— whether the art is any good — is not decidable here, and the honest move is to
say so in the manifest rather than to invent a proxy.

Real VLM scoring is post-v1: it is a network call, it costs money, and it is
non-deterministic — three properties a gate must not have (constitution #7).
When it lands it goes behind the same config flag as `RunPodAdapter` and stays
out of gates.

## Consequences

- The stub generator is the only generator any gate runs. It is deterministic and
  offline, so validators, packing and the downstream browser gates are exercised
  on every CI run rather than only when someone has an API key.
- Generated packs are **byte-reproducible** and committed. Gate s07 regenerates
  them and fails if the hash moves, so a committed pack can never drift from the
  pipeline that claims to have produced it.
- `packHash` covers the manifest body *and* every file's bytes, so a repack with
  identical metadata but different pixels is a different pack.
- The hand-made SVG fixtures are gone. S5/S6 now run against the pipeline's real
  output, which is what makes the S7 gate's last two steps meaningful.
- The spritesheet is emitted as a **layout** (`symbols.sheet.json`), not a
  composited atlas. The shell loads individual PNGs, and a composited bitmap that
  nothing reads would be a second source of truth to keep in sync. The layout is
  what the packer actually proves; a renderer can consume it when one needs to.
