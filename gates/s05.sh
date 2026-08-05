#!/usr/bin/env bash
# Gate s05 — Presentation.
#
#   * the scenario player emits an event log that is an exact retelling of the
#     RoundScenario — asserted in Node (fast, exhaustive) and again in a real
#     browser through the Vite shell (the thing that actually ships)
#   * the golden corpus is present, bound to the current maths, and every seed
#     still exhibits the behaviour it was curated for
#   * zero console errors, zero failed requests, every asset slot returns 200
#   * DefaultDirector output is byte-identical across two independent loads
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s05" "presentation contract: scenario in, event log out"

install_browser() {
  # Idempotent; a no-op once the browser is cached.
  npx --yes playwright install chromium >/dev/null 2>&1 \
    || gate_fail "could not install the Playwright chromium build"
  gate_info "chromium ready"
}

check_fixture_pack() {
  local pack="$REPO_ROOT/packages/presentation/fixtures/classic-5x3/pack.json"
  [ -f "$pack" ] || gate_fail "fixture asset pack missing at $pack"
  local declared present
  declared=$(node -e "process.stdout.write(String(require('$pack').slots.length))")
  present=$(find "$REPO_ROOT/packages/presentation/fixtures/classic-5x3" -name '*.svg' | wc -l | tr -d ' ')
  [ "$declared" = "$present" ] \
    || gate_fail "pack.json declares $declared slots but $present svg files exist"
  gate_info "fixture pack: $declared slots"
}

run_step "presentation typechecks"   pnpm --filter @slotforge/presentation exec tsc --noEmit
run_step "fixture asset pack"        check_fixture_pack
run_step "golden corpus is current"  pnpm vitest run packages/presentation/test/golden.test.ts
run_step "contract suite (node)"     pnpm vitest run packages/presentation/test/contract.test.ts
run_step "playwright browser"        install_browser
run_step "contract suite (browser)"  npx playwright test e2e/presentation-contract.spec.ts

gate_pass
