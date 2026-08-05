# SlotForge — architecture

Factory that turns a GameSpec into a certifiable, playable PixiJS slot game.
Full contract diagram and gate map: **`docs/architecture.md`** (read it rather
than re-deriving; this memory is the index, not a copy).

## The one contract

```
GameSpec → compileGame() → OutcomeSource (LiveRngSource | PoolSource)
        → RoundScenario → PresentationDirector → ScenarioPlayer
        → PresentationBus.log → verifyEventLog(log, scenario)
```

`RoundScenario` (versioned, serializable) is the **only** thing crossing from
maths to presentation. Nothing below it may compute an outcome — `ScenarioPlayer`
asserts against the scenario rather than deriving, so drift throws
`PresentationContractError` instead of rendering something plausible.

## Packages and layering

| package | may import |
|---|---|
| `spec` | — |
| `engine-core` | `spec` |
| `math` | `spec`, `engine-core` |
| `presentation` | `spec`, `engine-core` |
| `asset-pipeline` | `spec` |
| `orchestrator` | all of the above |

Enforced by `packages/orchestrator/test/architecture.test.ts` (reads the
manifests), not by convention.

## Non-obvious enforcement mechanisms

- **`engine-core` headlessness is a compiler setting, not a rule.** Its
  `tsconfig.json` has `"lib": ["ES2023"]` and `"types": []`, so `document`,
  `process` and `Buffer` *do not typecheck* there. Gate s02 asserts those two
  settings directly, because relaxing the tsconfig would silently reopen the door.
- **Packages resolve to TypeScript source, not `dist`** (ADR-0001). No build step
  can go stale. Each package keeps its own `lib`/`types`. Only `math` (worker +
  CLIs) and `presentation` (Vite shell) produce build artifacts.
- **Strip *order* is part of the maths** (ADR-0008). The visible window is `rows`
  consecutive strip cells, so two strips with identical symbol counts are
  different games — measured at ~17 bps on classic-5x3. Never "normalise" or
  regenerate strips from their counts without re-verifying RTP.

## Where the reasoning lives

`docs/decisions/` — 8 ADRs. The three worth reading first (0006, 0007, 0008) each
exist because a check looked green while measuring the wrong thing. See
`mem:project-status` for the findings summary and `mem:codebase-conventions` for
how to work in the repo.
