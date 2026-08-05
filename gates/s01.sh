#!/usr/bin/env bash
# Gate s01 — GameSpec.
#
#   * both example specs validate
#   * every registered semantic rule has a negative case pinning its localized
#     error path, and every negative case names a rule that exists
#     (the suite asserts registry/test parity in both directions)
#   * at least 15 negative cases exist, per the brief
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s01" "GameSpec schema + semantic validation"

check_examples_present() {
  local missing=0 f
  for f in examples/classic-5x3.json examples/minimal-3x3.json; do
    [ -f "$REPO_ROOT/$f" ] || { gate_warn "missing $f"; missing=1; }
    node -e "JSON.parse(require('node:fs').readFileSync('$f','utf8'))" \
      || gate_fail "$f is not valid JSON"
  done
  [ "$missing" -eq 0 ] || gate_fail "example specs are missing"
  gate_info "2 example specs present and parseable"
}

run_step "example specs present"        check_examples_present
run_step "spec package typechecks"      pnpm --filter @slotforge/spec exec tsc --noEmit
run_step "spec suite (schema+semantic)" pnpm vitest run packages/spec

gate_pass
