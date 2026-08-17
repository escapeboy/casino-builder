#!/usr/bin/env bash
# Gate s09 — Factory validation.
#
#   * fifteen distinct briefs (different themes, volatilities, RTP targets, grid
#     shapes, game types and draw kinds) build end to end
#   * two markets each, thirty builds total, from a clean output tree
#   * fully autonomous: no prompts, no manual intervention
#   * every market gate green, every compliance package valid
#
# Emits docs/stage-reports/s09-metrics.json — wall-clock, self-healing
# iterations, and first-attempt gate pass rate. That file is the number
# management sees, so the gate produces it rather than anyone typing it.
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s09" "factory validation: 15 briefs, 30 market builds, fully autonomous"

OUT="$REPO_ROOT/tmp/s09"
CLI="$REPO_ROOT/packages/orchestrator/dist/cli.mjs"
METRICS="$REPO_ROOT/docs/stage-reports/s09-metrics.json"
BRIEFS="frost-vault tidepool-run emberwright nightjar-bazaar foil-and-flame harbour-ledger verdigris-wheel marble-orbit bone-and-salt quarry-and-quartz tallow-and-tin kilnwright lichen-and-lead parish-hall salt-and-shoe"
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
    // Coverage, not distinctness. There are four volatility levels and more
    // briefs than that, so "all different" became unsatisfiable the moment a
    // fifth brief existed — and requiring every level to appear is the stronger
    // property anyway: it is what stops the set drifting to all-medium.
    const levels = ["low", "medium", "high", "very-high"];
    const seenLevels = new Set(briefs.map((b) => b.math.volatility));
    const missingLevels = levels.filter((l) => !seenLevels.has(l));
    if (missingLevels.length) problems.push(`volatility levels never exercised: ${missingLevels.join(", ")}`);
    distinct("rtp targets", briefs.map((b) => b.math.targetRtpBps));

    const slots = briefs.filter((b) => (b.gameType ?? "reel-slot") === "reel-slot");
    const cards = briefs.filter((b) => b.gameType === "instant-win");
    const draws = briefs.filter((b) => b.gameType === "draw-game");
    const grids = slots.map((b) => `${b.grid.rows}x${b.grid.cols}`);
    if (!grids.some((g) => g !== "3x5")) problems.push("every brief is a 3x5 grid — the spec is untested off 5x3");
    if (new Set(grids).size < 2) problems.push(`grids are not varied: ${grids.join(", ")}`);
    if (!slots.some((b) => !b.feature)) problems.push("no slot brief exercises the no-feature path");

    // Both pay modes must ship. `ways` was implemented in the engine, the
    // analytic RTP and the paytable for months while every brief was `lines`,
    // so nothing ever ran it end to end — and the presentation turned out to
    // highlight nothing at all for a ways win.
    const modes = new Set(slots.map((b) => b.payMode.kind));
    for (const mode of ["lines", "ways", "megaways", "cluster"]) {
      if (!modes.has(mode)) problems.push(`no brief exercises payMode "${mode}"`);
    }

    // A measured return must ship too. `analyticRtp` refuses to decompose a
    // cascading game, so without a brief that cascades the entire ADR-0014 path
    // — the measured tuner, the interval, the three-seed split — would sit in
    // the repo unexercised, which is precisely how `ways` stayed broken.
    if (!slots.some((b) => b.cascade)) problems.push("no brief exercises a cascading (measured) return");
    if (!slots.some((b) => b.holdAndSpin)) problems.push("no brief exercises a hold-and-spin (measured) return");

    // Every game type must ship, or the factory is only proven on the ones that
    // happen to have briefs and the point of ADR-0012 goes unexercised.
    if (cards.length === 0) problems.push("no brief exercises the instant-win game type");
    if (slots.length === 0) problems.push("no brief exercises the reel-slot game type");
    if (draws.length === 0) problems.push("no brief exercises the draw-game game type");

    // And every draw kind within it. A nested discriminator (ADR-0013) buys the
    // enumerator variation cheaply, which is exactly what makes it easy to add
    // one and never run it — the failure mode `ways` demonstrated for months.
    const drawKinds = new Set(draws.map((b) => b.draw.kind));
    for (const kind of ["keno", "wheel", "roulette", "dice", "bingo", "baccarat"]) {
      if (!drawKinds.has(kind)) problems.push(`no brief exercises the "${kind}" draw kind`);
    }

    if (problems.length) { console.error(problems.map((p) => `  ${p}`).join("\n")); process.exit(1); }
    console.log(`${briefs.length} briefs: ${slots.length} slot (grids ${grids.join(", ")}; pay modes ${[...modes].join(", ")}), ${cards.length} instant-win, ${draws.length} draw-game (${[...drawKinds].join(", ")}); volatilities ${briefs.map((b) => b.math.volatility).join(", ")}`);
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
    if (marketCount !== 30) problems.push(`expected 30 market builds, got ${marketCount}`);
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
run_step "30 builds, autonomous"    build_all
run_step "metrics + verification"   collect_metrics

gate_pass
