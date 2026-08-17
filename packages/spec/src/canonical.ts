/**
 * Canonical JSON: object keys sorted, no insignificant whitespace, arrays left
 * in order. Everything the compliance trail hashes — spec hash, pool hash,
 * scenario identity — goes through here, so two structurally identical values
 * always produce byte-identical bytes regardless of authoring order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new TypeError(
        `canonicalJson: non-finite number (${String(value)}) is not serializable`,
      );
    }
    if (typeof value === 'bigint') {
      throw new TypeError('canonicalJson: bigint is not serializable — convert to string first');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    const entry = source[key];
    if (entry === undefined) continue;
    out[key] = canonicalize(entry);
  }
  return out;
}
