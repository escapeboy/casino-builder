import { Assets, type Texture } from 'pixi.js';

export interface AssetSlotEntry {
  readonly id: string;
  readonly kind: 'symbol' | 'background' | 'frame' | 'ui';
  readonly file: string;
  readonly width: number;
  readonly height: number;
}

export interface AssetPackManifest {
  readonly packVersion: string;
  readonly gameId: string;
  readonly themeId: string;
  readonly slots: readonly AssetSlotEntry[];
}

export interface AssetPack {
  readonly manifest: AssetPackManifest;
  readonly textures: ReadonlyMap<string, Texture>;
  readonly baseUrl: string;
}

function isAssetSlotEntry(value: unknown): value is AssetSlotEntry {
  if (typeof value !== 'object' || value === null) return false;
  const slot = value as Record<string, unknown>;
  return typeof slot.id === 'string' && typeof slot.file === 'string';
}

/**
 * Structural check on the manifest.
 *
 * A dev server with an SPA fallback answers a missing pack with index.html and
 * a 200, so "did it parse as a manifest" is the real question — not the status
 * code. Without this the failure surfaced as `Unexpected token '<'`, which says
 * nothing about assets.
 */
function isAssetPackManifest(value: unknown): value is AssetPackManifest {
  if (typeof value !== 'object' || value === null) return false;
  const manifest = value as Record<string, unknown>;
  return (
    Array.isArray(manifest.slots) &&
    manifest.slots.length > 0 &&
    manifest.slots.every(isAssetSlotEntry)
  );
}

export class AssetLoadError extends Error {
  readonly slotId: string;
  readonly url: string;

  constructor(slotId: string, url: string, cause: unknown) {
    super(`asset slot "${slotId}" failed to load from ${url}: ${String(cause)}`);
    this.name = 'AssetLoadError';
    this.slotId = slotId;
    this.url = url;
  }
}

/**
 * Loads a pack manifest and every texture it declares.
 *
 * Every slot is loaded eagerly and a failure throws rather than degrading to a
 * blank sprite. The S6 asset audit asserts zero 404s, and a loader that quietly
 * substituted a placeholder would make that gate unfalsifiable.
 */
export async function loadAssetPack(baseUrl: string): Promise<AssetPack> {
  const root = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const manifestUrl = `${root}pack.json`;
  const response = await fetch(manifestUrl);
  if (!response.ok) {
    throw new AssetLoadError('pack.json', manifestUrl, `HTTP ${String(response.status)}`);
  }

  // A dev server with an SPA fallback answers a missing pack with index.html and
  // a 200, so "did it parse as JSON with slots in it" is the real check — not
  // the status code. Without this the failure surfaced as
  // `Unexpected token '<'`, which says nothing about assets.
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch (error) {
    throw new AssetLoadError('pack.json', manifestUrl, `response is not JSON (${String(error)})`);
  }
  if (!isAssetPackManifest(parsed)) {
    throw new AssetLoadError('pack.json', manifestUrl, 'not an asset pack manifest');
  }
  const manifest: AssetPackManifest = parsed;

  const textures = new Map<string, Texture>();
  for (const slot of manifest.slots) {
    const url = `${root}${slot.file}`;
    try {
      textures.set(slot.id, await Assets.load<Texture>(url));
    } catch (error) {
      throw new AssetLoadError(slot.id, url, error);
    }
  }

  return { manifest, textures, baseUrl: root };
}

export interface TextureBudgetEntry {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

export interface TextureBudget {
  readonly entries: readonly TextureBudgetEntry[];
  readonly totalBytes: number;
  readonly slotCount: number;
}

/**
 * Uncompressed GPU footprint of the loaded pack, at 4 bytes per pixel.
 *
 * The S6 audit asserts a ceiling on this. It is deliberately the *decoded*
 * size, not the file size: a 3 KB SVG that rasterises to 2048x2048 costs 16 MB
 * of VRAM, and file size would hide that entirely.
 */
export function textureBudget(pack: AssetPack): TextureBudget {
  const entries: TextureBudgetEntry[] = [...pack.textures].map(([id, texture]) => ({
    id,
    width: texture.width,
    height: texture.height,
    bytes: texture.width * texture.height * 4,
  }));
  entries.sort((a, b) => b.bytes - a.bytes || (a.id < b.id ? -1 : 1));
  return {
    entries,
    totalBytes: entries.reduce((sum, e) => sum + e.bytes, 0),
    slotCount: entries.length,
  };
}
