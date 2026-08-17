# ADR-0004 — Semantic rules are a registry, and rule/test parity is itself a test

- **Status:** Accepted
- **Date:** 2026-08-05
- **Stage:** S1
- **Deciders:** architect, qa-dev

## Context

The S1 gate asks for "≥15 negative cases (each semantic rule violated once)".
Written the obvious way — semantic checks inlined in one big `superRefine`, plus
a hand-maintained list of tests — that requirement decays immediately: the
count is satisfied on the day it is written and nothing stops rule #28 shipping
untested. A gate that can silently stop covering what it claims to cover is not
a gate.

## Decision

Semantic validation is a **registry**: `SEMANTIC_RULES` is an array of
`{ code, description, check(spec) => SpecIssue[] }`, and `SemanticRuleCode` is a
closed union of the codes. Each rule reads the whole spec and reports its own
issues, so rules are independent — one broken rule cannot mask another, and
`semanticIssues()` is just `flatMap`.

The test suite holds a table of negative cases keyed by rule code, each pinning
the **exact localized pointer** (`math.rtpConfigs[0].baseStrips[2][7]`), not just
"it failed". Three meta-tests then enforce parity:

1. every registered rule has ≥1 negative case,
2. every negative case names a rule that exists (catches renames),
3. the case count is ≥15 (the brief's floor).

Adding rule #28 without a test fails (1). Deleting a rule while leaving its test
fails (2).

## Consequences

- 27 rules, 27 negative cases at S1 — comfortably above the floor, and the floor
  can no longer be met by a stale count.
- Structural (Zod) and semantic validation are reported as separate `stage`s.
  Semantic rules only run on a structurally valid spec, because running them on
  garbage produces confident, wrong paths.
- Negative cases assert the expected issue is _present_ with the right pointer,
  not that it is the _only_ issue. Some mutations legitimately cascade (renaming
  a paytable symbol both orphans the entry and un-pays the symbol); demanding
  exactly one issue would encode cascade behaviour that has no reason to be
  stable.
- `SpecIssue.path` is the same shape the S8 self-healing loop consumes as
  `location`, so no translation layer is needed between validation and repair.

## Related

Zod reports `unrecognized_keys` once at the _parent_ object. That is a worse
pointer than the rest of the validator produces, so `fromZodError` expands it
into one issue per offending key. Localization is a property of the whole
validator, not of the rules we happened to write ourselves.
