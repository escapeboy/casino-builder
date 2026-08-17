# Parish Hall

Trestle tables, a tea urn, and a caller with a wire cage. Twenty-five squares on
paper, thirty balls out of seventy-five, and three ways to be finished.

**Target player.** Someone who wants the wait. Nothing happens for twenty-odd
calls and then either it does or it does not — the shape of a bingo game is a
long flat line with a cliff at the end of it, and that is the appeal rather than
a fault to be designed around.

**Volatility.** High. The centre cross is one game in a few thousand; a row is
about one in a hundred and twenty; four corners is the consolation.

**The order took a correction.** The first draft ran four corners first, as the
headline. It is four cells against a row's five, so it is the _easiest_ pattern
on the card and completing a row almost always completes it too — declaring it
best would have made every row win pay the consolation instead. The semantic
rule caught it as an inverted precedence before the build ever ran.

**RTP.** 91.00%, **computed exactly**.

Bingo looks like it should need simulation and does not. Only the cells a
pattern uses affect the outcome, so the probabilities depend on pattern _sizes
and overlaps_ — never on which numbers the card holds — and the return is
inclusion–exclusion over pattern subsets, in exact integers.

**Declaration order is precedence.** The first pattern completed is the one that
pays, so this list runs best-first and a later pattern paying more would be
money the player can complete and never receive. A semantic rule refuses that.

**The board is the hard part, not the maths.** The outcome is drawn first, so
the card and the calls have to be constructed to show _that_ pattern and no
better one — which is a sampling problem conditioned on a rare event, not a
matter of dealing balls until something happens. A dynamic program over
`cell × surviving-patterns × calls-spent` gives every valid board its correct
weight, and a thirty-thousand-round audit checks that the board on screen always
completes exactly what the round paid for.

---

```json
{
  "gameType": "draw-game",
  "id": "parish-hall",
  "name": "Parish Hall",
  "draw": {
    "kind": "bingo",
    "population": 75,
    "calls": 30,
    "cardSize": 25,
    "cardCols": 5,
    "patterns": [
      {
        "id": "centre-cross",
        "label": "Centre Cross",
        "cells": [2, 7, 10, 11, 12, 13, 14, 17, 22]
      },
      { "id": "middle-row", "label": "Middle Row", "cells": [10, 11, 12, 13, 14] },
      { "id": "top-row", "label": "Top Row", "cells": [0, 1, 2, 3, 4] },
      { "id": "four-corners", "label": "Four Corners", "cells": [0, 4, 20, 24] }
    ]
  },
  "bet": { "betPerUnit": 100 },
  "math": {
    "rtpConfigId": "standard-9100",
    "targetRtpBps": 9100,
    "toleranceBps": 5,
    "volatility": "high",
    "maxWinCapX": 2000,
    "payoutStep": 1,
    "payoutMode": "solved"
  },
  "symbols": [
    { "id": "BALL", "name": "Called Ball", "tier": "high" },
    { "id": "CELL", "name": "Card Square", "tier": "low" }
  ],
  "payoutShape": [
    { "outcomeId": "centre-cross", "relative": 4000 },
    { "outcomeId": "middle-row", "relative": 120 },
    { "outcomeId": "top-row", "relative": 90 },
    { "outcomeId": "four-corners", "relative": 40 }
  ],
  "art": {
    "themeId": "parish-hall",
    "description": "A church hall on a wet evening: trestle tables, a tea urn steaming, paper cards under overhead strip lights.",
    "palette": {
      "background": "#171a1e",
      "primary": "#9a8756",
      "secondary": "#2f3339",
      "accent": "#a4503c",
      "text": "#f1efe8"
    },
    "shapeGrammar": { "low": "card-pip", "high": "artifact" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9100",
      "presentation": { "director": "default", "maxWinCapDisplay": 1200 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "pool", "poolSize": 50000 },
      "rtpConfig": "standard-9100",
      "presentation": { "director": "default", "maxWinCapDisplay": 1200 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
