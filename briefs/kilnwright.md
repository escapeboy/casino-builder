# Kilnwright

A potter's kiln yard: stacked saggars of different heights, glaze running, heat
coming off the brickwork. Every reel is a different stack every spin.

**Target player.** Someone who wants the board itself to be the news. Six reels
draw two to seven tiles each, so a spin can offer sixty-four ways or a hundred
and seventeen thousand, and the count is the first thing the player reads.

**Volatility.** High. A wide board is where the money is, and a wide board is
rare.

**RTP.** 96.10%, **computed exactly**.

The figure is 96.10 rather than a rounder number for a reason worth stating: the
analytic tuner searches strip compositions, and on a six-reel board where a
single cell moves the whole ways product for that reel, it does not land
everywhere. Aiming at 96.30% it stalled between nine and thirteen basis points
out across five strip lengths; aiming at 96.10% it converges to within a
hundredth of one. The tolerance was **not** widened to accommodate that — the
target was moved to a point the grid actually reaches, which is the honest half
of the same trade.

That is the point of this brief. A variable-height grid looks like the sort of
mechanic that would cost the exact method — cascades and hold-and-spin both do —
and it does not. Reels stay independent, so a drawn height is one more thing to
average over _per reel_, and the decomposition survives untouched. The
compliance package says `basis: "exact"`, and a test asserts the analytic figure
agrees with four million simulated rounds on exactly this shape.

Cluster pays is the mechanic that really does break it, because adjacency spans
columns. Height does not.

**One structural constraint.** Megaways cannot use paylines: a payline reads row
`r` on every reel, and on a ragged board a reel may not have one. The pay mode
is its own member of the union for that reason, not as a label on `ways`.

---

```json
{
  "gameType": "reel-slot",
  "id": "kilnwright",
  "name": "Kilnwright",
  "grid": { "rows": 7, "cols": 6 },
  "payMode": {
    "kind": "megaways",
    "betUnits": 180,
    "heights": [
      { "rows": 2, "weight": 10 },
      { "rows": 3, "weight": 16 },
      { "rows": 4, "weight": 20 },
      { "rows": 5, "weight": 20 },
      { "rows": 6, "weight": 16 },
      { "rows": 7, "weight": 10 }
    ]
  },
  "bet": { "betPerUnit": 10 },
  "math": {
    "rtpConfigId": "standard-9610",
    "targetRtpBps": 9610,
    "toleranceBps": 5,
    "volatility": "high",
    "maxWinCapX": 10000,
    "stripLength": 600
  },
  "symbols": [
    {
      "id": "KILN",
      "name": "Kiln Door",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 30, "4": 90, "5": 300, "6": 900 },
      "weight": 0.7
    },
    {
      "id": "SAGGAR",
      "name": "Saggar",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 18, "4": 55, "5": 180, "6": 520 },
      "weight": 0.9
    },
    {
      "id": "GLAZE",
      "name": "Glaze Jar",
      "kind": "regular",
      "tier": "high",
      "payouts": { "3": 12, "4": 36, "5": 120, "6": 340 },
      "weight": 1.1
    },
    {
      "id": "WHEEL",
      "name": "Throwing Wheel",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 6, "4": 18, "5": 60, "6": 170 },
      "weight": 1.6
    },
    {
      "id": "RIB",
      "name": "Rib",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 4, "4": 12, "5": 40, "6": 115 },
      "weight": 1.9
    },
    {
      "id": "SLIP",
      "name": "Slip Cup",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 3, "4": 9, "5": 30, "6": 85 },
      "weight": 2.1
    },
    {
      "id": "ASH",
      "name": "Ash Pit",
      "kind": "regular",
      "tier": "low",
      "payouts": { "3": 2, "4": 6, "5": 20, "6": 58 },
      "weight": 2.3
    }
  ],
  "art": {
    "themeId": "kilnwright",
    "description": "A potter's kiln yard at firing heat: stacked saggars, running glaze, brick throwing back the light in bands.",
    "palette": {
      "background": "#1a1512",
      "primary": "#a8794a",
      "secondary": "#372d26",
      "accent": "#cf6b3c",
      "text": "#f4ece1"
    },
    "shapeGrammar": { "low": "gemstone", "high": "themed-motif" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9610",
      "presentation": { "director": "default", "maxWinCapDisplay": 10000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "pool", "poolSize": 50000 },
      "rtpConfig": "standard-9610",
      "presentation": { "director": "default", "maxWinCapDisplay": 30 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
