import { z } from 'zod';

/** Lowercase kebab slug — used for ids that end up in filenames and URLs. */
export const Slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be a lowercase kebab-case slug');

/** Reel symbol id. Short and uppercase so strips stay readable in JSON. */
export const SymbolId = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,7}$/, 'must be an uppercase symbol id (e.g. "H1", "WILD", "SC")');

/** Market ids are shouted (`UKGC`, `US-CLASS2`) per the brief. */
export const MarketId = z
  .string()
  .regex(/^[A-Z0-9][A-Z0-9-]*$/, 'must be an uppercase market id (e.g. "UKGC", "US-CLASS2")');

export const PositiveInt = z.int().min(1);
export const NonNegativeInt = z.int().min(0);

export const HexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'must be a 6-digit hex colour (e.g. "#1b2a4a")');

/**
 * Spin counts are written as strings so a compliance profile can say `"1e8"`
 * without JSON turning it into a float.
 */
export const SpinCount = z
  .string()
  .regex(
    /^(?:[1-9]\d*|[1-9](?:\.\d+)?e[1-9]\d?)$/,
    'must be an integer or scientific literal, e.g. "1e8"',
  );

export function parseSpinCount(value: string): number {
  return Number(value);
}

/**
 * A map from "symbols in a row" to a payout, e.g. `{ "3": 50, "4": 200 }`.
 * Keys are validated explicitly (rather than through a regex key schema) so a
 * bad key reports at its own path instead of at the record root.
 */
export const CountKeyedPayouts = z.record(z.string(), PositiveInt).superRefine((val, ctx) => {
  const keys = Object.keys(val);
  if (keys.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'at least one payout entry is required' });
  }
  for (const key of keys) {
    if (!/^[1-9][0-9]?$/.test(key)) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `payout key "${key}" must be a symbol count (integer >= 1)`,
      });
    }
  }
});

export type CountKeyedPayouts = z.infer<typeof CountKeyedPayouts>;

/** Sorted numeric view of a count-keyed payout map. */
export function payoutCounts(payouts: CountKeyedPayouts): number[] {
  return Object.keys(payouts)
    .map(Number)
    .filter((n) => Number.isInteger(n))
    .sort((a, b) => a - b);
}
