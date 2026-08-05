#!/usr/bin/env bash
# Gate s06 — Full verification harness.
#
#   * 50-case golden corpus: every RoundScenario and event log replays
#     byte-identically from its seed, and each case still exhibits the behaviour
#     it was curated for
#   * visual regression over 8 canonical states, pixelmatch at a 0.1% threshold
#   * asset load audit: every declared slot 200s, no WebGL errors, texture
#     budget respected, and a missing pack fails loudly rather than silently
#   * performance smoke: 60 fps median in real time, JS heap under ceiling
#   * fault injection: a corrupted texture and a corrupted payout each fail the
#     gate that should catch them — and the texture fault leaves the maths
#     gates green, which is what makes the localization claim meaningful
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

# A fault left applied would poison every later run, so revert unconditionally.
trap 'node tools/inject-fault.mjs revert-all >/dev/null 2>&1 || true' EXIT

gate_begin "s06" "verification harness: golden corpus, pixels, assets, perf, fault injection"

install_browser() {
  npx --yes playwright install chromium >/dev/null 2>&1 \
    || gate_fail "could not install the Playwright chromium build"
  gate_info "chromium ready"
}

check_baselines() {
  local dir="$REPO_ROOT/e2e/visual/baselines"
  [ -d "$dir" ] || gate_fail "no visual baselines — generate with SLOTFORGE_UPDATE_VISUAL=1"
  local count distinct
  count=$(find "$dir" -name '*.png' | wc -l | tr -d ' ')
  [ "$count" -ge 8 ] || gate_fail "expected at least 8 visual baselines, found $count"
  # Identical baselines would mean the seek machinery is not actually producing
  # different frames, and the whole visual gate would be vacuous.
  distinct=$(shasum -a 256 "$dir"/*.png | awk '{print $1}' | sort -u | wc -l | tr -d ' ')
  [ "$distinct" -eq "$count" ] \
    || gate_fail "only $distinct of $count visual baselines are distinct frames"
  gate_info "$count distinct visual baselines"
}

# --- fault injection -------------------------------------------------------
#
# `expect_fail` inverts the exit status: the point is that the check *does not*
# pass while the fault is present.

expect_fail() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    gate_fail "$label did NOT fail under an injected fault — the check is vacuous"
  fi
  gate_info "$label failed, as required"
}

expect_pass() {
  local label="$1"; shift
  "$@" >/dev/null 2>&1 || gate_fail "$label failed under a fault it should be indifferent to"
  gate_info "$label still passes"
}

golden_check() { pnpm vitest run packages/presentation/test/golden.test.ts; }
visual_check() { npx playwright test e2e/visual-regression.spec.ts; }
contract_check() { npx playwright test e2e/presentation-contract.spec.ts; }

fault_texture() {
  node tools/inject-fault.mjs apply texture
  expect_fail "visual regression"        visual_check
  # The localization claim: repainting a symbol changes no number, so nothing
  # that checks numbers should notice.
  expect_pass "golden corpus"            golden_check
  expect_pass "presentation contract"    contract_check
  node tools/inject-fault.mjs revert texture
}

# What each gate can and cannot see.
#
# The two fault classes land on **disjoint** sets of gates, which is a sharper
# localization result than "exactly one gate each":
#
#   texture fault (pixels, no numbers) -> visual fails; golden + contract pass
#   payout  fault (numbers, no pixels) -> golden + contract fail; visual passes
#
# Visual regression cannot see a payout change: the only visible difference is a
# couple of glyphs in the win readout, far below the 0.1% pixel threshold. It is
# not the gate for numeric correctness and this proves it.
#
# The contract spec fails on its *pinned golden totals*, not on a contract
# violation — `verifyEventLog` still returns clean, because the event log and
# the scenario both come from the same corrupted spec and agree with each other
# perfectly while being wrong together. Consistency checks cannot catch a bad
# paytable; only a record of what the numbers used to be can. That is what the
# golden corpus is for.
fault_payout() {
  node tools/inject-fault.mjs apply payout
  expect_fail "golden corpus"            golden_check
  expect_fail "presentation contract"    contract_check
  expect_pass "visual regression"        visual_check
  node tools/inject-fault.mjs revert payout
}

run_step "presentation typechecks"   pnpm --filter @slotforge/presentation exec tsc --noEmit
run_step "golden corpus (50 cases)"  golden_check
run_step "visual baselines present"  check_baselines
run_step "playwright browser"        install_browser
run_step "presentation contract"     contract_check
run_step "visual regression"         visual_check
run_step "assets + performance"      npx playwright test e2e/quality.spec.ts
run_step "fault: corrupted texture"  fault_texture
run_step "fault: corrupted payout"   fault_payout

gate_pass
