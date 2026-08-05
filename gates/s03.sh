#!/usr/bin/env bash
# Gate s03 — Simulator + RTP tuner.
#
#   * simulation is deterministic and independent of thread count
#   * throughput clears the 2M spins/min floor
#   * the tuner drives a deliberately detuned classic-5x3 back to 96.50% +/- 0.05%
#     within 50 iterations, coarse phase at 10^7 spins/iteration
#   * final verification runs on a *different* seed, at a sample size where
#     +/-0.05% is a >=3 sigma claim rather than a restatement of the noise
#     (ADR-0006)
#   * the RTP report schema-validates and states its own error bar
#
# This gate is slow by construction (see ADR-0006): a 10^9-round verification is
# ~2.3 minutes at the measured 431M rounds/min. That is the honest price of the
# tolerance the brief asks for.
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s03" "simulator throughput + deterministic RTP convergence"

check_worker_bundle() {
  [ -f "$REPO_ROOT/packages/math/dist/simulate-worker.mjs" ] \
    || gate_fail "simulation worker bundle missing after build"
  gate_info "worker bundle built"
}

run_step "build math bundles"        pnpm --filter @slotforge/math build
run_step "worker bundle present"     check_worker_bundle
run_step "math typechecks"           pnpm --filter @slotforge/math exec tsc --noEmit
run_step "simulator + strip suite"   pnpm vitest run packages/math/test/math.test.ts
run_step "tuner convergence (slow)"  pnpm vitest run -c vitest.slow.config.ts packages/math/test/tuner.slow.test.ts

gate_pass
