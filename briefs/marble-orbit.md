# Marble Orbit

A single-zero wheel in a lacquered pit: thirty-seven pockets, one ivory marble,
three bets on the cloth.

**Target player.** Someone who already knows the game. There is nothing to
explain and nothing to learn — the appeal is that the odds are visible on the
table and have not changed in two hundred years.

**Volatility.** Medium, and it is the _bet_ that sets it rather than the game.
A straight-up number and an even-money bet have the identical house edge on this
wheel; they differ only in how the same return is distributed.

**A symbol name has to be depictable.** The colour bet was called `Red` and the
generator returned exactly that — a flat red blob, rejected by
`ASSET_LOW_CONTRAST` at 0.0999 against a 0.10 floor. It is the red _lozenge_ on
the cloth, and saying so is the difference between a symbol and a swatch.

**The bets name their pockets.** Seventeen straight up, the eighteen reds, and
the first column — `1, 4, 7 … 34`. They used to declare only _how many_ pockets
they covered, which is all the maths needs, and the engine satisfied a bet
called "Column" by shuffling the wheel and taking the first twelve. The
certified 97.30% was right either way; the cloth showed a different scattered
dozen every spin.

**RTP.** 97.30% — which is not a target so much as an observation. Thirty-six
paid on thirty-seven pockets is 36/37, and no paytable decision moves it.

The brief therefore declares `payoutMode: "fixed"`: the payouts below are
published, not shaped. The factory checks where they land and refuses the build
if the declared figure is wrong, rather than scaling a two-hundred-year-old
paytable to fit a number someone typed. A solver pointed at this would be
useless anyway — one whole step on a one-in-thirty-seven outcome moves the
return by 270 basis points, fifty times the tolerance.

---

```json
{
  "gameType": "draw-game",
  "id": "marble-orbit",
  "name": "Marble Orbit",
  "draw": {
    "kind": "roulette",
    "pockets": 37,
    "bets": [
      {
        "id": "straight",
        "label": "Straight Up",
        "pockets": [17],
        "weight": 1,
        "symbolId": "STRAIGHT"
      },
      {
        "id": "colour",
        "label": "Red",
        "pockets": [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36],
        "weight": 1,
        "symbolId": "COLOUR"
      },
      {
        "id": "column",
        "label": "First Column",
        "pockets": [1, 4, 7, 10, 13, 16, 19, 22, 25, 28, 31, 34],
        "weight": 1,
        "symbolId": "COLUMN"
      }
    ]
  },
  "bet": { "betPerUnit": 100 },
  "math": {
    "rtpConfigId": "single-zero",
    "targetRtpBps": 9730,
    "toleranceBps": 5,
    "volatility": "medium",
    "maxWinCapX": 36,
    "payoutStep": 1,
    "payoutMode": "fixed"
  },
  "symbols": [
    { "id": "STRAIGHT", "name": "Straight Up", "tier": "high" },
    { "id": "COLOUR", "name": "Red Lozenge", "tier": "low" },
    { "id": "COLUMN", "name": "Column of Chips", "tier": "low" }
  ],
  "payoutShape": [
    { "outcomeId": "straight-win", "relative": 36 },
    { "outcomeId": "colour-win", "relative": 2 },
    { "outcomeId": "column-win", "relative": 3 }
  ],
  "art": {
    "themeId": "marble-orbit",
    "description": "A lacquered roulette pit in oxblood and bone: turned wood, brass fret, one ivory marble catching the light.",
    "palette": {
      "background": "#1b1113",
      "primary": "#b08d5a",
      "secondary": "#3d2226",
      "accent": "#9e2b25",
      "text": "#f4ece0"
    },
    "shapeGrammar": { "low": "ornamented-glyph", "high": "artifact" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "single-zero",
      "presentation": { "director": "default", "maxWinCapDisplay": 36 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "pool", "poolSize": 50000 },
      "rtpConfig": "single-zero",
      "presentation": { "director": "default", "maxWinCapDisplay": 36 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
