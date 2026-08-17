# Bone and Salt

Three ten-sided dice thrown into a shallow salt tray. Only the extremes pay: a
total near three or near thirty, and nothing in the fat middle.

**Target player.** Someone who likes a visible mechanism. Three dice is the
whole game — no reels, no board, no held numbers — and the shape of the payout
ladder is legible from the dice alone.

**Volatility.** High. The paying totals sit in the tails of a bell that a
thousand combinations make very steep.

**RTP.** 93.50%, solved onto the payout shape below.

**Why three ten-sided dice and not two sixes.** Two six-sided dice have thirty-six
combinations, so the rarest outcome is one in thirty-six and a single whole step
of payout on it moves the return by 278 basis points. No paytable a player could
read would land inside a five basis point tolerance — the factory would refuse
the brief, correctly. A thousand combinations at a quarter-step brings the floor
to 2.5 basis points, and the game becomes buildable without anyone widening a
tolerance to make it fit.

---

```json
{
  "gameType": "draw-game",
  "id": "bone-and-salt",
  "name": "Bone and Salt",
  "draw": { "kind": "dice", "count": 3, "sides": 10 },
  "bet": { "betPerUnit": 100 },
  "math": {
    "rtpConfigId": "standard-9350",
    "targetRtpBps": 9350,
    "toleranceBps": 5,
    "volatility": "high",
    "maxWinCapX": 500,
    "payoutStep": 0.25,
    "payoutMode": "solved"
  },
  "symbols": [
    { "id": "BONE", "name": "Bone Die", "tier": "high" },
    { "id": "SALT", "name": "Salt Tray", "tier": "low" }
  ],
  "payoutShape": [
    { "outcomeId": "sum-3", "relative": 300 },
    { "outcomeId": "sum-4", "relative": 100 },
    { "outcomeId": "sum-5", "relative": 40 },
    { "outcomeId": "sum-6", "relative": 18 },
    { "outcomeId": "sum-7", "relative": 8 },
    { "outcomeId": "sum-26", "relative": 8 },
    { "outcomeId": "sum-27", "relative": 18 },
    { "outcomeId": "sum-28", "relative": 40 },
    { "outcomeId": "sum-29", "relative": 100 },
    { "outcomeId": "sum-30", "relative": 300 }
  ],
  "art": {
    "themeId": "bone-and-salt",
    "description": "A shallow tray of coarse salt under low light: turned bone dice, worn pips, one iron rim.",
    "palette": {
      "background": "#14161a",
      "primary": "#b0a179",
      "secondary": "#2e3238",
      "accent": "#8f6b3f",
      "text": "#f3efe6"
    },
    "shapeGrammar": { "low": "card-pip", "high": "artifact" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "standard-9350",
      "presentation": { "director": "default", "maxWinCapDisplay": 120 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "US-CLASS2",
      "outcome": { "mode": "pool", "poolSize": 50000 },
      "rtpConfig": "standard-9350",
      "presentation": { "director": "default", "maxWinCapDisplay": 120 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
