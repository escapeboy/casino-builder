# SlotForge — conventions and working rules

Stack: pnpm workspace, TypeScript 5.9 strict, Node 22+, Zod v4, Vitest 3,
Playwright, PixiJS v8, tsup, Vite. See `mem:architecture` for the layering.

## Money and RTP are integers (ADR-0003)

- Cash: **minor units** (integers). Never a float.
- RTP: **basis points of 1%** — `targetRtpBps: 9650` is 96.50%, tolerance 5 bps.
- Paytable entries: **coin multipliers**, not money. `paysOn: 'line' | 'total'`
  picks the base (per-unit bet vs whole bet).
- Tolerance checks are done entirely in integers:
  `|win*10000 - target*bet| <= tolerance*bet`. No float touches a pass/fail path.

## Gate protocol (ADR-0002)

`gates/sNN.sh` sources `gates/_lib.sh`, wraps work in `run_step "desc" cmd`, ends
with `gate_pass`. The `ERR` trap names the failing step. `gates/run-all.sh`
discovers gates by glob; `gates/run-all.sh s04` runs one.

Rich failure detail is emitted by the *inner tool* as a
`SLOTFORGE_FAILURE {json}` line — never scraped from bash output.

**A gate is never weakened to make it pass.** If a gate is genuinely wrong, write
an ADR first, then change it (ADR-0006 is the worked example).

## Test placement — this matters

- Fast tests: `packages/*/test/**.test.ts`, run by `pnpm test` (~2.3 s total).
- **Heavy tests (10^8+ rounds): `*.slow.test.ts`**, excluded from the default
  vitest config, run only by their gate via `vitest.slow.config.ts`.
- Very heavy work (10^6-ticket pools) runs through a **CLI**, not Vitest —
  holding the event loop for ~30 s starves Vitest's reporter RPC and produced a
  spurious `Timeout calling "onTaskUpdate"`.
- Gate s00 **fails on `_*.test.ts`** (scratch files). A leftover scratch test once
  made `pnpm ci:all` take 5.6 minutes instead of 2.3 seconds.

## Operational traps (all hit for real)

- **`math` needs a build before simulating**: `pnpm --filter @slotforge/math build`
  produces `dist/simulate-worker.mjs`, `tune-cli.mjs`, `pool-cli.mjs`. The worker
  is a bundle because Node cannot load the workspace's extensionless TS imports.
- **Never run two heavy math jobs at once.** Gate s03 plus a concurrent
  `pnpm ci:all` got OOM-killed (exit 137). Both saturate ~12 workers.
- **Vite binds `127.0.0.1` explicitly.** `localhost` resolves IPv6-first on
  Node 17+, and Playwright polls `127.0.0.1` — leaving it implicit made the
  browser gate time out on a server that was already up on `::1`.
- Beware `cd` in Bash calls: the working directory persists between tool calls.

## Regenerating review artifacts

Both are deliberate, explicit-flag operations that produce a reviewable diff:

- `SLOTFORGE_UPDATE_GOLDEN=1` — the 50-case golden corpus.
- `SLOTFORGE_UPDATE_VISUAL=1` — the 8 visual baselines.

**Look at regenerated visual baselines before committing them.** A baseline
records what you accept; the first set silently enshrined two rendering bugs
(clipped symbol labels, a banner cutting through the reel frame).

## Style

- Strict TS: `noUncheckedIndexedAccess`, `verbatimModuleSyntax`,
  `noUnusedLocals/Parameters`. `no-explicit-any` is an error in package code.
- Comments explain *why* (a hidden constraint, a measured number), not *what*.
- Prefer deriving test expectations from the spec over hardcoding them — two
  assertions went stale the moment `minimal-3x3`'s paytable was rebalanced.
