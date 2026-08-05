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
  const response = await fetch(`${root}pack.json`);
  if (!response.ok) {
    throw new AssetLoadError('pack.json', `${root}pack.json`, `HTTP ${String(response.status)}`);
  }
  const manifest = (await response.json()) as AssetPackManifest;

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
