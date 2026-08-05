import { createHash } from 'node:crypto';
import { canonicalJson, type GameSpec } from '@slotforge/spec';

/**
 * SHA-256 over canonical JSON.
 *
 * Lives here rather than in `@slotforge/spec` because `spec` is imported by the
 * browser presentation layer, and `node:crypto` would follow it into the bundle.
 * `canonicalJson` — the part that actually has to agree everywhere — stays in
 * `spec` and is platform-free.
 */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hashCanonical(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

/** Identity of a spec, independent of key ordering or whitespace. */
export function hashSpec(spec: GameSpec): string {
  return hashCanonical(spec);
}
