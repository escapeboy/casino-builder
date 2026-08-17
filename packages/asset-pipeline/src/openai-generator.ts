import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { symbolMap, type AssetSlot, type GameSymbol, type ThemeDescriptor } from '@slotforge/spec';
import { StubGenerator } from './stub-generator';
import type { AssetGenerator, GenerateRequest, GeneratedAsset } from './types';

const ENDPOINT = 'https://api.openai.com/v1/images/generations';
const DEFAULT_MODEL = 'gpt-image-1';
const DEFAULT_QUALITY = 'high';

/** Which slot kinds this generator draws. Everything else falls back to the stub. */
const DRAWN_KINDS = new Set<AssetSlot['kind']>(['symbol', 'background', 'frame']);

/**
 * How each kind is asked for and then fitted into its slot.
 *
 * The model offers three sizes, none of which is 16:9 or the frame's 16:9-ish
 * box, so the fit mode carries the mismatch: a background is cropped to fill
 * (losing a little top and bottom is invisible), while a frame is stretched to
 * the box because its border has to land exactly on the slot edges the stage
 * positions it by.
 */
const KIND_RENDER: Record<
  'symbol' | 'background' | 'frame',
  { size: string; transparent: boolean; fit: 'meet' | 'slice' | 'none' }
> = {
  symbol: { size: '1024x1024', transparent: true, fit: 'meet' },
  background: { size: '1536x1024', transparent: false, fit: 'slice' },
  // Opaque on purpose. The stage adds the frame *before* the grid, so it renders
  // behind the symbols — its middle is the reel backdrop, not a hole. Asking for
  // transparency here bought nothing and cost three regenerations.
  frame: { size: '1536x1024', transparent: false, fit: 'none' },
};

export interface OpenAiGeneratorOptions {
  readonly apiKey: string;
  /**
   * Where generated bitmaps are kept.
   *
   * This is what makes a network generator usable at all: the model is not
   * reproducible, so its output is cached on disk and *that* is the input to
   * every later build. A rebuild with a warm cache costs nothing, touches no
   * network, and produces a byte-identical pack.
   */
  readonly cacheDir: string;
  readonly model?: string;
  readonly quality?: string;
  /** Handles the slots this generator does not draw. Defaults to the stub. */
  readonly fallback?: AssetGenerator;
  readonly onProgress?: (message: string) => void;
  /** Fail instead of calling the API when a slot is not cached. */
  readonly offline?: boolean;
}

export class OpenAiImageError extends Error {
  constructor(slotId: string, detail: string) {
    super(`openai image generation failed for "${slotId}": ${detail}`);
    this.name = 'OpenAiImageError';
  }
}

interface CacheEntry {
  readonly model: string;
  readonly quality: string;
  readonly promptHash: string;
  readonly prompt: string;
}

/**
 * Symbol art from OpenAI's image model.
 *
 * Network-bound and non-deterministic, so it never runs in a gate (constitution
 * #7) — the stub stays the CI generator. What ships is the *cache*: art is
 * generated once, written to disk, and committed, after which the build is
 * offline and reproducible again.
 *
 * Symbols, the background and the reel frame are drawn here. The control-bar
 * furniture is not: the logo carries the game's name as lettering and the spin
 * button has to be a clean circle at a known radius, neither of which a
 * diffusion model can be asked for reliably, so those stay procedural.
 */
export class OpenAiImageGenerator implements AssetGenerator {
  readonly #options: OpenAiGeneratorOptions;

  constructor(options: OpenAiGeneratorOptions) {
    this.#options = options;
  }

  /**
   * False in offline mode, and the manifest records it.
   *
   * This flag travels into the compliance package, where it answers "did
   * building this pack touch the network?". A cache-only build did not, and
   * claiming otherwise would misreport the one property the constitution's
   * no-network rule is about.
   */
  get requiresNetwork(): boolean {
    return this.#options.offline !== true;
  }

  get id(): string {
    return `openai-${this.#options.model ?? DEFAULT_MODEL}`;
  }

