#!/usr/bin/env bash
# Gate s04 — Pools (market outcome modes).
#
#   * a 10^6-ticket pool generates, seals and loads
#   * every pool gate passes: manifest seal, ticket hash, spec binding, ticket
#     uniqueness, per-ticket replay, aggregate reproduction, aggregate RTP in
#     tolerance, max-win presence, cap compliance, manifest stats
#   * drawing every ticket through PoolSource reproduces the manifest aggregate
#     exactly (not approximately)
#   * flipping one byte of the ticket table fails verification
#
# The heavy work runs through `pool-cli`, the same binary the orchestrator
# shells out to in S8 — so this gate exercises the shipped path, not a
# test-only reimplementation of it.
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s04" "pool generation, integrity and replay"

POOL_DIR="$REPO_ROOT/tmp/pools"
POOL_ID="classic-5x3-us-class2"
MANIFEST="$POOL_DIR/$POOL_ID.manifest.json"
TICKETS="$POOL_DIR/$POOL_ID.tickets.bin"
SPEC="$REPO_ROOT/examples/classic-5x3.json"
CLI="$REPO_ROOT/packages/math/dist/pool-cli.mjs"

generate_pool() {
  rm -rf "$POOL_DIR"
  node "$CLI" generate --spec "$SPEC" --config standard-9650 \
    --pool-id "$POOL_ID" --count 1000000 --out "$POOL_DIR"
}

verify_pool() {
  node "$CLI" verify --spec "$SPEC" --manifest "$MANIFEST"
}

# A gate that only ever sees a good pool proves nothing about detection.
check_tamper_detected() {
  local victim=$((16 + 500000 * 40 + 7))   # inside ticket 500,000's seed
  node -e '
    const fs = require("node:fs");
    const path = process.argv[1];
    const at = Number(process.argv[2]);
    const buf = fs.readFileSync(path);
    buf[at] ^= 0x01;
    fs.writeFileSync(path, buf);
  ' "$TICKETS" "$victim"

  if node "$CLI" verify --spec "$SPEC" --manifest "$MANIFEST" >/dev/null 2>&1; then
    gate_fail "a flipped byte in the ticket table was NOT detected"
  fi
  gate_info "one flipped byte -> verification fails, as required"
  rm -rf "$POOL_DIR"
}

run_step "build math bundles"        pnpm --filter @slotforge/math build
run_step "math typechecks"           pnpm --filter @slotforge/math exec tsc --noEmit
run_step "pool unit suite"           pnpm vitest run packages/math/test/pool.test.ts
run_step "generate 10^6 tickets"     generate_pool
run_step "verify pool gates"         verify_pool
run_step "tamper detection"          check_tamper_detected

gate_pass
