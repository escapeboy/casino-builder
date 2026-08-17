#!/usr/bin/env bash
# Gate s00 — Scaffold.
#
#   * dependencies install reproducibly
#   * typecheck + lint + test are green across every package (`pnpm ci:all`)
#   * the gate runner convention holds (every sNN.sh executable, sources _lib.sh)
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s00" "scaffold: install, ci:all, gate-runner convention"

gate_require_cmd pnpm
gate_require_cmd node

check_node_major() {
  local major
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 22 ] || gate_fail "Node >= 22 required, found $(node -v)"
  gate_info "node $(node -v), pnpm $(pnpm -v)"
}

install_deps() {
  if [ -f pnpm-lock.yaml ]; then
    pnpm install --frozen-lockfile
  else
    gate_warn "no pnpm-lock.yaml yet — installing without --frozen-lockfile"
    pnpm install
  fi
}

check_gate_convention() {
  local bad=0 g name
  for g in "$REPO_ROOT"/gates/s[0-9][0-9].sh; do
    [ -e "$g" ] || continue
    name="$(basename "$g")"
    if [ ! -x "$g" ]; then
      gate_warn "$name is not executable"
      bad=1
    fi
    if ! head -n 1 "$g" | grep -q '^#!/usr/bin/env bash$'; then
      gate_warn "$name is missing the bash shebang"
      bad=1
    fi
    if ! grep -q '_lib.sh' "$g"; then
      gate_warn "$name does not source gates/_lib.sh"
      bad=1
    fi
  done
  [ -x "$REPO_ROOT/gates/run-all.sh" ] || { gate_warn "run-all.sh is not executable"; bad=1; }
  [ "$bad" -eq 0 ] || gate_fail "gate-runner convention violated (see warnings above)"
  gate_info "gate convention OK"
}

check_workspace_layout() {
  local missing=0 p
  for p in spec engine-core math presentation asset-pipeline orchestrator; do
    [ -f "$REPO_ROOT/packages/$p/package.json" ] || { gate_warn "missing packages/$p"; missing=1; }
    [ -f "$REPO_ROOT/packages/$p/src/index.ts" ] || { gate_warn "missing packages/$p/src/index.ts"; missing=1; }
  done
  [ "$missing" -eq 0 ] || gate_fail "workspace layout incomplete"
  gate_info "6 packages present"
}

# A scratch test that survives into `pnpm test` silently turns a 3-second CI
# loop into a 6-minute one. A leftover `_tune.test.ts` did exactly that.
check_no_scratch_tests() {
  local strays
  strays=$(find "$REPO_ROOT/packages" -path '*/test/*' -name '_*.test.ts' | sed "s|$REPO_ROOT/||")
  if [ -n "$strays" ]; then
    gate_warn "scratch test files found:"
    echo "$strays" | while read -r f; do gate_warn "  $f"; done
    gate_fail "underscore-prefixed test files are scratch; delete them or move heavy work to vitest.slow.config.ts"
  fi
  gate_info "no scratch test files"
}

run_step "node/pnpm versions"        check_node_major
run_step "pnpm install"              install_deps
run_step "workspace layout"          check_workspace_layout
run_step "pnpm ci:all"               pnpm ci:all
# `format:check` shipped in package.json and no gate ever called it, so it had
# never once passed — 138 files out of style, including files nobody had
# touched. A declared check nothing runs is not a check.
run_step "pnpm format:check"         pnpm format:check
run_step "no scratch tests"          check_no_scratch_tests
run_step "gate-runner convention"    check_gate_convention

gate_pass
