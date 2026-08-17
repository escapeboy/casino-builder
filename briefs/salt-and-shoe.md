# Salt and Shoe

A quiet corner table: green baize, an eight-deck shoe, a card and a pencil for
the score. Three bets on the cloth and no decisions to make.

**Target player.** Someone who wants the smallest house edge on the floor and
nothing to think about. Punto banco has no choices in it — the drawing rules
are fixed and the dealer follows them — which is precisely why it fits a
seed-determined round with no part of ADR-0015 required.

**Volatility.** Low. Banker and player are near coin flips; the tie bet is the
only thing on the table with a tail.

**RTP.** 97.54%, **computed exactly**, over a real eight-deck shoe.

That figure is not a target so much as an observation: it is the weighted
average of the three bets' returns at the table's own mix, and no paytable
decision here moves it. The first draft of this brief guessed 97.43% and the
factory refused the build with the real number — which is what `payoutMode:
"fixed"` is for.

An infinite-deck model would have been far simpler and is a different game. The
published edges are eight-deck figures, and a certified return that quietly
modelled an infinite shoe would be wrong in the fourth decimal while looking
authoritative. Cards are counted **without replacement, in exact integers**.

**A tie pushes.** The banker and player bets get their stake back on a tie
rather than losing it, so each bet has three outcomes and not two. Folding the
push into the loss would take nearly a whole percentage point off the return and
the figure would still look plausible.

**The paytable is published, not solved.** Nineteen-to-twenty on the banker
after commission, even money on the player, eight-to-one on the tie — a
two-hundred-year-old table that no factory should be scaling. `payoutMode:
"fixed"` checks where it lands instead. What that lands on is the textbook
house edges: 1.06% on the banker, 1.24% on the player, 14.36% on the tie.

---

```json
{
  "gameType": "draw-game",
  "id": "salt-and-shoe",
  "name": "Salt and Shoe",
  "draw": {
    "kind": "baccarat",
    "decks": 8,
    "bets": [
      { "id": "banker", "label": "Banker", "backs": "banker", "weight": 5, "symbolId": "BANKER" },
      { "id": "player", "label": "Player", "backs": "player", "weight": 4, "symbolId": "PLAYER" },
      { "id": "tie", "label": "Tie", "backs": "tie", "weight": 1, "symbolId": "TIE" }
    ]
  },
  "bet": { "betPerUnit": 100 },
  "math": {
    "rtpConfigId": "eight-deck",
    "targetRtpBps": 9754,
    "toleranceBps": 5,
    "volatility": "low",
    "maxWinCapX": 9,
    "payoutStep": 0.05,
    "payoutMode": "fixed"
  },
  "symbols": [
    { "id": "BANKER", "name": "Banker", "tier": "high" },
    { "id": "PLAYER", "name": "Player", "tier": "high" },
    { "id": "TIE", "name": "Tie", "tier": "low" }
  ],
  "payoutShape": [
    { "outcomeId": "banker-win", "relative": 1.95 },
    { "outcomeId": "banker-push", "relative": 1 },
    { "outcomeId": "player-win", "relative": 2 },
    { "outcomeId": "player-push", "relative": 1 },
    { "outcomeId": "tie-win", "relative": 9 }
  ],
  "art": {
    "themeId": "salt-and-shoe",
    "description": "A corner baccarat table late at night: green baize worn pale at the edges, a wooden shoe, one pencil and a scorecard.",
    "palette": {
      "background": "#101a14",
      "primary": "#8ba888",
      "secondary": "#25332b",
      "accent": "#b5643f",
      "text": "#eef2ec"
    },
    "shapeGrammar": { "low": "card-pip", "high": "character-portrait" }
  },
  "markets": [
    {
      "id": "MT",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "eight-deck",
      "presentation": { "director": "default", "maxWinCapDisplay": 9 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    },
    {
      "id": "UKGC",
      "outcome": { "mode": "live-rng" },
      "rtpConfig": "eight-deck",
      "presentation": { "director": "default", "maxWinCapDisplay": 9 },
      "compliance": { "simSpins": "1e7", "reportFormat": "json" }
    }
  ]
}
```
