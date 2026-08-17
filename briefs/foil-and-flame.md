# Foil and Flame

A printed scratch card, not a machine: matte card stock, hot-foil gold, one
candle-lit table. Nine panels, three the same wins.

**Target player.** Someone who wants the whole game over in one second. There is
no reel to watch and no feature to wait for — the card is already decided when
it is bought, and revealing it is the entire experience.

**Volatility.** Medium, and shaped by the prize ladder rather than by a bonus:
frequent small returns from the cheapest symbol, one hundred-times prize sitting
far enough out to matter.

**RTP.** 94.50%. The prize weights below are _relative_; the factory solves for
the losing weight that lands exactly on that figure, so nothing here has to be
kept consistent by hand.

---

```json
{
  "gameType": "instant-win",
  "id": "foil-and-flame",
  "name": "Foil and Flame",
  "card": { "rows": 3, "cols": 3, "matchCount": 3 },
  "bet": { "betPerUnit": 200 },
  "math": {
    "rtpConfigId": "standard-9450",
    "targetRtpBps": 9450,
    "toleranceBps": 5,
    "volatility": "medium",
    "maxWinCapX": 100
  },
  "symbols": [
    { "id": "WAX", "name": "Wax Seal", "tier": "low" },
    { "id": "MTCH", "name": "Matchbook", "tier": "low" },
    { "id": "INK", "name": "Ink Pot", "tier": "low" },
    { "id": "QUILL", "name": "Quill", "tier": "low" },
    { "id": "LANT", "name": "Lantern", "tier": "high" },
    { "id": "KEY", "name": "Brass Key", "tier": "high" },
    { "id": "FLAME", "name": "Everflame", "tier": "high" }
  ],
  "prizes": [
    { "id": "wax-2x", "symbolId": "WAX", "multiplierX": 2, "weight": 180000 },
    { "id": "match-4x", "symbolId": "MTCH", "multiplierX": 4, "weight": 70000 },
    { "id": "ink-8x", "symbolId": "INK", "multiplierX": 8, "weight": 24000 },
    { "id": "lantern-25x", "symbolId": "LANT", "multiplierX": 25, "weight": 6000 },
    { "id": "key-50x", "symbolId": "KEY", "multiplierX": 50, "weight": 1200 },
    { "id": "flame-100x", "symbolId": "FLAME", "multiplierX": 100, "weight": 400 }
  ],
  "art": {
    "themeId": "foil-and-flame",
    "description": "Matte card stock in deep ink blue with hot-foil gold: printed panels, crisp edges, one candle's worth of warm light.",
    "palette": {
      "background": "#12182b",
      "primary": "#d9a441",
      "secondary": "#33405f",
      "accent": "#c4533f",
      "text": "#f4efe2"
    },
    "shapeGrammar": { "low": "card-pip", "high": "artifact" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9450",
      "presentation": { "director": "default", "maxWinCapDisplay": 100 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "US-CLASS2",
      "outcome": { "mode": "pool", "poolSize": 50000 },
      "rtpConfig": "standard-9450",
      "presentation": { "director": "default", "maxWinCapDisplay": 100 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