  async generate(request: GenerateRequest): Promise<GeneratedAsset[]> {
    const { spec, theme } = request;
    const model = this.#options.model ?? DEFAULT_MODEL;
    const quality = this.#options.quality ?? DEFAULT_QUALITY;
    const cacheDir = resolve(this.#options.cacheDir);
    mkdirSync(cacheDir, { recursive: true });

    const symbolBySlot = new Map<string, GameSymbol>();
    for (const symbol of symbolMap(spec).values()) symbolBySlot.set(symbol.assetSlot, symbol);

    const drawn = theme.assetSlots.filter(
      (s) => DRAWN_KINDS.has(s.kind) && (s.kind !== 'symbol' || symbolBySlot.has(s.id)),
    );
    const rest = theme.assetSlots.filter((s) => !drawn.includes(s));

    const fallback = this.#options.fallback ?? new StubGenerator();
    const others = (
      await fallback.generate({ ...request, theme: { ...theme, assetSlots: rest } })
    ).filter((asset) => rest.some((slot) => slot.id === asset.slotId));

    const made: GeneratedAsset[] = [];
    // Three at a time: enough to hide latency, gentle enough not to trip rate
    // limits on an account whose quota we do not know.
    const queue = [...drawn];
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      for (let slot = queue.shift(); slot; slot = queue.shift()) {
        const kind = slot.kind as 'symbol' | 'background' | 'frame';
        const render = KIND_RENDER[kind];
        let prompt: string;
        if (kind === 'symbol') {
          const symbol = symbolBySlot.get(slot.id);
          if (!symbol) continue;
          prompt = promptFor(theme, symbol);
        } else {
          prompt = furniturePromptFor(theme, kind);
        }
        const png = await this.#bitmapFor(slot.id, prompt, model, quality, cacheDir, render);
        made.push({
          slotId: slot.id,
          kind: slot.kind,
          svg: wrapAsSvg(png, slot.width, slot.height, render.fit),
          prompt,
        });
      }
    });
    await Promise.all(workers);

    return [...made, ...others];
  }

  async #bitmapFor(
    slotId: string,
    prompt: string,
    model: string,
    quality: string,
    cacheDir: string,
    render: { size: string; transparent: boolean },
  ): Promise<Buffer> {
    const promptHash = createHash('sha256').update(prompt).digest('hex');
    const pngPath = join(cacheDir, `${slotId}.png`);
    const metaPath = join(cacheDir, `${slotId}.json`);

    if (existsSync(pngPath) && existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as CacheEntry;
      if (meta.promptHash === promptHash && meta.model === model && meta.quality === quality) {
        this.#options.onProgress?.(`${slotId}: cached`);
        return readFileSync(pngPath);
      }
    }

    if (this.#options.offline) {
      throw new OpenAiImageError(slotId, 'not in the art cache and offline mode is on');
    }

    this.#options.onProgress?.(`${slotId}: generating`);
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.#options.apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt,
        size: render.size,
        // A background asked for with transparency comes back with holes, and
        // the validator rightly rejects a background you can see the page through.
        ...(render.transparent ? { background: 'transparent' } : {}),
        output_format: 'png',
        quality,
        n: 1,
      }),
    });

    const body = (await response.json()) as {
      data?: { b64_json?: string }[];
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new OpenAiImageError(slotId, body.error?.message ?? `HTTP ${String(response.status)}`);
    }
    const b64 = body.data?.[0]?.b64_json;
    if (!b64) throw new OpenAiImageError(slotId, 'response carried no image');

    const png = Buffer.from(b64, 'base64');
    writeFileSync(pngPath, png);
    const meta: CacheEntry = { model, quality, promptHash, prompt };
    writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
    return png;
  }
}

/**
 * Wraps a bitmap so it enters the pipeline as SVG.
 *
 * The pipeline's interchange format is SVG all the way to the rasteriser, and
 * every validator re-renders from it. Embedding rather than widening the type
 * keeps one path through rasterise/validate/pack instead of two.
 */
function wrapAsSvg(
  png: Buffer,
  width: number,
  height: number,
  fit: 'meet' | 'slice' | 'none',
): string {
  const data = png.toString('base64');
  const ratio = fit === 'none' ? 'none' : `xMidYMid ${fit}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${String(width)} ${String(height)}" width="${String(width)}" height="${String(height)}"><image x="0" y="0" width="${String(width)}" height="${String(height)}" preserveAspectRatio="${ratio}" xlink:href="data:image/png;base64,${data}"/></svg>`;
}

/**
 * Prompts for the two pieces of furniture the model draws.
 *
 * The frame's brief is mostly a list of refusals. It is composited *over* the
 * reels, so its middle has to be empty — and "frame" is a word that invites a
 * model to fill the middle with a picture, which is the one thing that would
 * hide the game.
 */
