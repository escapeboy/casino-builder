#!/usr/bin/env bash
# Gate s07 — Asset pipeline.
#
#   * the stub generator produces one asset per declared slot, deterministically
#     and offline — no gate ever touches the network (constitution #7)
#   * every asset rasterises, and the machine validators pass: dimensions, alpha,
#     occupancy bounds, clear margin, and legibility at the 120px a player sees
#   * symbols pack into a spritesheet with no overlaps
#   * the pack is byte-reproducible and hashed over its own pixels
#   * a deliberately broken asset is rejected with a localized report
#   * **S5 and S6 are green against the generated pack** — the pipeline's real
#     output, not a hand-made stand-in
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s07" "asset pipeline: generate, validate, pack, and play on the result"

PACK_DIR="$REPO_ROOT/packages/presentation/assets"

regenerate_packs() {
  local before after spec game
  for spec in classic-5x3 minimal-3x3; do
    game="$PACK_DIR/$spec"
    before=$(node -e "process.stdout.write(require('$game/pack.json').packHash)" 2>/dev/null || echo none)
    node "$REPO_ROOT/packages/asset-pipeline/dist/pack-cli.mjs" \
      --spec "examples/$spec.json" --out "$game" >/dev/null \
      || gate_fail "pack-cli failed for $spec"
    after=$(node -e "process.stdout.write(require('$game/pack.json').packHash)")
    # Regenerating must be a no-op. If it is not, the committed pack does not
    # match the pipeline that claims to have produced it.
    [ "$before" = "$after" ] \
      || gate_fail "committed pack for $spec is stale: $before -> $after"
    gate_info "$spec pack reproduces exactly ($after)"
  done
}

check_offline() {
  # The pack the shell serves must come from a generator that cannot reach the
  # network. A pack built by the RunPod adapter would say so here.
  node -e '
    const fs = require("node:fs");
    for (const game of ["classic-5x3", "minimal-3x3"]) {
      const m = JSON.parse(fs.readFileSync(`packages/presentation/assets/${game}/pack.json`, "utf8"));
      if (m.generatorRequiresNetwork) {
        console.error(`${game}: pack was built by a network-backed generator (${m.generator})`);
        process.exit(1);
      }
      if (m.scorerIsRealJudgement) {
        console.error(`${game}: manifest claims real aesthetic judgement; the scorer is a stub`);
        process.exit(1);
      }
    }
  ' || gate_fail "a shipped pack was not built offline"
  gate_info "packs built offline, scorer honestly declared as a stub"
}

run_step "asset-pipeline typechecks"  pnpm --filter @slotforge/asset-pipeline exec tsc --noEmit
run_step "build pack-cli"             pnpm --filter @slotforge/asset-pipeline build
run_step "pipeline suite"             pnpm vitest run packages/asset-pipeline
run_step "packs reproduce exactly"    regenerate_packs
run_step "packs are offline-built"    check_offline
run_step "S5 on the generated pack"   ./gates/s05.sh
run_step "S6 on the generated pack"   ./gates/s06.sh

gate_pass
