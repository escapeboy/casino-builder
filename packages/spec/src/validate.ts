import type { z } from 'zod';
import { GameSpecSchema, type GameSpec } from './schema';
import { semanticIssues, type SpecIssue } from './semantic';

export interface ValidationSuccess {
  readonly ok: true;
  readonly spec: GameSpec;
}

export interface ValidationFailure {
  readonly ok: false;
  /** Which layer rejected the input. Semantic rules only run on a structurally valid spec. */
  readonly stage: 'structural' | 'semantic';
  readonly issues: readonly SpecIssue[];
}

export type ValidationResult = ValidationSuccess | ValidationFailure;

export class SpecValidationError extends Error {
  readonly stage: 'structural' | 'semantic';
  readonly issues: readonly SpecIssue[];

  constructor(failure: ValidationFailure) {
    super(`GameSpec failed ${failure.stage} validation:\n${formatIssues(failure.issues)}`);
    this.name = 'SpecValidationError';
    this.stage = failure.stage;
    this.issues = failure.issues;
  }
}

/**
 * Structural validation (Zod) first, then semantic rules. The two are kept
 * separate on purpose: semantic rules assume a well-formed spec, so running
 * them against garbage would produce misleading paths instead of an honest
 * "this isn't a GameSpec".
 */
export function validateGameSpec(input: unknown): ValidationResult {
  const parsed = GameSpecSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, stage: 'structural', issues: fromZodError(parsed.error) };
  }
  const issues = semanticIssues(parsed.data);
  if (issues.length > 0) {
    return { ok: false, stage: 'semantic', issues };
  }
  return { ok: true, spec: parsed.data };
}

/** Same as {@link validateGameSpec} but throws — for call sites that cannot continue. */
export function parseGameSpec(input: unknown): GameSpec {
  const result = validateGameSpec(input);
  if (!result.ok) throw new SpecValidationError(result);
  return result.spec;
}

function fromZodError(error: z.ZodError): SpecIssue[] {
  return error.issues.flatMap((issue): SpecIssue[] => {
    const path = issue.path.map((segment) =>
      typeof segment === 'symbol' ? String(segment) : segment,
    );

    // Zod reports unrecognized keys once, at the *parent* object. Expand it into
    // one issue per offending key so the path points at the typo itself — the
    // self-healing loop repairs a node, not "somewhere in this object".
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        code: 'ZOD_UNRECOGNIZED_KEY',
        path: [...path, key],
        message: `unrecognized key "${key}" — check for a typo or a field this spec version does not support`,
      }));
    }

    return [
      {
        code: `ZOD_${issue.code.toUpperCase()}`,
        path,
        message: issue.message,
      },
    ];
  });
}

/** `math.rtpConfigs[0].baseStrips[2][7]` — a path a human can paste into a search. */
export function pointer(path: readonly (string | number)[]): string {
  if (path.length === 0) return '<root>';
  return path.reduce<string>((acc, segment) => {
    if (typeof segment === 'number') return `${acc}[${String(segment)}]`;
    return acc === '' ? segment : `${acc}.${segment}`;
  }, '');
}

export function formatIssues(issues: readonly SpecIssue[]): string {
  return issues
    .map((issue) => `  ${issue.code} at ${pointer(issue.path)}\n    ${issue.message}`)
    .join('\n');
}

/**
 * Tags a spec that predates `gameType` as a reel slot.
 *
 * Applied where a spec is *loaded from a file*, never inside the validator: a
 * discriminated union needs its discriminator present, and every spec written
 * before a second game type existed has none. Keeping the shim at the boundary
 * means the validator stays strict about what a spec must contain, while build
 * output produced last week still opens.
 *
 * The same treatment `parseBrief` gives briefs, for the same reason.
 */
export function withGameType(raw: unknown): unknown {
  return raw && typeof raw === 'object' && !('gameType' in raw)
    ? { gameType: 'reel-slot', ...raw }
    : raw;
}
