# Nightjar Bazaar

A lantern-lit night market: brass, indigo cloth and warm spice light against a
deep blue dark. Crowded and warm rather than grand.

**Target player.** Someone who wants the reels to feel busy. A 243-ways game
pays in many small overlapping pieces rather than one clean line, and that is
the appeal — the board lights up often.

**Pay mode.** Ways, not lines. Five reels of three rows gives 243 ways, charged
as 25 bet units. This is the first ways game the factory has built; every other
brief so far has been a lines game.

**Volatility.** High, but from the feature rather than the base game. The base
game should tick along; the ×3 free-spins multiplier is where the size comes
from.

**RTP.** 96.00%.

---

```json
{
  "id": "nightjar-bazaar",
  "name": "Nightjar Bazaar",
  "grid": { "rows": 3, "cols": 5 },
  "payMode": { "kind": "ways", "betUnits": 25 },
  "bet": { "betPerUnit": 4 },
  "math": {
    "rtpConfigId": "standard-9600",
    "targetRtpBps": 9600,
    "toleranceBps": 5,
    "volatility": "high",
    "maxWinCapX": 5000,
    "stripLength": 400
  },
  "symbols": [
    {
      "id": "CAR",
      "name": "Cardamom",
      "kind": "regular",
      "tier": "low",
      "weight": 10,
      "payouts": { "3": 2, "4": 6, "5": 20 }
    },
    {
      "id": "SAF",
      "name": "Saffron",
      "kind": "regular",
      "tier": "low",
      "weight": 9,
      "payouts": { "3": 2, "4": 6, "5": 20 }
    },
    {
      "id": "CUP",
      "name": "Clay Cup",
      "kind": "regular",
      "tier": "low",
      "weight": 8,
      "payouts": { "3": 3, "4": 9, "5": 28 }
    },
    {
      "id": "BEL",
      "name": "Brass Bell",
      "kind": "regular",
      "tier": "low",
      "weight": 8,
      "payouts": { "3": 3, "4": 10, "5": 32 }
    },
    {
      "id": "H3",
      "name": "Silk Bolt",
      "kind": "regular",
      "tier": "high",
      "weight": 6,
      "payouts": { "3": 5, "4": 15, "5": 50 }
    },
    {
      "id": "H2",
      "name": "Spice Scale",
      "kind": "regular",
      "tier": "high",
      "weight": 4,
      "payouts": { "3": 8, "4": 25, "5": 80 }
    },
    {
      "id": "H1",
      "name": "Nightjar",
      "kind": "regular",
      "tier": "high",
      "weight": 3,
      "payouts": { "3": 12, "4": 40, "5": 150 }
    },
    {
      "id": "WILD",
      "name": "Paper Lantern",
      "kind": "wild",
      "tier": "special",
      "weight": 1,
      "reels": [1, 2, 3]
    },
    {
      "id": "SC",
      "name": "Moon Coin",
      "kind": "scatter",
      "tier": "special",
      "weight": 1,
      "paysOn": "total",
      "payouts": { "3": 2, "4": 10, "5": 50 }
    }
  ],
  "feature": {
    "triggerSymbolId": "SC",
    "awards": { "3": 10, "4": 15, "5": 25 },
    "winMultiplier": 3,
    "retrigger": {
      "enabled": true,
      "minCount": 3,
      "awards": { "3": 6, "4": 10, "5": 15 },
      "maxTotalSpins": 100
    }
  },
  "art": {
    "themeId": "nightjar-bazaar",
    "description": "A lantern-lit night bazaar: warm brass and spice-orange light pooled against deep indigo dark, hanging cloth, crowded and welcoming.",
    "palette": {
      "background": "#131a2b",
      "primary": "#e0a24b",
      "secondary": "#3a4a6b",
      "accent": "#d4574a",
      "text": "#f6efe4"
    },
    "shapeGrammar": { "low": "ornamented-glyph", "high": "themed-motif" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9600",
      "presentation": { "director": "default", "maxWinCapDisplay": 5000 },
      "compliance": { "simSpins": "1e8", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9600",
      "presentation": { "director": "default", "maxWinCapDisplay": 5000 },
      "compliance": { "simSpins": "1e8", "reportFormat": "json" }
    }
  ]
}
```
