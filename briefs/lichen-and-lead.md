# Lichen and Lead

A leaded window gone green at the edges: seven columns of glass, lichen creeping
across the cames, colours pooling where they touch.

**Target player.** Someone who reads shape rather than lines. Nothing runs
left to right here — a group of five or more touching panes pays, wherever it
sits, and a good spin is a blot rather than a row.

**Volatility.** High. Small groups are common and pay little; the board-filling
group is what the session is for.

**RTP.** 94.20%, **measured**.

Cluster pays is the mechanic that genuinely costs the exact method, and it is
worth being precise about why, because Megaways looks similar and does not. A
Megaways reel varies its _height_ — still a per-reel property, so the
decomposition survives untouched. A cluster is a connected region of the **whole
grid**, and adjacency crosses columns, so there is no per-column marginal left
to convolve. `analyticRtp` refuses it outright rather than returning a confident
wrong number, and the return is measured on three separate seeds (ADR-0014).

**The paytable is keyed by cluster size, not by reel count**, and a cluster can
be larger than the grid is wide — which is why the compiled payout table runs to
the cell count here and to the reel count everywhere else. Clamping to reels
would have paid a fifteen-pane group exactly like a five-pane one.

The tolerance is 60 basis points, and as with the other two measured briefs that
is a statement about the sample rather than about the game.

---

```json
{
  "gameType": "reel-slot",
  "id": "lichen-and-lead",
  "name": "Lichen and Lead",
  "grid": { "rows": 5, "cols": 7 },
  "payMode": { "kind": "cluster", "betUnits": 20, "minCluster": 5 },
  "bet": { "betPerUnit": 10 },
  "math": {
    "rtpConfigId": "standard-9420",
    "targetRtpBps": 9420,
    "toleranceBps": 60,
    "volatility": "high",
    "maxWinCapX": 5000,
    "stripLength": 300
  },
  "symbols": [
    {
      "id": "ROSE",
      "name": "Rose Pane",
      "kind": "regular",
      "tier": "high",
      "payouts": { "5": 320, "9": 1600, "15": 9600 },
      "weight": 1.0
    },
    {
      "id": "COBALT",
      "name": "Cobalt Pane",
      "kind": "regular",
      "tier": "high",
      "payouts": { "5": 208, "9": 1040, "15": 6400 },
      "weight": 1.1
    },
    {
      "id": "AMBER",
      "name": "Amber Pane",
      "kind": "regular",
      "tier": "high",
      "payouts": { "5": 144, "9": 720, "15": 4320 },
      "weight": 1.2
    },
    {
      "id": "MOSS",
      "name": "Moss Pane",
      "kind": "regular",
      "tier": "low",
      "payouts": { "5": 80, "9": 384, "15": 2320 },
      "weight": 1.5
    },
    {
      "id": "SLATE",
      "name": "Slate Pane",
      "kind": "regular",
      "tier": "low",
      "payouts": { "5": 56, "9": 256, "15": 1520 },
      "weight": 1.6
    },
    {
      "id": "CAME",
      "name": "Lead Came",
      "kind": "regular",
      "tier": "low",
      "payouts": { "5": 40, "9": 176, "15": 1040 },
      "weight": 1.7
    },
    { "id": "LICHEN", "name": "Lichen", "kind": "wild", "tier": "special", "weight": 0.28 }
  ],
  "art": {
    "themeId": "lichen-and-lead",
    "description": "A leaded window seen from inside: coloured glass in soft blocks, lead cames blackened, lichen creeping green across the outer edge.",
    "palette": {
      "background": "#141a19",
      "primary": "#7d9c86",
      "secondary": "#2b3634",
      "accent": "#c07a4e",
      "text": "#f0f3ee"
    },
    "shapeGrammar": { "low": "gemstone", "high": "themed-motif" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9420",
      "presentation": { "director": "default", "maxWinCapDisplay": 5000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9420",
      "presentation": { "director": "default", "maxWinCapDisplay": 5000 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
