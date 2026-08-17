#!/usr/bin/env bash
# Gate s06 — Full verification harness.
#
#   * 50-case golden corpus: every RoundScenario and event log replays
#     byte-identically from its seed, and each case still exhibits the behaviour
#     it was curated for
#   * visual regression over 8 canonical states, pixelmatch at a 0.1% threshold
#   * visual regression over every *game type* — six draw kinds, four pay modes,
#     instant-win, cascades and hold-and-spin — photographed from real factory
#     output, with a parity check that reads the kinds off the schema so a new
#     one fails this gate until it has a baseline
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
  local label="$1" dir="$2" least="$3"
  [ -d "$dir" ] || gate_fail "no $label baselines — generate with SLOTFORGE_UPDATE_VISUAL=1"
  local count distinct
  count=$(find "$dir" -maxdepth 1 -name '*.png' | wc -l | tr -d ' ')
  [ "$count" -ge "$least" ] || gate_fail "expected at least $least $label baselines, found $count"
  # Identical baselines would mean the seek machinery is not actually producing
  # different frames, and the whole visual gate would be vacuous.
  distinct=$(shasum -a 256 "$dir"/*.png | awk '{print $1}' | sort -u | wc -l | tr -d ' ')
  [ "$distinct" -eq "$count" ] \
    || gate_fail "only $distinct of $count $label baselines are distinct frames"
  gate_info "$count distinct $label baselines"
}

check_all_baselines() {
  check_baselines "canonical-state" "$REPO_ROOT/e2e/visual/baselines" 8
  check_baselines "game-type" "$REPO_ROOT/e2e/visual/baselines/game-types" 13
}

# --- visual fixtures -------------------------------------------------------
#
# Real factory output, so what the gate photographs is what the factory ships.
#
# Every game type here was built, certified and released without a single gate
# ever rendering it — the canonical-state suite loads the default spec and has
# never loaded anything else. What that hid: a wheel with no wheel drawn, bingo
# showing the caller's board instead of the card, baccarat as a row of six bare
# digits, and megaways reels hanging from the top of an oversized frame. None of
# those is a number, so no maths gate could ever have caught one.
FIXTURE_GAMES="frost-vault nightjar-bazaar lichen-and-lead kilnwright quarry-and-quartz tallow-and-tin foil-and-flame harbour-ledger verdigris-wheel marble-orbit bone-and-salt parish-hall salt-and-shoe"
# Enough for the three measured mechanics to certify at all — ADR-0006 sizes the
# sample from the tolerance and refuses anything smaller — and no more. These
# builds exist to be photographed; their maths is s08 and s09's business.
FIXTURE_SPINS=4000000

build_fixtures() {
  pnpm --filter @slotforge/orchestrator build >/dev/null \
    || gate_fail "could not build the orchestrator CLI"
  local id
  for id in $FIXTURE_GAMES; do
    # `--art cached`, not the stub. The whole point of this suite is that what
    # is photographed is what the factory ships, and what ships is the generated
    # pack — committed under `art-cache/` (ADR-0011), so this stays offline,
    # free and byte-identical. A missing theme fails here, which is correct:
    # a game type nobody has drawn art for is not one this gate can vouch for.
    node "$REPO_ROOT/packages/orchestrator/dist/cli.mjs" build --brief "briefs/$id.md" \
      --out "$REPO_ROOT/games" --cross-check-spins "$FIXTURE_SPINS" \
      --art cached --art-cache "$REPO_ROOT/art-cache" \
      --fully-autonomous --quiet >/dev/null \
      || gate_fail "could not build the visual fixture $id"
  done
  gate_info "$(echo "$FIXTURE_GAMES" | wc -w | tr -d ' ') fixture games built"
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
game_type_visual_check() { npx playwright test e2e/game-type-visual.spec.ts; }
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
run_step "visual baselines present"  check_all_baselines
run_step "playwright browser"        install_browser
run_step "presentation contract"     contract_check
run_step "visual regression"         visual_check
# Before the fixture builds, not after. The performance smoke asserts a 60 fps
# median in *real time*, so it measures the machine as much as the renderer, and
# this gate now spends about eighty seconds of CPU building thirteen games. The
# measurement is taken before that step so this gate's own new work is not part
# of what it times.
#
# It does not make the number stable, and that was worth finding out rather than
# assuming: moving it changed 19.2 ms to 19.7 ms. The drift comes from the whole
# run-all sequence ahead of s06, not from these builds. Measured on one machine:
# ~16 ms and green when s06 runs alone, 19–25 ms and red at the tail of a full
# run. Same code both times.
#
# The threshold is untouched, and should stay untouched until someone decides
# what this test is for — a 60 fps assertion in real time cannot distinguish a
# slow renderer from a busy machine, and right now it is reporting the second.
run_step "assets + performance"      npx playwright test e2e/quality.spec.ts
run_step "visual fixture games"      build_fixtures
run_step "every game type rendered"  game_type_visual_check
run_step "fault: corrupted texture"  fault_texture
run_step "fault: corrupted payout"   fault_payout

gate_pass
