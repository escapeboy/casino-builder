#!/usr/bin/env bash
# Runs every existing gate in ascending order.
#
# Usage:
#   gates/run-all.sh              # run all gates, stop at first red
#   gates/run-all.sh s03          # run a single gate
#   SLOTFORGE_GATES_CONTINUE=1 gates/run-all.sh   # run all, report at the end
#
# Written for bash 3.2 (stock macOS) — no mapfile, no associative arrays.
set -Eeuo pipefail

GATES_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$GATES_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [ -t 1 ]; then
  C_RED=$'\033[31m'; C_GRN=$'\033[32m'; C_BLD=$'\033[1m'; C_RST=$'\033[0m'
else
  C_RED=''; C_GRN=''; C_BLD=''; C_RST=''
fi

CONTINUE="${SLOTFORGE_GATES_CONTINUE:-0}"
ONLY="${1:-}"

PASSED=''
FAILED=''
N_PASS=0
N_FAIL=0
START_ALL=$SECONDS

FOUND=0
for gate in "$GATES_DIR"/s[0-9][0-9].sh; do
  [ -e "$gate" ] || continue
  FOUND=$((FOUND + 1))
  name="$(basename "$gate" .sh)"

  if [ -n "$ONLY" ] && [ "$name" != "$ONLY" ]; then
    continue
  fi

  if [ ! -x "$gate" ]; then
    printf '%srun-all: %s is not executable%s\n' "$C_RED" "$name" "$C_RST" >&2
    FAILED="$FAILED  ${C_RED}FAIL${C_RST}  $name (not executable)"$'\n'
    N_FAIL=$((N_FAIL + 1))
    [ "$CONTINUE" = "1" ] || break
    continue
  fi

  start=$SECONDS
  if "$gate"; then
    PASSED="$PASSED  ${C_GRN}PASS${C_RST}  $name ($((SECONDS - start))s)"$'\n'
    N_PASS=$((N_PASS + 1))
  else
    FAILED="$FAILED  ${C_RED}FAIL${C_RST}  $name ($((SECONDS - start))s)"$'\n'
    N_FAIL=$((N_FAIL + 1))
    [ "$CONTINUE" = "1" ] || break
  fi
done

if [ "$FOUND" -eq 0 ]; then
  echo "run-all: no gates found in $GATES_DIR" >&2
  exit 1
fi

if [ -n "$ONLY" ] && [ $((N_PASS + N_FAIL)) -eq 0 ]; then
  echo "run-all: no gate named '$ONLY'" >&2
  exit 1
fi

printf '\n%s══ gate summary ══%s  (%ss total)\n' "$C_BLD" "$C_RST" "$((SECONDS - START_ALL))"
printf '%s' "$PASSED"
printf '%s' "$FAILED"

if [ "$N_FAIL" -gt 0 ]; then
  printf '%s%d gate(s) red%s\n' "$C_RED" "$N_FAIL" "$C_RST"
  exit 1
fi
printf '%sall %d gate(s) green%s\n' "$C_GRN" "$N_PASS" "$C_RST"
