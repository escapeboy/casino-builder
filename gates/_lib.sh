#!/usr/bin/env bash
# Shared helpers for SlotForge gates.
#
# Contract (constitution #3): a gate is an executable script `gates/sNN.sh`.
# Exit 0 = pass, any non-zero = fail. Gates never print a pass for work they
# did not actually run — a skipped step is a failure, not a pass.

set -Eeuo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export REPO_ROOT

# ANSI only when attached to a terminal.
if [ -t 1 ]; then
  C_RED=$'\033[31m'; C_GRN=$'\033[32m'; C_YEL=$'\033[33m'; C_DIM=$'\033[2m'; C_RST=$'\033[0m'
else
  C_RED=''; C_GRN=''; C_YEL=''; C_DIM=''; C_RST=''
fi

GATE_ID="${GATE_ID:-unknown}"
GATE_NAME="${GATE_NAME:-unnamed}"
GATE_STEP_INDEX=0
GATE_FAILED_STEP=""

gate_begin() {
  GATE_ID="$1"
  GATE_NAME="$2"
  printf '\n%s┌─ gate %s — %s%s\n' "$C_DIM" "$GATE_ID" "$GATE_NAME" "$C_RST"
  trap 'gate_on_error $?' ERR
}

gate_on_error() {
  local code="$1"
  printf '%s└─ GATE %s FAILED%s (step: %s, exit %s)\n' \
    "$C_RED" "$GATE_ID" "$C_RST" "${GATE_FAILED_STEP:-<unknown>}" "$code"
  exit "$code"
}

# run_step "human description" cmd args...
run_step() {
  local desc="$1"; shift
  GATE_STEP_INDEX=$((GATE_STEP_INDEX + 1))
  GATE_FAILED_STEP="$desc"
  printf '%s│  [%s.%d] %s%s\n' "$C_DIM" "$GATE_ID" "$GATE_STEP_INDEX" "$desc" "$C_RST"
  "$@"
}

gate_info() {
  printf '%s│      %s%s\n' "$C_DIM" "$*" "$C_RST"
}

gate_warn() {
  printf '%s│  !   %s%s\n' "$C_YEL" "$*" "$C_RST"
}

# gate_fail "reason" — explicit, localized failure.
gate_fail() {
  printf '%s│  ✗   %s%s\n' "$C_RED" "$*" "$C_RST"
  GATE_FAILED_STEP="${GATE_FAILED_STEP:-explicit gate_fail}"
  exit 1
}

gate_pass() {
  trap - ERR
  printf '%s└─ gate %s PASSED%s\n' "$C_GRN" "$GATE_ID" "$C_RST"
  exit 0
}

# Require a command to exist before relying on it.
gate_require_cmd() {
  command -v "$1" >/dev/null 2>&1 || gate_fail "required command not found: $1"
}
