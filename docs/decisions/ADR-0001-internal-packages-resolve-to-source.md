# ADR-0001 — Workspace packages resolve to TypeScript source, not to `dist`

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S0
- **Deciders:** architect

## Context

The monorepo has six packages that depend on each other. The conventional
npm-publishing layout points `exports` at a built `dist/`, which forces a build
step before typecheck, lint or test can resolve a cross-package import. In a
repo whose whole value proposition is "gates run from a clean checkout", that
build step is a permanent source of stale-artifact failures: a gate can go green
against a `dist/` that no longer matches `src/`.

Two candidate layouts were considered:

1. **Built packages** — `exports: "./dist/index.js"`, TypeScript project
   references, `tsc -b` before anything else.
2. **Internal packages** — `exports: "./src/index.ts"`, consumers transpile.

## Decision

Use **internal packages**: every `packages/*/package.json` sets
`main`/`types`/`exports` to `./src/index.ts`. Vitest (Vite) and tsup transpile
TypeScript on the fly, so no package needs to be built to be consumed in-repo.

`tsup` builds are added **only** where a standalone runtime artifact is actually
shipped — the orchestrator CLI bundle (S8) and the Vite game shell (S5). Those
bundles inline their workspace dependencies (`noExternal`), so the built
artifacts never depend on unbuilt siblings either.

## Consequences

**Good**

- `pnpm install && pnpm ci:all` works on a clean checkout with zero build steps.
- A gate can never pass against a stale `dist/` — there is no `dist/` to go stale.
- Typecheck is per-package (`pnpm -r exec tsc --noEmit`), which lets each package
  keep its **own `lib`/`types`**. This is what makes constitution #2 mechanically
  enforceable: `packages/engine-core/tsconfig.json` sets `"lib": ["ES2023"]` and
  `"types": []`, so `document`, `process` and `Buffer` are not merely discouraged
  in engine-core — they do not typecheck.

**Bad / accepted risk**

- The packages are not publishable as-is. That is fine: they are private
  (`"private": true`) and the shipped artifact is a *game build*, not a library.
  If publishing is ever needed, add a `tsup` step + `publishConfig.exports` at
  that point.
- Consumers pay transpile cost on every test run. Measured at S0 this is ~150 ms
  for the whole workspace; not material.

## Enforcement

- `packages/orchestrator/test/architecture.test.ts` asserts the dependency
  layering (`spec < engine-core < {math, presentation} < orchestrator`,
  `asset-pipeline` depends on `spec` only) directly from the package manifests,
  so an illegal edge fails `pnpm test`, not review.
- `eslint.config.js` adds `no-restricted-imports` / `no-restricted-globals`
  blocks scoped to `packages/engine-core/src/**` as defence in depth.
