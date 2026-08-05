#!/usr/bin/env bash
# Gate s02 — Engine core (headless).
#
#   * determinism: 10,000 seeds, each round generated twice, deep-equal AND
#     byte-identical JSON
#   * property tests: win <= cap, stops inside strips, feature enter/exit
#     balanced, steps replay to totals, step indices agree with positions
#   * the state machine rejects every illegal transition (all 29 of them)
#   * engine-core is headless: no pixi, no DOM, no Node built-ins
set -Eeuo pipefail
. "$(dirname "$0")/_lib.sh"
cd "$REPO_ROOT"

gate_begin "s02" "engine core: determinism, invariants, headlessness"

# engine-core compiles with "types": [] and "lib": ["ES2023"]. If that ever
# loosens, DOM and Node globals silently become available to the headless core,
# so the gate asserts the compiler settings themselves — not just the sources.
check_headless_tsconfig() {
  node -e '
    const fs = require("node:fs");
    const raw = fs.readFileSync("packages/engine-core/tsconfig.json", "utf8");
    const cfg = JSON.parse(raw);
    const opts = cfg.compilerOptions ?? {};
    const problems = [];
    if (JSON.stringify(opts.lib) !== JSON.stringify(["ES2023"])) {
      problems.push(`lib must be ["ES2023"], found ${JSON.stringify(opts.lib)}`);
    }
    if (JSON.stringify(opts.types) !== JSON.stringify([])) {
      problems.push(`types must be [], found ${JSON.stringify(opts.types)}`);
    }
    if (problems.length) {
      console.error("SLOTFORGE_FAILURE " + JSON.stringify({
        stage: "s02", check: "headless-tsconfig",
        location: "packages/engine-core/tsconfig.json",
        expected: { lib: ["ES2023"], types: [] },
        actual: { lib: opts.lib, types: opts.types },
        suggestedFix: "restore the headless compiler settings; engine-core must not see DOM or Node types",
      }));
      process.exit(1);
    }
  ' || gate_fail "engine-core tsconfig no longer enforces headlessness"
  gate_info 'engine-core compiles with lib=["ES2023"], types=[]'
}

check_no_upward_deps() {
  node -e '
    const pkg = require("./packages/engine-core/package.json");
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    const illegal = deps.filter((d) => d !== "@slotforge/spec" && d.startsWith("@slotforge/"));
    const platform = deps.filter((d) => ["pixi.js", "jsdom"].includes(d));
    if (illegal.length || platform.length) {
      console.error("engine-core has forbidden dependencies: " + [...illegal, ...platform].join(", "));
      process.exit(1);
    }
  ' || gate_fail "engine-core declares a dependency it must not have"
  gate_info "engine-core depends only on @slotforge/spec"
}

run_step "engine-core typechecks"        pnpm --filter @slotforge/engine-core exec tsc --noEmit
run_step "headless compiler settings"    check_headless_tsconfig
run_step "headless dependency set"       check_no_upward_deps
run_step "engine suite (determinism, properties, machine)" \
                                          pnpm vitest run packages/engine-core
run_step "architecture guards"            pnpm vitest run packages/orchestrator/test/architecture.test.ts

gate_pass
