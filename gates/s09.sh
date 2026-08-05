#!/usr/bin/env bash
# Gate s09 — Factory validation.
#
#   * three distinct briefs (different themes, volatilities, RTP targets, and
#     grid shapes — including one that is not 5x3) build end to end
#   * two markets each, six builds total, from a clean output tree
#   * fully autonomous: no prompts, no manual intervention
#   * every market gate green, every compliance package valid
#
# Emits docs/stage-reports/s09-metrics.json — wall-clock, self-healing
# iterations, and first-attempt gate pass rate. That file is the number
# management sees, so the gate produces it rather than anyone typing it.
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s09" "factory validation: 3 briefs, 6 market builds, fully autonomous"

OUT="$REPO_ROOT/tmp/s09"
CLI="$REPO_ROOT/packages/orchestrator/dist/cli.mjs"
METRICS="$REPO_ROOT/docs/stage-reports/s09-metrics.json"
BRIEFS="frost-vault tidepool-run emberwright"
SPINS=20000000

check_briefs_are_distinct() {
  node -e '
    const fs = require("node:fs");
    const briefs = process.argv.slice(1).map((id) => {
      const text = fs.readFileSync(`briefs/${id}.md`, "utf8");
      return JSON.parse(/```json\s*\n([\s\S]*?)\n```/.exec(text)[1]);
    });
    const problems = [];
    const distinct = (label, values) => {
      if (new Set(values).size !== values.length) problems.push(`${label} are not distinct: ${values.join(", ")}`);
    };
    distinct("themes", briefs.map((b) => b.art.themeId));
    distinct("volatilities", briefs.map((b) => b.math.volatility));
    distinct("rtp targets", briefs.map((b) => b.math.targetRtpBps));

    const grids = briefs.map((b) => `${b.grid.rows}x${b.grid.cols}`);
    if (!grids.some((g) => g !== "3x5")) problems.push("every brief is a 3x5 grid — the spec is untested off 5x3");
    if (new Set(grids).size < 2) problems.push(`grids are not varied: ${grids.join(", ")}`);
    if (!briefs.some((b) => !b.feature)) problems.push("no brief exercises the no-feature path");

    if (problems.length) { console.error(problems.map((p) => `  ${p}`).join("\n")); process.exit(1); }
    console.log(`3 briefs: grids ${grids.join(", ")}; volatilities ${briefs.map((b) => b.math.volatility).join(", ")}`);
  ' $BRIEFS || gate_fail "the briefs are not distinct enough to validate the factory"
}

build_all() {
  rm -rf "$OUT"
  local id
  for id in $BRIEFS; do
    node "$CLI" build --brief "briefs/$id.md" --out "$OUT" \
      --cross-check-spins "$SPINS" --fully-autonomous --quiet \
      || gate_fail "build failed for $id"
    gate_info "$id built"
  done
}

collect_metrics() {
  node -e '
    const fs = require("node:fs");
    const out = process.argv[1];
    const metricsPath = process.argv[2];
    const ids = process.argv.slice(3);

    const games = ids.map((id) => {
      const c = JSON.parse(fs.readFileSync(`${out}/${id}/compliance.json`, "utf8"));
      const provenance = fs.readFileSync(`${out}/${id}/provenance.jsonl`, "utf8")
        .trim().split("\n").map(JSON.parse);
      const healingIterations = c.healing.reduce((n, h) => n + h.attempts.length, 0);
      const gates = c.markets.flatMap((m) => m.gates);
      return {
        id,
        wallClockMs: c.builtAtWallClockMs,
        markets: c.markets.map((m) => ({ id: m.id, outcomeMode: m.outcomeMode, buildHash: m.buildHash })),
        rtp: c.rtpReports.map((r) => ({
          config: r.rtpConfig.id,
          targetBps: r.rtpConfig.targetRtpBps,
          analyticBps: r.analytic.rtpBps,
          inTolerance: r.analytic.inTolerance,
          crossCheckSigmas: r.crossCheck.sigmas,
          crossCheckAgrees: r.crossCheck.agrees,
        })),
        healingByStage: c.healing.map((h) => ({ stage: h.stage, iterations: h.attempts.length })),
        healingIterations,
        gatesTotal: gates.length,
        gatesPassed: gates.filter((g) => g.ok).length,
        provenanceEntries: provenance.length,
      };
    });

    const gatesTotal = games.reduce((n, g) => n + g.gatesTotal, 0);
    const gatesPassed = games.reduce((n, g) => n + g.gatesPassed, 0);
    const healing = games.reduce((n, g) => n + g.healingIterations, 0);
    const marketCount = games.reduce((n, g) => n + g.markets.length, 0);

    const metrics = {
      generatedBy: "gates/s09.sh",
      games,
      totals: {
        games: games.length,
        marketBuilds: marketCount,
        wallClockMs: games.reduce((n, g) => n + g.wallClockMs, 0),
        gatesTotal,
        gatesPassed,
        firstAttemptGatePassRate: gatesTotal ? gatesPassed / gatesTotal : 0,
        selfHealingIterations: healing,
      },
    };
    fs.writeFileSync(metricsPath, JSON.stringify(metrics, null, 2) + "\n");

    const problems = [];
    if (marketCount !== 6) problems.push(`expected 6 market builds, got ${marketCount}`);
    if (gatesPassed !== gatesTotal) problems.push(`${gatesTotal - gatesPassed} market gate(s) failed`);
    for (const g of games) {
      for (const r of g.rtp) {
        if (!r.inTolerance) problems.push(`${g.id}/${r.config} not in tolerance`);
        if (!r.crossCheckAgrees) problems.push(`${g.id}/${r.config} cross-check disagrees`);
      }
      if (new Set(g.markets.map((m) => m.buildHash)).size !== g.markets.length) {
        problems.push(`${g.id}: markets share a build hash`);
      }
    }
    if (problems.length) { console.error(problems.map((p) => `  ${p}`).join("\n")); process.exit(1); }

    console.log(
      `${games.length} games, ${marketCount} market builds, ` +
      `${gatesPassed}/${gatesTotal} gates on first attempt, ` +
      `${healing} self-healing iteration(s), ` +
      `${(metrics.totals.wallClockMs / 1000).toFixed(1)}s total`
    );
  ' "$OUT" "$METRICS" $BRIEFS || gate_fail "factory validation metrics did not check out"
  gate_info "metrics -> docs/stage-reports/s09-metrics.json"
}

run_step "briefs are distinct"      check_briefs_are_distinct
run_step "build orchestrator CLI"   pnpm --filter @slotforge/orchestrator build
run_step "6 builds, autonomous"     build_all
run_step "metrics + verification"   collect_metrics

gate_pass
