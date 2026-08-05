#!/usr/bin/env bash
# Gate s03 — RTP: exact computation, independently cross-checked.
#
#   * the analytic model agrees with a 5x10^8-round simulation to within 3 sigma
#     of that simulation — at that sample size, a systematic model error cannot
#     hide behind sampling noise
#   * the tuner drives a deliberately detuned spec back inside tolerance, and the
#     shipped specs are in tolerance as committed
#   * simulation throughput clears the 2M spins/min floor, and results do not
#     depend on thread count
#   * the RTP report schema-validates and states the sigma distance between the
#     computed figure and the measured one
#
# RTP is now *computed* (ADR-0009), so the tolerance is an arithmetic claim
# rather than a statistical one. Simulation is retained only as the independent
# verifier; it is never the search signal.
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s03" "RTP: analytic objective, simulated cross-check"

check_worker_bundle() {
  [ -f "$REPO_ROOT/packages/math/dist/simulate-worker.mjs" ] \
    || gate_fail "simulation worker bundle missing after build"
  [ -f "$REPO_ROOT/packages/math/dist/tune-cli.mjs" ] \
    || gate_fail "tune-cli bundle missing after build"
  gate_info "worker and CLI bundles built"
}

# Every shipped spec must already be in tolerance as committed — a repo whose
# own examples are off target cannot be trusted to tune anything else.
check_shipped_specs() {
  local spec
  for spec in examples/classic-5x3.json examples/minimal-3x3.json; do
    node "$REPO_ROOT/packages/math/dist/tune-cli.mjs" --spec "$spec" --quiet \
      --cross-check-spins 100000000 \
      || gate_fail "shipped spec $spec is not in tolerance"
    gate_info "$spec in tolerance, cross-check agrees"
  done
}

run_step "build math bundles"          pnpm --filter @slotforge/math build
run_step "bundles present"             check_worker_bundle
run_step "math typechecks"             pnpm --filter @slotforge/math exec tsc --noEmit
run_step "simulator + strip suite"     pnpm vitest run packages/math/test/math.test.ts
run_step "analytic suite"              pnpm vitest run packages/math/test/analytic.test.ts
run_step "analytic tuner convergence"  pnpm vitest run packages/math/test/analytic-tuner.test.ts
run_step "shipped specs in tolerance"  check_shipped_specs
run_step "analytic exactness (slow)"   pnpm vitest run -c vitest.slow.config.ts packages/math/test/analytic-verify.slow.test.ts

gate_pass
