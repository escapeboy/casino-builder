# Tallow and Tin

A chandler's workshop at night: tin moulds in rows, tallow cooling, one lamp.
Three moulds fill and the rest keep pouring until nothing new sets.

**Target player.** Someone who wants to watch a board fill. The base game is
plain on purpose — the whole shape of the session is the respin feature, where
each set mould locks with a value on it and every new one buys the full
allowance back.

**Volatility.** High. Most spins do nothing at all; a full board is worth many
hundred times the stake.

**RTP.** 94.80%, **measured**.

A hold-and-spin cannot be decomposed any more than a cascade can — the locked
cells carry state from one respin to the next, so there are no independent
columns left to factorise over (ADR-0014). The factory refuses to compute it,
searches a payout scale on one seed, certifies on a second and cross-checks on
a third. Note that the scale moves the **value ladder** as well as the
paytable: this game pays almost entirely from the ladder, and a tuner that
scaled only the paytable would search hard and move the return by almost
nothing.

The tolerance is 60 basis points for the same reason `quarry-and-quartz` uses
60 — it is a statement about the sample, not about the game.

**Why the mould is as rare as it is.** An earlier draft gave it three times the
weight and the factory could not land the target: the feature dominated so
heavily that the solved scale drove every paytable coin down to single digits,
and integer coins that small are a coarse lattice to aim at. Twenty lines and a
rarer trigger put the scaled coins back in the tens, where the tuner has
somewhere to land. That is a property of the game's shape, not of the search —
declaring bigger payouts would not have helped, because the solved scale simply
shrinks to match.

---

```json
{
  "gameType": "reel-slot",
  "id": "tallow-and-tin",
  "name": "Tallow and Tin",
  "grid": { "rows": 3, "cols": 5 },
  "payMode": { "kind": "lines", "lines": 20 },
  "bet": { "betPerUnit": 20 },
  "math": {
    "rtpConfigId": "standard-9480",
    "targetRtpBps": 9480,
    "toleranceBps": 60,
    "volatility": "high",
    "maxWinCapX": 2000,
    "stripLength": 300
  },
  "symbols": [
    {
      "id": "LAMP",
      "name": "Lamp",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 300, "4": 900, "5": 3000 },
      "weight": 0.8
    },
    {
      "id": "WICK",
      "name": "Wick Spool",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 180, "4": 550, "5": 1800 },
      "weight": 1.0
    },
    {
      "id": "SHEAR",
      "name": "Shears",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 90, "4": 260, "5": 800 },
      "weight": 1.5
    },
    {
      "id": "TALLOW",
      "name": "Tallow Block",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 60, "4": 170, "5": 550 },
      "weight": 1.8
    },
    {
      "id": "TWINE",
      "name": "Twine",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 40, "4": 110, "5": 340 },
      "weight": 2.0
    },
    {
      "id": "MOULD",
      "name": "Tin Mould",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 50, "4": 120, "5": 400 },
      "weight": 0.18
    }
  ],
  "holdAndSpin": {
    "triggerSymbolId": "MOULD",
    "minTrigger": 3,
    "respins": 3,
    "values": [
      { "multiplierX": 1, "weight": 620 },
      { "multiplierX": 2, "weight": 240 },
      { "multiplierX": 5, "weight": 95 },
      { "multiplierX": 15, "weight": 35 },
      { "multiplierX": 50, "weight": 10 }
    ]
  },
  "art": {
    "themeId": "tallow-and-tin",
    "description": "A chandler's night workshop: rows of tin moulds, cooling tallow, one oil lamp throwing long shadows across the bench.",
    "palette": {
      "background": "#191512",
      "primary": "#b39258",
      "secondary": "#37302a",
      "accent": "#d9744a",
      "text": "#f4eee3"
    },
    "shapeGrammar": { "low": "ornamented-glyph", "high": "themed-motif" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9480",
      "presentation": { "director": "default", "maxWinCapDisplay": 2000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9480",
      "presentation": { "director": "default", "maxWinCapDisplay": 2000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
