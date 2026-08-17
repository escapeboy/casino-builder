# ADR-0007 — Pool tickets store seeds, and pools are constructed rather than sampled

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S4
- **Deciders:** architect, math-dev

## Decision 1 — a ticket is a seed, not a materialised scenario

The brief says the pool generator "materializes N `RoundScenario`s into a pool
file". Taken literally that is ~500 MB for 10⁶ tickets (a base-only round
serialises to ~400 bytes; feature rounds to several KB), which is impractical to
generate, ship, hash and diff.

A ticket therefore stores **the seed plus the win it is claimed to produce** —
40 bytes, so 10⁶ tickets is 40 MB. `PoolSource.drawAt(i)` materialises the full
`RoundScenario` by replaying the seed through the same `runRound` the live-RNG
path uses.

This is not only smaller, it is **stronger**. A pool of stored JSON blobs can
only be checked by an outer hash: if an attacker re-seals the file, the payouts
inside it are whatever they say. A seed-based pool is checked by _replay_ — the
recorded win is a claim, and materialising the ticket is the evidence. The S4
suite proves the distinction: a test edits a ticket's recorded win, re-seals the
manifest so every hash check passes, and `ticket-replay` still fails.

The size argument alone would be a trade-off. The integrity argument makes it
the better design, and it is only available because constitution #1 guarantees
one seed fully determines a round.

## Decision 2 — pools are balanced onto their RTP target

The brief lists "aggregate RTP within tolerance" as a pool gate. A pool that is
merely _sampled_ cannot satisfy that gate except by luck:

> 10⁶ tickets, volatility index ~10 → σ of the pool's aggregate RTP is
> `10/1.96/√10⁶ ≈ 51 bps`. A ±5 bps tolerance is ±0.1σ. Nine sampled pools out
> of ten miss it.

That is not a flaw in the gate — it is the difference between a _sample_ and a
_pool_. A pool is a fixed, finite set of outcomes that will be dealt out in
full; the operator's obligation is about the return of **that set**, not about
the return of the process that drew it. Real Class II pools are constructed.

So `generatePool` draws N tickets, then replaces tickets until the aggregate
sits within half the tolerance of target. Each replacement is kept only if it
moves the aggregate closer, so the procedure is monotone and terminates; the
replacement count is recorded in the manifest (`generation.replacements`), and
exhausting the replacement budget is a hard `PoolBalanceError`, never a silent
pass. Balancing is deterministic — same base seed, same pool, same hash.

## Integrity model

Two files, one seal:

- `<poolId>.tickets.bin` — header + fixed-width records.
- `<poolId>.manifest.json` — metadata, aggregate statistics, `specHash`,
  `ticketsSha256`, and `poolHash` = SHA-256 over the canonical manifest with
  `poolHash` removed.

Because `poolHash` covers `ticketsSha256`, one hash protects both files.
Tampering is caught at three independent layers:

| what changed                                         | caught by       |
| ---------------------------------------------------- | --------------- |
| any byte of the ticket table                         | `tickets-hash`  |
| the manifest (counts, aggregate, ids)                | `manifest-seal` |
| a ticket's recorded win, with the manifest re-sealed | `ticket-replay` |
| the spec the pool is played against                  | `spec-binding`  |

`loadPool` deliberately does **not** verify. A loader that refused to load a
tampered pool would make the tamper-detection gate untestable; verification is
`runPoolGates`' job and it runs every check even after one fails, so a pool with
three problems reports three.

## Consequences

- Pools are cheap to regenerate and reproducible from `(baseSeed, ticketCount)`,
  independent of thread count (fixed shards, as in the simulator).
- `PoolSource` draws without replacement, sequentially for audit or in a
  deterministic shuffle for play, and stamps `{mode:'pool', poolId, ticketIndex,
poolHash}` on every scenario — a client can never mistake a pooled round for a
  live-RNG one.
- Drawing a ticket costs a round replay (~microseconds) rather than a JSON
  parse. For 10⁶ tickets the full audit replay is a few seconds.