export function furniturePromptFor(theme: ThemeDescriptor, kind: 'background' | 'frame'): string {
  const { palette } = theme;
  const shared = `Theme: ${theme.description} Palette: ${palette.background}, ${palette.primary}, ${palette.secondary}, ${palette.accent}.`;

  if (kind === 'background') {
    return [
      'Background art for a casino slot machine, wide landscape.',
      'An atmospheric empty scene: depth, soft light, texture.',
      'The centre must stay calm, uncluttered and darker — game symbols will be',
      'drawn on top of it and must stay readable, so keep detail to the edges.',
      'Low contrast, muted, nothing bright or busy in the middle.',
      shared,
      'No text, no lettering, no logo, no characters, no objects in the centre,',
      'no reels, no frame, no user interface. Fully opaque, fills the whole canvas.',
    ].join(' ');
  }

  // The middle is described as a surface, not a hole, because that is what it
  // is: the frame sits behind the reels, so its centre is the panel the symbols
  // are read against. It has to stay dark and quiet for that reason — busy
  // ornament in the middle would compete with the symbols drawn on top of it.
  return [
    'A decorative frame filling the whole canvas, seen flat and straight on,',
    'surrounding a large rectangular inner panel.',
    'The border is an ornamented band around the outer edge with worked corners,',
    'taking up roughly the outer eighth of the canvas.',
    'The inner panel is very dark, plain and calm — a near-black surface with',
    'only the faintest texture, because game symbols will be drawn on top of it',
    'and must stay readable. Nothing detailed, bright or busy inside the panel.',
    'Same house style as the symbol set: bold clean shapes, thick even outlines,',
    'soft cel shading in two or three flat colour steps, matte, light from upper left.',
    'Straight-on flat view, no perspective, no 3D angle, no tilt.',
    shared,
    'No text, no lettering, no numbers, no reels, no symbols, no characters.',
  ].join(' ');
}

/**
 * Card ranks are drawn as glyphs, everything else as an object.
 *
 * Low-pay rows in this genre are conventionally playing-card ranks, and those
 * are the one case where lettering belongs on a symbol — so the blanket "no
 * text" rule has to know about them.
 */
const CARD_RANKS = new Set([
  'nine',
  'ten',
  'jack',
  'queen',
  'king',
  'ace',
  '9',
  '10',
  'j',
  'q',
  'k',
  'a',
]);

/**
 * The prompt is derived only from the spec, so it is stable across runs — which
 * is what lets the cache key be the prompt hash.
 *
 * Subject comes from the symbol's *name*, which is why this reads as the thing
 * it is meant to be. The stub's shape grammar picks a motif by tier instead,
 * and cheerfully drew a portrait glyph for a sea star.
 *
 * Two rules here exist because the first run got them wrong. Rank has to be
 * stated explicitly — left to itself the model gave the cheapest symbol the
 * most ornate treatment, which inverts the hierarchy a player reads value
 * from. And the backing plate has to be refused in several words, because
 * "no frame" alone still produced rocks and tiles behind some subjects while
 * others floated free, so a set of symbols did not look like a set.
 */
export function promptFor(theme: ThemeDescriptor, symbol: GameSymbol): string {
  const { palette } = theme;
  const isRank = CARD_RANKS.has(symbol.name.trim().toLowerCase());

  const subject = isRank
    ? `the single character "${symbol.name}" as a slot-machine rank glyph, ` +
      "carved from the theme's own material, one character only"
    : `"${symbol.name}"`;

  const rank =
    symbol.kind === 'wild'
      ? 'This is the WILD — the most valuable symbol on the reel. Give it the richest treatment: ' +
        'metallic accents, a sense of weight and importance, unmistakably the prize of the set.'
      : symbol.kind === 'scatter'
        ? 'This is the SCATTER — special and eye-catching, radiant, clearly set apart from ordinary symbols.'
        : symbol.tier === 'high'
          ? 'A high-value symbol: detailed and characterful, but plainer than a wild.'
          : 'A LOW-value symbol: deliberately humble and simple. No gold, no metallic accents, ' +
            'no ornament, no glow — it must read as cheaper than the detailed symbols.';

  return [
    `Flat vector game icon of ${subject}.`,
    rank,
    'One single subject, centered, floating entirely free.',
    'ABSOLUTELY NO backing plate behind the subject: no rock, no tile, no card, no badge,',
    'no circle, no rounded square, no panel, no frame, no border, no ground, no shadow.',
    'The subject alone on full transparency, nothing else in the image.',
    'House style, identical across the whole set: bold clean silhouette, thick confident outlines',
    'of even weight, soft cel shading in two or three flat colour steps, light from upper left, matte.',
    `Palette: ${palette.primary}, ${palette.secondary}, ${palette.accent}, ${palette.text}.`,
    `Theme: ${theme.description}`,
    isRank
      ? 'The only lettering allowed is that one character.'
      : 'No text, no lettering, no numerals.',
    // Scale has to be stated as a target. "Generous margin" alone drew a set at
    // wildly different sizes, and a thin subject came back covering 17.5% of its
    // tile — under the validator's floor, because sparse art reads as an empty
    // reel position. Chunky forms are the other half of the same fix.
    'The subject fills about 80% of the canvas in both directions — large and bold,',
    'with only a small even margin. Do not draw it small or thin: use solid chunky forms',
    'and thick masses rather than fine wiry lines, so it stays readable shrunk to a reel tile.',
  ].join(' ');
}
