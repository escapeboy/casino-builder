# ADR-0017 — A cap is not a prize

**Status.** Accepted.
**Extends ADR-0007 (pools are constructed rather than sampled).**

## Context

Every market carries `presentation.maxWinCapDisplay` — the figure that goes on
the marketing. "WIN UP TO 2500x."

Nothing had ever checked it against anything. Of thirty market builds across
fifteen briefs and the reference examples, **ten were advertising a prize that
could not be won**:

| game            | market         | advertised | largest actually available       |
| --------------- | -------------- | ---------- | -------------------------------- |
| bone-and-salt   | both           | 500x       | 123x — the enumerated maximum    |
| verdigris-wheel | both           | 400x       | 157.5x — the enumerated maximum  |
| parish-hall     | both           | 2000x      | 1211x — the enumerated maximum   |
| harbour-ledger  | MT             | 50000x     | 46158x — the enumerated maximum  |
| kilnwright      | UKGC pool      | 10000x     | 31.5x — best of 50,000 tickets   |
| frost-vault     | US-CLASS2 pool | 2500x      | 140.8x — best of 200,000 tickets |
| classic-5x3     | US-CLASS2 pool | 5000x      | 389x — best of 250,000 tickets   |

The error has one root: **`maxWinCapX` bounds a win from above, and everyone
read it as a prize.** A cap says what will be clipped if it is ever reached. It
says nothing whatever about whether anything reaches it, and for most reel slots
nothing does — `frost-vault`'s analytic report has carried
`excludesMaxWinCap: true` all along, which is the model stating outright that
the cap is not part of the return it certified.

`pool:max-win-presence` looks like it covered this and does not. It asserts a
fixed 20x floor. Every one of the ten failing markets cleared it.

## Decision — two checks, each only where it can be proved

**`advertised-top-prize-exists`** — for a game whose outcome space is
enumerated, the advertised figure must not exceed the largest prize in it. Draw
games and scratch cards have an exact maximum; the report already carried it as
`topPrizeX` and nothing read it.

**`pool:advertised-top-prize-reachable`** — for a pool market, the advertised
figure must not exceed the best ticket in the pool. A pool is a finite list, so
this is exact, and it holds for a reel slot too, where the live maximum is not
knowable.

Neither check fires on a reel slot's live-rng market, and that is deliberate.
A reel slot's true maximum is a search over every stop combination and is not
computed anywhere in this repo. **A check that cannot be proved is not written**
— asserting a bound we cannot compute would be the same class of error as the
advertising it is meant to catch.

## Consequence — a pool market advertises less than the live market

`harbour-ledger` now advertises 46000x on MT and 1100x on its pool market. That
looks like an inconsistency and is the point: they are different products. A
1-in-46158 jackpot cannot be present in a 50,000-ticket pool, and a pooled
product that claims it is claiming something the pool physically does not
contain.

The alternative — construct the pool so it always holds one top-prize ticket —
was rejected. It does not survive the arithmetic: a 2500x ticket in a million
adds 25 bps to the aggregate against a ±5 bps tolerance (ADR-0007), so the rest
of the pool would have to be bent around a marketing number. The pool is the
game for that market; it should say what it holds.

## Where the figures came from

Each was set below the measured maximum with room, not pinned to it. `frost-vault`'s
pool tops out at 140.8x and advertises 125x. Pinning to the exact best ticket
would make the claim break on any repricing that reshuffles the pool, and the
gate would then be failing builds over a rounding, not over a lie.

## What this does not do

It does not check that the advertised prize is _likely_, or that its frequency
is disclosed. `topPrizeOneIn` is in the report — `harbour-ledger`'s jackpot is
one in 46,158 rounds — and no gate compares it to anything. Whether a jurisdiction
requires that figure alongside the headline is a compliance question this repo
has not answered, and it is deliberately left open rather than half-answered.
