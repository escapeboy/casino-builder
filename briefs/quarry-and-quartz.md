# Quarry and Quartz

A cutting floor under skylights: struck stone, wet dust, quartz coming apart
along its own lines. Winning symbols shatter, what is above them drops, and the
gap refills from higher up the seam.

**Target player.** Someone who wants a spin to keep going. A single stop can pay
four times over as the grid collapses into itself, and the ladder makes the
fourth clear worth five times the first.

**Volatility.** High, and the cascade is why. Most spins clear once and stop;
the tail is entirely made of chains.

**RTP.** 95.20% — and this is the first brief in the factory whose return is
**measured rather than computed**.

A cascade's second grid depends on the whole of its first, so the per-column
decomposition every other slot is certified with does not apply here
(ADR-0014). The factory refuses to decompose it rather than producing a
confident wrong figure, and instead: searches a paytable scale on one seed,
certifies the result on a second, and cross-checks on a third. The compliance
package says `basis: "measured"` and carries the interval, so nobody reading it
can mistake this number for an exact one.

The tolerance is 60 basis points, not 5, and that is a statement about the
sample rather than about the game. A measured figure is only as tight as the
rounds behind it; claiming ±5 bps off a sample this size would be claiming a
precision nobody has.

---

```json
{
  "gameType": "reel-slot",
  "id": "quarry-and-quartz",
  "name": "Quarry and Quartz",
  "grid": { "rows": 4, "cols": 5 },
  "payMode": { "kind": "lines", "lines": 20 },
  "bet": { "betPerUnit": 10 },
  "math": {
    "rtpConfigId": "standard-9520",
    "targetRtpBps": 9520,
    "toleranceBps": 60,
    "volatility": "high",
    "maxWinCapX": 4000,
    "stripLength": 400
  },
  "symbols": [
    {
      "id": "Q",
      "name": "Quartz",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 40, "4": 120, "5": 500 },
      "weight": 0.7
    },
    {
      "id": "AM",
      "name": "Amethyst",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 25, "4": 80, "5": 300 },
      "weight": 0.9
    },
    {
      "id": "MA",
      "name": "Malachite",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 15, "4": 50, "5": 180 },
      "weight": 1.1
    },
    {
      "id": "SL",
      "name": "Slate",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 8, "4": 22, "5": 70 },
      "weight": 1.6
    },
    {
      "id": "GR",
      "name": "Granite",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 6, "4": 16, "5": 50 },
      "weight": 1.8
    },
    {
      "id": "FL",
      "name": "Flint",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 4, "4": 12, "5": 36 },
      "weight": 2.0
    },
    {
      "id": "CH",
      "name": "Chalk",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 3, "4": 9, "5": 25 },
      "weight": 2.2
    },
    { "id": "WD", "name": "Wedge", "kind": "wild", "tier": "special", "weight": 0.4 }
  ],
  "cascade": { "maxCascades": 8, "multiplierLadder": [1, 2, 3, 5] },
  "art": {
    "themeId": "quarry-and-quartz",
    "description": "A stone cutting floor under high skylights: struck faces, pale dust in the light, quartz splitting along its own grain.",
    "palette": {
      "background": "#171a1c",
      "primary": "#8fa3ad",
      "secondary": "#2f3639",
      "accent": "#b8794a",
      "text": "#f1f3f2"
    },
    "shapeGrammar": { "low": "gemstone", "high": "themed-motif" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9520",
      "presentation": { "director": "default", "maxWinCapDisplay": 4000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9520",
      "presentation": { "director": "default", "maxWinCapDisplay": 4000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
