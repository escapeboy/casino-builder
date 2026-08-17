# ADR-0016 — A game type is not covered until a gate has looked at it

**Status.** Accepted.
**Extends ADR-0010 (asset scoring is honestly stubbed).**

## Context

By the end of the game-type series the factory built four pay modes, six draw
kinds, instant-win cards, cascades and hold-and-spin. Every one of them was
certified, gated and released. Ten gates were green, 386 tests passed, and
`s09` reported 30 market builds at a 100% first-attempt gate pass rate.

Then someone opened one.

The wheel had no wheel on it — seven symbols floating on an invisible circle,
the bottom two sliced off under the meter bar, and a class comment promising a
pointer that `grep` could not find anywhere in the package. Looking at the rest
took an afternoon and found:

| game type     | what was on screen                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| wheel         | no rim, no wedges, no hub, no pointer; two segments under the bar                                     |
| bingo         | the seventy-five-ball caller's board — the card, and every pattern that pays, invisible               |
| baccarat      | six bare digits in a row, no hands, no totals                                                         |
| roulette      | a 9×5 grid of numbers; a "column" bet covering a scattered dozen                                      |
| megaways      | short reels hanging from the top of a frame sized for the tallest, using 460 of 1200 available pixels |
| hold-and-spin | a screen of locked symbols and a total, with none of the values that make it up                       |

`e2e/visual-regression.spec.ts` had eight baselines and had been green
throughout. Every one of them is the _same reel slot_: the suite loads
`/?seed=…` with no `game=` parameter, so it photographs the shell's default
spec and has never photographed anything else.

## Decision

**A game type, pay mode, draw kind or mechanic is not covered until a gate has
rendered it.** `e2e/game-type-visual.spec.ts` holds one baseline per kind,
captured from real factory output under `games/`, and `s06` builds those
fixtures before it runs.

The parity check is the load-bearing part:

```ts
const drawKinds = DrawSchema.options.map((o) => o.shape.kind.value);
const payModes = PayModeSchema.options.map((o) => o.shape.kind.value);
expect(
  [...drawKinds, ...payModes, 'instant-win', 'cascade', 'hold-and-spin'].filter(
    (k) => !covered.has(k),
  ),
).toEqual([]);
```

It reads the kinds **off the schema**, not off a list kept by hand. A seventh
draw kind fails this gate the moment it is declared — which is the failure that
did not happen the first six times.

## Why the maths gates could never have caught this

Not one of the six defects is a number. The certified return is computed from
the outcome distribution and never looks at the board; the presentation contract
checks that the event log matches the scenario, and a wheel with no wheel drawn
emits a perfectly honest log. `s06`'s own fault-injection experiment already
recorded the shape of the gap and nobody read it as a warning:

> texture fault (pixels, no numbers) → visual fails; golden + contract pass

That is a statement that **pixels have exactly one gate**, and it was pointed at
one game.

## What this cost, and what it did not

Rendering the fixtures needs them built, so `s06` gained a build step: 13 games,
about 80 seconds, at a cross-check sample sized only to let the three measured
mechanics certify at all. Their maths is `s08` and `s09`'s business; these
builds exist to be photographed.

It did not cost baseline churn on the existing suite. Making the megaways board
fill a window rather than a grid was written so that on a board whose reels are
all one height the expression reduces to `min(widthFit, heightFit, CELL_MAX)` —
exactly what it was — and all eight canonical-state baselines passed unchanged
afterwards. That equality is the check that a layout rewrite touched only the
case it was for.

## Rejected — asserting on the DOM or the scene graph instead of pixels

Cheaper and would have caught none of these. A wheel of seven correctly
constructed sprites at correctly computed positions passes every structural
assertion anyone would think to write; it is only _looking_ at it that reveals
there is no wheel. The defects here are compositional, and a pixel is the only
representation in which composition exists.

## Rejected — one baseline per game rather than per kind

Fifteen briefs, thirteen kinds, and the mapping is not one to one. Keyed by
_kind_ the parity check can be derived from the schema; keyed by _game_ it is a
list somebody maintains, which is the failure mode this ADR exists to close.

## The one that got away

Hold-and-spin triggers about once in 240 rounds, so the first baseline for it
was an ordinary losing spin: the case covered the game and never once the
mechanic. It is pinned to `hold-47` now, a seed whose first round triggers. A
baseline can be present, green, and about nothing — which is the same failure as
the eight identical reel-slot frames, one level down.
