# Harbour Ledger

A dockside numbers draw, not a machine: ruled ledger paper, brass tally pins, one
green lamp over the counter. Ten numbers held, twenty drawn.

**Target player.** Someone who wants a long wait and a large number at the end of
it. There is no feature and no near-miss — twenty balls come out of the cage, and
either enough of them are yours or they are not.

**Volatility.** Very high, and not by choice. A ten-spot keno has almost all of
its return concentrated in outcomes rarer than one in ten thousand; the shape of
the ladder below is what makes the game feel playable, not what makes it
volatile.

**RTP.** 92.00%. The payouts below are _relative_: the factory scales them onto
that figure and rounds to whole multiples, so nothing here has to be kept
consistent by hand. What the brief cannot ask for is a return finer than one
step on the rarest outcome it pays — the author refuses a tolerance below that
floor rather than pretending to hit it.

---

```json
{
  "gameType": "draw-game",
  "id": "harbour-ledger",
  "name": "Harbour Ledger",
  "draw": { "kind": "keno", "population": 80, "picks": 10, "draws": 20 },
  "bet": { "betPerUnit": 100 },
  "math": {
    "rtpConfigId": "standard-9200",
    "targetRtpBps": 9200,
    "toleranceBps": 5,
    "volatility": "very-high",
    "maxWinCapX": 50000,
    "payoutStep": 1
  },
  "symbols": [
    { "id": "BALL", "name": "Drawn Ball", "tier": "high" },
    { "id": "SPOT", "name": "Held Spot", "tier": "low" }
  ],
  "payoutShape": [
    { "outcomeId": "hit-5", "relative": 2 },
    { "outcomeId": "hit-6", "relative": 10 },
    { "outcomeId": "hit-7", "relative": 50 },
    { "outcomeId": "hit-8", "relative": 500 },
    { "outcomeId": "hit-9", "relative": 5000 },
    { "outcomeId": "hit-10", "relative": 20000 }
  ],
  "art": {
    "themeId": "harbour-ledger",
    "description": "A dockside counting room in ruled paper and oxidised brass: ledger grids, tally pins, one green-shaded lamp.",
    "palette": {
      "background": "#111d1f",
      "primary": "#c2a24c",
      "secondary": "#27403f",
      "accent": "#b8543c",
      "text": "#f0ece0"
    },
    "shapeGrammar": { "low": "card-pip", "high": "artifact" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9200",
      "presentation": { "director": "default", "maxWinCapDisplay": 46000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "US-CLASS2",
      "outcome": { "mode": "pool", "poolSize": 50000 },
      "rtpConfig": "standard-9200",
      "presentation": { "director": "default", "maxWinCapDisplay": 1100 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
