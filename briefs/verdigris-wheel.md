# Verdigris Wheel

A cast bronze wheel gone green with age, mounted on a workshop wall: seven
segments, one pointer, one pull. The whole game is over in three seconds.

**Target player.** Someone who wants the outcome legible. Nothing is counted and
nothing is matched — the pointer stops on a segment and that segment is the
answer, which is the opposite proposition from the keno board.

**Volatility.** Medium. Most pulls return something small; one segment in two
and a half thousand carries the whole tail.

**RTP.** 94.00%. The segment weights fix the probabilities, so the payouts are
the only thing the factory solves. The half-multiple step is deliberate: a wheel
is read at a glance, and `12.5x` on a cast segment is legible where `12.37x`
would not be.

---

```json
{
  "gameType": "draw-game",
  "id": "verdigris-wheel",
  "name": "Verdigris Wheel",
  "draw": {
    "kind": "wheel",
    "segments": [
      { "id": "tin", "label": "Tin", "weight": 3000, "symbolId": "TIN" },
      { "id": "copper", "label": "Copper", "weight": 1800, "symbolId": "COPPER" },
      { "id": "bronze", "label": "Bronze", "weight": 700, "symbolId": "BRONZE" },
      { "id": "silver", "label": "Silver", "weight": 120, "symbolId": "SILVER" },
      { "id": "gilt", "label": "Gilt", "weight": 20, "symbolId": "GILT" },
      { "id": "verdigris", "label": "Verdigris", "weight": 4, "symbolId": "VERD" },
      { "id": "slag", "label": "Slag", "weight": 4356, "symbolId": "SLAG" }
    ]
  },
  "bet": { "betPerUnit": 100 },
  "math": {
    "rtpConfigId": "standard-9400",
    "targetRtpBps": 9400,
    "toleranceBps": 5,
    "volatility": "medium",
    "maxWinCapX": 400,
    "payoutStep": 0.5
  },
  "symbols": [
    { "id": "TIN", "name": "Tin", "tier": "low" },
    { "id": "COPPER", "name": "Copper", "tier": "low" },
    { "id": "BRONZE", "name": "Bronze", "tier": "low" },
    { "id": "SILVER", "name": "Silver", "tier": "high" },
    { "id": "GILT", "name": "Gilt", "tier": "high" },
    { "id": "VERD", "name": "Verdigris", "tier": "high" },
    { "id": "SLAG", "name": "Slag", "tier": "low" }
  ],
  "payoutShape": [
    { "outcomeId": "tin", "relative": 1 },
    { "outcomeId": "copper", "relative": 2 },
    { "outcomeId": "bronze", "relative": 5 },
    { "outcomeId": "silver", "relative": 20 },
    { "outcomeId": "gilt", "relative": 75 },
    { "outcomeId": "verdigris", "relative": 250 }
  ],
  "art": {
    "themeId": "verdigris-wheel",
    "description": "A cast bronze prize wheel gone green with age: raised segment borders, a worn brass pointer, workshop light from one side.",
    "palette": {
      "background": "#151a18",
      "primary": "#7fae94",
      "secondary": "#33413a",
      "accent": "#c08a3e",
      "text": "#eef2ea"
    },
    "shapeGrammar": { "low": "ornamented-glyph", "high": "artifact" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9400",
      "presentation": { "director": "default", "maxWinCapDisplay": 150 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "pool", "poolSize": 50000 },
      "rtpConfig": "standard-9400",
      "presentation": { "director": "default", "maxWinCapDisplay": 150 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
