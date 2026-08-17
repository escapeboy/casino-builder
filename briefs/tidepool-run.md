# Tidepool Run

A calm, low-volatility rockpool game: wet stone, kelp green, shells and small
crabs. Nothing shouts. Wins land constantly and small.

**Target player.** Someone playing to pass twenty minutes, not to chase a
jackpot. The reels should almost always give something back.

**Volatility.** Low. Hit rate matters far more than top-end here, and there is
deliberately **no feature** — the game is the base game, and a bonus round would
break the rhythm it is built around.

**Grid.** Four reels of three rows — squarer than the usual 5×3, which suits a
rockpool framing better than a wide cinematic one.

**RTP.** 95.50%.

---

```json
{
  "id": "tidepool-run",
  "name": "Tidepool Run",
  "grid": { "rows": 3, "cols": 4 },
  "payMode": { "kind": "lines", "lines": 10 },
  "bet": { "betPerUnit": 10 },
  "math": {
    "rtpConfigId": "standard-9550",
    "targetRtpBps": 9550,
    "toleranceBps": 5,
    "volatility": "low",
    "maxWinCapX": 400,
    "stripLength": 300
  },
  "symbols": [
    {
      "id": "PEB",
      "name": "Pebble",
      "kind": "regular",
      "tier": "low",
      "weight": 10,
      "payouts": { "2": 1, "3": 4, "4": 12 }
    },
    {
      "id": "KEL",
      "name": "Kelp",
      "kind": "regular",
      "tier": "low",
      "weight": 9,
      "payouts": { "2": 1, "3": 5, "4": 16 }
    },
    {
      "id": "ANE",
      "name": "Anemone",
      "kind": "regular",
      "tier": "low",
      "weight": 8,
      "payouts": { "3": 8, "4": 24 }
    },
    {
      "id": "SHL",
      "name": "Spiral Shell",
      "kind": "regular",
      "tier": "high",
      "weight": 6,
      "payouts": { "3": 14, "4": 45 }
    },
    {
      "id": "CRB",
      "name": "Hermit Crab",
      "kind": "regular",
      "tier": "high",
      "weight": 4,
      "payouts": { "3": 25, "4": 90 }
    },
    {
      "id": "STA",
      "name": "Sea Star",
      "kind": "regular",
      "tier": "high",
      "weight": 3,
      "payouts": { "3": 45, "4": 180 }
    },
    {
      "id": "WILD",
      "name": "Tide Stone",
      "kind": "wild",
      "tier": "special",
      "weight": 1,
      "reels": [1, 2]
    }
  ],
  "art": {
    "themeId": "tidepool-run",
    "description": "Wet grey stone and kelp green under shallow water; soft, matte, unhurried, with sand-pale highlights.",
    "palette": {
      "background": "#101c18",
      "primary": "#6fae86",
      "secondary": "#41616b",
      "accent": "#d98f4a",
      "text": "#f0f4ee"
    },
    "shapeGrammar": { "low": "gemstone", "high": "character-portrait" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9550",
      "presentation": { "director": "default" },
      "compliance": { "simSpins": "1e8", "reportFormat": "json" }
    },
    {
      "id": "US-CLASS2",
      "outcome": { "mode": "pool", "poolSize": 150000 },
      "rtpConfig": "standard-9550",
      "presentation": { "director": "default", "maxWinCapDisplay": 50 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
