#!/usr/bin/env bash
# Gate s08 — Orchestrator.
#
#   * `slotforge build --spec examples/classic-5x3.json --market UKGC,US-CLASS2`
#     completes with zero manual intervention
#   * UKGC is live-rng, US-CLASS2 is pool-backed, and the two produce different
#     build hashes — the outcome-source fork is real, not cosmetic
#   * every market gate passes and the compliance package validates
#   * a brief builds end to end, proving the brief -> game path
#   * injecting a deliberate strip error triggers **exactly one** self-healing
#     iteration in the maths stage, and the build still converges
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s08" "orchestrator: brief or spec in, market builds out"

OUT="$REPO_ROOT/tmp/s08"
CLI="$REPO_ROOT/packages/orchestrator/dist/cli.mjs"
# Smaller than a release cross-check: the analytic figure is exact (ADR-0009),
# so simulation here only has to fail to contradict it.
SPINS=20000000

trap 'rm -rf "$OUT"' EXIT

build_spec() {
  rm -rf "$OUT"
  node "$CLI" build --spec examples/classic-5x3.json --market UKGC,US-CLASS2 \
    --out "$OUT" --cross-check-spins "$SPINS" --fully-autonomous
}

build_brief() {
  node "$CLI" build --brief briefs/frost-vault.md \
    --out "$OUT" --cross-check-spins "$SPINS" --fully-autonomous
}

check_artifacts() {
  local dir="$OUT/classic-5x3"
  local f
  for f in spec.json compliance.json provenance.jsonl assets/pack.json \
           UKGC/build.json US-CLASS2/build.json; do
    [ -f "$dir/$f" ] || gate_fail "missing build artefact: $f"
  done

  node -e '
    const fs = require("node:fs");
    const dir = process.argv[1];
    const c = JSON.parse(fs.readFileSync(`${dir}/compliance.json`, "utf8"));
    const problems = [];

    if (c.packageVersion !== "slotforge-compliance/1") problems.push("bad packageVersion");
    if (!/^[0-9a-f]{64}$/.test(c.specHash)) problems.push("bad specHash");
    if (!/^[0-9a-f]{64}$/.test(c.packHash)) problems.push("bad packHash");
    if (c.rtpReports.length !== 1) problems.push("expected one rtp report");
    for (const r of c.rtpReports) {
      if (!r.analytic.inTolerance) problems.push(`${r.rtpConfig.id} not in tolerance`);
      if (!r.crossCheck.agrees) problems.push(`${r.rtpConfig.id} cross-check disagrees`);
      if (r.analytic.excludesMaxWinCap !== true) problems.push("report hides the cap exclusion");
    }

    const byId = Object.fromEntries(c.markets.map((m) => [m.id, m]));
    if (byId["UKGC"]?.outcomeMode !== "live-rng") problems.push("UKGC is not live-rng");
    if (byId["US-CLASS2"]?.outcomeMode !== "pool") problems.push("US-CLASS2 is not pool-backed");
    if (byId["UKGC"]?.poolHash !== null) problems.push("a live-rng market shipped a pool");
    if (!byId["US-CLASS2"]?.poolHash) problems.push("the pool market shipped no pool");
    if (byId["UKGC"]?.buildHash === byId["US-CLASS2"]?.buildHash) {
      problems.push("both markets produced the same build hash");
    }
    for (const m of c.markets) {
      const failed = m.gates.filter((g) => !g.ok);
      if (failed.length) problems.push(`${m.id}: ${failed.map((g) => g.check).join(", ")}`);
    }

    // Provenance must be a complete, ordered record of the pipeline.
    const lines = fs.readFileSync(`${dir}/provenance.jsonl`, "utf8").trim().split("\n").map(JSON.parse);
    for (const stage of ["author", "validate", "math", "assets", "market", "compliance"]) {
      if (!lines.some((l) => l.stage === stage)) problems.push(`provenance missing ${stage}`);
    }
    if (lines.some((l, i) => l.seq !== i)) problems.push("provenance is out of order");

    if (problems.length) {
      console.error(problems.map((p) => `  ${p}`).join("\n"));
      process.exit(1);
    }
    console.log(`compliance package validates (${c.markets.length} markets, ${lines.length} provenance entries)`);
  ' "$dir" || gate_fail "the compliance package did not validate"
}

# The self-healing condition, run through the shipped binary rather than a test
# harness: strip the scatter off all but one reel and require the build to
# recover in exactly one iteration.
check_self_healing() {
  local broken="$OUT/broken-spec.json"
  node -e '
    const fs = require("node:fs");
    const spec = JSON.parse(fs.readFileSync("examples/classic-5x3.json", "utf8"));
    for (const c of spec.math.rtpConfigs) {
      c.baseStrips = c.baseStrips.map((strip, reel) =>
        reel === 0 ? strip : strip.map((s) => (s === "SC" ? "J" : s)));
    }
    fs.writeFileSync(process.argv[1], JSON.stringify(spec, null, 2));
  ' "$broken"

  local log="$OUT/healing.log"
  node "$CLI" build --spec "$broken" --market UKGC --out "$OUT/healed" \
    --cross-check-spins "$SPINS" --fully-autonomous > "$log" 2>&1 \
    || { cat "$log"; gate_fail "the build did not recover from the injected strip error"; }

  local iterations
  iterations=$(grep -c 'self-heal' "$log" || true)
  [ "$iterations" -eq 1 ] \
    || { grep 'self-heal' "$log" || true; gate_fail "expected exactly 1 self-healing iteration, saw $iterations"; }
  grep -q 'FEATURE_TRIGGER_UNREACHABLE\|trigger symbol' "$log" \
    || gate_fail "the healing iteration did not name the injected fault"
  gate_info "recovered in exactly one self-healing iteration"
}

run_step "orchestrator typechecks"   pnpm --filter @slotforge/orchestrator exec tsc --noEmit
run_step "build orchestrator CLI"    pnpm --filter @slotforge/orchestrator build
run_step "orchestrator suite"        pnpm vitest run packages/orchestrator
run_step "build from a spec"         build_spec
run_step "artifacts + compliance"    check_artifacts
run_step "build from a brief"        build_brief
run_step "self-healing"              check_self_healing

gate_pass
