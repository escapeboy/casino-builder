# Frost Vault

A cold, architectural take on the vault-heist theme: brushed steel, frozen glass
and pale blue light. Reads as precise and expensive rather than noisy.

**Target player.** Someone who finds Egyptian and fruit themes tired and wants a
game that looks like it was designed rather than assembled.

**Volatility.** Medium — this is a session game, not a bonus-hunt game. Wins
should land often enough that the reels feel alive between features.

**RTP.** 96.20%, the standard for the markets it ships to.

**Feature.** Free spins on three or more vault keys, with a ×2 multiplier and a
retrigger. The feature should feel like a continuation of the base game rather
than a separate mode, so the multiplier stays modest.

---

Everything below the line is the machine-readable definition. The prose above is
for people; the factory reads only this block.

```json
{
  "id": "frost-vault",
  "name": "Frost Vault",
  "grid": { "rows": 3, "cols": 5 },
  "payMode": { "kind": "lines", "lines": 20 },
  "bet": { "betPerUnit": 5 },
  "math": {
    "rtpConfigId": "standard-9620",
    "targetRtpBps": 9620,
    "toleranceBps": 5,
    "volatility": "medium",
    "maxWinCapX": 2500,
    "stripLength": 400
  },
  "symbols": [
    {
      "id": "N9",
      "name": "Nine",
      "kind": "regular",
      "tier": "low",
      "weight": 9,
      "payouts": { "3": 5, "4": 15, "5": 50 }
    },
    {
      "id": "N10",
      "name": "Ten",
      "kind": "regular",
      "tier": "low",
      "weight": 9,
      "payouts": { "3": 5, "4": 15, "5": 50 }
    },
    {
      "id": "NJ",
      "name": "Jack",
      "kind": "regular",
      "tier": "low",
      "weight": 8,
      "payouts": { "3": 8, "4": 20, "5": 70 }
    },
    {
      "id": "NQ",
      "name": "Queen",
      "kind": "regular",
      "tier": "low",
      "weight": 8,
      "payouts": { "3": 8, "4": 25, "5": 90 }
    },
    {
      "id": "H4",
      "name": "Frost Lock",
      "kind": "regular",
      "tier": "high",
      "weight": 6,
      "payouts": { "3": 15, "4": 45, "5": 160 }
    },
    {
      "id": "H3",
      "name": "Ice Core",
      "kind": "regular",
      "tier": "high",
      "weight": 5,
      "payouts": { "3": 20, "4": 60, "5": 220 }
    },
    {
      "id": "H2",
      "name": "Cold Ledger",
      "kind": "regular",
      "tier": "high",
      "weight": 4,
      "payouts": { "3": 30, "4": 90, "5": 320 }
    },
    {
      "id": "H1",
      "name": "Glacier Bond",
      "kind": "regular",
      "tier": "high",
      "weight": 3,
      "payouts": { "3": 50, "4": 150, "5": 500 }
    },
    {
      "id": "WILD",
      "name": "Rime Sigil",
      "kind": "wild",
      "tier": "special",
      "weight": 1,
      "reels": [1, 2, 3]
    },
    {
      "id": "SC",
      "name": "Vault Key",
      "kind": "scatter",
      "tier": "special",
      "weight": 1,
      "paysOn": "total",
      "payouts": { "3": 2, "4": 8, "5": 25 }
    }
  ],
  "feature": {
    "triggerSymbolId": "SC",
    "awards": { "3": 8, "4": 12, "5": 20 },
    "winMultiplier": 2,
    "retrigger": {
      "enabled": true,
      "minCount": 3,
      "awards": { "3": 5, "4": 8, "5": 10 },
      "maxTotalSpins": 80
    }
  },
  "art": {
    "themeId": "frost-vault",
    "description": "Brushed steel and frozen glass under pale blue light; precise, architectural, expensive-looking rather than ornate.",
    "palette": {
      "background": "#0d1520",
      "primary": "#7fc4e8",
      "secondary": "#2c4a63",
      "accent": "#d94f45",
      "text": "#eef6fb"
    },
    "shapeGrammar": { "low": "card-pip", "high": "artifact" }
  },
  "markets": [
    {
      "id": "UKGC",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9620",
      "presentation": { "director": "default", "maxWinCapDisplay": 2500 },
      "compliance": { "simSpins": "1e8", "reportFormat": "json" }
    },
    {
      "id": "US-CLASS2",
      "outcome": { "mode": "pool", "poolSize": 200000 },
      "rtpConfig": "standard-9620",
      "presentation": { "director": "default", "maxWinCapDisplay": 125 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
