# ADR-0002 — Gate protocol

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S0
- **Deciders:** architect

## Context

Constitution #3 says gates are executable and #6 says failures must produce a
_structured, localized_ report that the self-healing loop (S8) can act on. Those
two requirements pull in opposite directions: a bare `set -e` script is trivially
executable but tells you only "exit 1", which is useless as a repair signal.

## Decision

A gate is an executable `gates/sNN.sh` that:

1. Sources `gates/_lib.sh` and calls `gate_begin "sNN" "<summary>"`.
2. Wraps every meaningful unit of work in `run_step "<description>" <cmd>`.
   `run_step` records the description in `GATE_FAILED_STEP` _before_ running, so
   the `ERR` trap can name the exact step that died.
3. Ends with `gate_pass` (exit 0) or dies via the trap / explicit `gate_fail`.

`gates/run-all.sh` discovers `s[0-9][0-9].sh` by glob, runs them in ascending
order, and stops at the first red gate (`SLOTFORGE_GATES_CONTINUE=1` switches to
report-everything mode). It takes an optional single-gate argument
(`gates/run-all.sh s03`).

Machine-readable failure detail is **not** carried in the shell layer. Shell
reports `{gate, step, exit code}`; anything richer (`{check, location, expected,
actual, suggestedFix}` per constitution #6) is emitted by the Node/Vitest process
the step invokes, as JSON on stdout under a `SLOTFORGE_FAILURE` marker line.
Rationale: bash cannot describe "symbol H1 on reel 3 is missing from the
paytable"; the tool that found it can.

`s00` additionally asserts the convention itself — every gate is executable, has
the `#!/usr/bin/env bash` shebang, and sources `_lib.sh`. A gate that forgets the
protocol fails S0.

## Consequences

- Gates stay greppable and runnable by hand, one file per stage.
- The self-healing loop parses structured failures from the inner tool, not from
  bash output scraping.
- Written for **bash 3.2** (stock macOS): no `mapfile`, no associative arrays, no
  `${var,,}`. Verified on the dev host; CI runners with bash 5 are a superset.

## Non-negotiable

Weakening a gate to make it pass is forbidden (constitution #3). If a gate is
genuinely wrong, the fix is an ADR in `docs/decisions/` explaining why, then the
gate change — in that order.
