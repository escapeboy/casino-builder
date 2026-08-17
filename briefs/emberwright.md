# Emberwright

A forge-and-smoke theme at the violent end of the volatility range: hammered
iron, ember orange, soot black. Long droughts punctuated by genuinely large hits.

**Target player.** The bonus hunter. This game exists for its feature, and the
base game is mostly the wait.

**Volatility.** Very high, and honestly so — the hit rate should be low and the
top end should justify it. A ×5 free-spins multiplier with a generous retrigger.

**RTP.** 96.80% — high, because a very high volatility game needs the headline
number to hold players through the droughts.

**Grid.** Five reels of four rows, which gives the feature room to build.

---

```json
{
  "id": "emberwright",
  "name": "Emberwright",
  "grid": { "rows": 4, "cols": 5 },
  "payMode": { "kind": "lines", "lines": 30 },
  "bet": { "betPerUnit": 4 },
  "math": {
    "rtpConfigId": "standard-9680",
    "targetRtpBps": 9680,
    "toleranceBps": 5,
    "volatility": "very-high",
    "maxWinCapX": 12000,
    "stripLength": 600
  },
  "symbols": [
    {
      "id": "RIV",
      "name": "Rivet",
      "kind": "regular",
      "tier": "low",
      "weight": 11,
      "payouts": { "3": 4, "4": 12, "5": 40 }
    },
    {
      "id": "NAI",
      "name": "Nail",
      "kind": "regular",
      "tier": "low",
      "weight": 10,
      "payouts": { "3": 4, "4": 12, "5": 40 }
    },
    {
      "id": "TON",
      "name": "Tongs",
      "kind": "regular",
      "tier": "low",
      "weight": 9,
      "payouts": { "3": 6, "4": 18, "5": 60 }
    },
    {
      "id": "BEL",
      "name": "Bellows",
      "kind": "regular",
      "tier": "low",
      "weight": 8,
      "payouts": { "3": 8, "4": 24, "5": 80 }
    },
    {
      "id": "H3",
      "name": "Anvil",
      "kind": "regular",
      "tier": "high",
      "weight": 5,
      "payouts": { "3": 20, "4": 70, "5": 260 }
    },
    {
      "id": "H2",
      "name": "Quench Barrel",
      "kind": "regular",
      "tier": "high",
      "weight": 3,
      "payouts": { "3": 40, "4": 150, "5": 600 }
    },
    {
      "id": "H1",
      "name": "Emberwright",
      "kind": "regular",
      "tier": "high",
      "weight": 2,
      "payouts": { "3": 80, "4": 320, "5": 1400 }
    },
    {
      "id": "WILD",
      "name": "Forge Mark",
      "kind": "wild",
      "tier": "special",
      "weight": 1,
      "reels": [1, 2, 3]
    },
    {
      "id": "SC",
      "name": "Cinder",
      "kind": "scatter",
      "tier": "special",
      "weight": 1,
      "paysOn": "total",
      "payouts": { "3": 3, "4": 15, "5": 60 }
    }
  ],
  "feature": {
    "triggerSymbolId": "SC",
    "awards": { "3": 12, "4": 20, "5": 30 },
    "winMultiplier": 5,
    "retrigger": {
      "enabled": true,
      "minCount": 3,
      "awards": { "3": 8, "4": 12, "5": 20 },
      "maxTotalSpins": 150
    }
  },
  "art": {
    "themeId": "emberwright",
    "description": "Hammered iron and ember orange against soot black; heat-glow edges, heavy shapes, nothing delicate.",
    "palette": {
      "background": "#140d0a",
      "primary": "#e2803a",
      "secondary": "#4a4038",
      "accent": "#c93a24",
      "text": "#f7ece2"
    },
    "shapeGrammar": { "low": "ornamented-glyph", "high": "themed-motif" }
  },
  "markets": [
    {
      "id": "UKGC",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9680",
      "presentation": { "director": "default", "maxWinCapDisplay": 12000 },
      "compliance": { "simSpins": "1e8", "reportFormat": "json" }
    },
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9680",
      "presentation": { "director": "default", "maxWinCapDisplay": 12000 },
      "compliance": { "simSpins": "1e8", "reportFormat": "json" }
    }
  ]
}
```
