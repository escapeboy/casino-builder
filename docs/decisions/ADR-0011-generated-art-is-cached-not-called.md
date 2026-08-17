# ADR-0011 — Generated art is cached, not called

- **Status:** Accepted
- **Date:** 2026-08-06
- **Stage:** S7 (revisited)
- **Deciders:** architect, pipeline-dev

## Context

The stub generator draws a tile, a tier-derived motif and the symbol's label. It
is deterministic, offline and instant, which is exactly what gates need — and it
is not art. Played back to back, a "sea star" and a "hermit crab" differed only
by the words printed on them, because the shape grammar picks a motif from
`tier`, not from what the symbol _is_.

ADR-0010 deferred a real generator as post-v1 and named `RunPodAdapter` as the
placeholder. This ADR replaces that placeholder with a working one, and settles
the question it left open: how a non-deterministic, paid, network-bound step
lives inside a build system whose whole premise is reproducibility.

## Decision 1 — the cache is the artefact, not the API call

`OpenAiImageGenerator` writes every bitmap it obtains to an art cache keyed by a
hash of the prompt, model and quality. Builds read that cache. The API is called
only for a slot the cache does not have.

The consequence is the point: **art is bought once and committed, and every
build after it is offline and byte-identical.** Verified — rebuilding
`tidepool-run` with `--art cached` and no API key in the environment produced
`packHash e4abd004b652…`, the same hash as the run that generated it.

So the network step is not part of the build. It is a _separate, occasional act_
whose output is checked in, exactly like the committed packs in ADR-0010. A
model that cannot promise the same pixels twice never gets asked twice.

**Rejected: calling the API during the build.** It would make `packHash`
meaningless — the property gate s07 exists to enforce — and put a paid,
rate-limited, occasionally-failing dependency on the critical path of every
build.

## Decision 2 — three art modes, so the boundary is explicit

`--art` takes `stub` (default), `openai` and `cached`. Gates pass nothing, so
gates run the stub; constitution #7 holds unchanged.

`cached` exists to keep the network mode and the reproducible mode apart by
name rather than by whether a cache happens to be warm. A build that says
`cached` **fails** if a slot is missing instead of quietly reaching for the
network, which is what makes "this build touched nothing" a checkable claim
rather than a hope.

`requiresNetwork` is computed from the mode, not fixed on the class, and travels
into the compliance package. A cache-only build reports `false`, because it
touched no network and the manifest answers precisely that question.

**Rejected: a separate `art-cli`.** It would have split art generation from pack
building into two tools that must agree on cache layout and prompt derivation.
One flag on the existing CLI keeps a single derivation of both.

## Decision 3 — bitmaps enter as SVG

The pipeline's interchange type is SVG from generator to rasteriser, and every
validator re-renders from that string. A raster generator wraps its PNG in
`<svg><image href="data:image/png;base64,…"/></svg>`.

This keeps one path through rasterise → validate → pack instead of two, and the
validators apply to model output unchanged — which is how the sparse-symbol
failure below got caught at all. Confirmed that resvg rasterises embedded raster
data before relying on it.

**Rejected: widening `GeneratedAsset` to a union of svg/png.** Every consumer
would grow a branch, and the legibility validator (which re-renders at play size)
would need a second implementation. The cost of wrapping is ~33% base64 overhead
on a cached file, paid once.

## Decision 4 — the prompt is derived from the spec, and states rank and scale

Subject comes from the symbol's **name**, which is the whole reason the art reads
as the thing it depicts. Two further properties had to be stated explicitly,
each because the first attempt got it wrong:

- **Rank.** Left to itself the model gave `Pebble` — the lowest-paying symbol —
  an ornate gold-rimmed treatment, while the wild came back as a plain stone.
  That inverts the hierarchy players read value from, so tier and kind are now
  named in the prompt.
- **Scale.** "Generous margin" produced a set at inconsistent sizes, and a thin
  subject (`Tongs`) covered 17.5% of its tile — under the validator's 20% floor.
  The prompt now gives a fill target and asks for chunky forms.

The prompt being a pure function of the spec is what lets its hash be the cache
key: change the theme description and only the affected slots regenerate.

### The validator caught it, and the validator was right

`ASSET_TOO_SPARSE` failed the build on `Tongs`. The floor exists because a sparse
symbol reads as an empty reel position, and lowering it to accept the art would
have been weakening a gate to pass it. The fix went into the generator, and the
symbol now passes on its own merits.

This is the first time the S7 validators have rejected output from a generator
that was not deliberately faulted. They were written against a stub that could
not really fail them; a real generator proved them load-bearing.

## Decision 5 — the reel frame is opaque, and the validator that said otherwise was wrong

Symbols, the background and the reel frame are model-generated. The control-bar
furniture is not: the logo carries the game's name as lettering and the spin
button must be a clean circle at a known radius, neither of which a diffusion
model can be asked for reliably.

Before generating the frame I added `ASSET_FRAME_BLOCKED`, on the reasoning that
a frame is composited _over_ the reels and so its middle must stay see-through.
It rejected three consecutive generations, each in a different way, and each
rejection sent me back to rewrite the prompt.

The premise was false. `PixiStage` adds the frame at `stage.ts:100` and the grid
at `stage.ts:105`, so the frame renders **behind** the symbols. Its middle is not
a hole; it is the panel the symbols are read against — which is exactly what the
stub frame's semi-transparent inner rectangle had always been doing.

So the validator was removed, the frame is asked for opaque, and its prompt
describes the middle as a dark calm surface rather than an empty one.

**The lesson is about the check, not the art.** A validator encodes an
assumption, and this one encoded an assumption about draw order that five
seconds of reading the stage would have refuted. A check that is wrong does not
fail loudly like broken code — it silently rejects work that was fine, and every
rejection looks like evidence that the generator is at fault.

## Consequences

- Symbols, background and reel frame are model-generated; control-bar furniture
  stays procedural, for the reasons in Decision 5.
- The background prompt asks for a calm, darker centre and detail at the edges,
  because symbols are drawn over it and have to stay readable.
- Art for the three sample games cost roughly **$11** at `high` quality, of
  which about $5 was regeneration after the prompt corrections above. Rebuilds
  from the cache cost nothing.
- The art cache must be committed. Losing it means paying again _and_ getting
  different pixels, since the model is not seeded.
- Gates are unaffected: they run the stub, which stays the CI generator and the
  reason the pipeline is exercised on every run without an API key.
- `OPENAI_API_KEY` is read from the environment only. The key lives in
  1Password (`op://AI Agent/OpenAI API/credential`); nothing in the repo reads
  the vault directly, so CI never needs vault access to build with `cached`.
