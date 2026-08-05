import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const EXAMPLES_DIR = resolve(import.meta.dirname, '../../../examples');

export function loadExample(name: string): unknown {
  return JSON.parse(readFileSync(resolve(EXAMPLES_DIR, `${name}.json`), 'utf8')) as unknown;
}

/** A mutable, structurally-typed view of the raw example JSON. */
export type RawSpec = Record<string, unknown>;

export function cloneExample(name: string): RawSpec {
  return structuredClone(loadExample(name)) as RawSpec;
}

/**
 * Reaches into the raw JSON without fighting the type system in every test.
 * Only used by the negative-case table, which deliberately produces invalid
 * shapes — typing those precisely would defeat the point.
 */
export function at(root: unknown, ...path: (string | number)[]): Record<string, unknown> {
  let node: unknown = root;
  for (const segment of path) {
    node = (node as Record<string | number, unknown>)[segment];
  }
  return node as Record<string, unknown>;
}

export function arr(root: unknown, ...path: (string | number)[]): unknown[] {
  return at(root, ...path) as unknown as unknown[];
}
