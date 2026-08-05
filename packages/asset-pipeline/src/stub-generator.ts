import { symbolMap, type AssetSlot, type GameSpec, type ThemeDescriptor } from '@slotforge/spec';
import type { AssetGenerator, GenerateRequest, GeneratedAsset } from './types';

/**
 * Procedural SVG from the theme descriptor.
 *
 * This is the generator every gate runs. It is deterministic, offline, and
 * instant — the three properties a model-backed generator cannot offer — so the
 * pipeline's validators, packer and downstream visual gates are all exercised on
 * every CI run rather than only when someone has an API key.
 *
 * The shape grammar is driven by `art.shapeGrammar` and `symbol.tier`, so a
 * different theme descriptor really does produce different art rather than the
 * same art recoloured.
 */
export class StubGenerator implements AssetGenerator {
  readonly id = 'stub-procedural-svg';
  readonly requiresNetwork = false;

  generate(request: GenerateRequest): Promise<GeneratedAsset[]> {
    const { spec, theme } = request;
    const symbols = symbolMap(spec);
    const tierBySlot = new Map<string, { tier: string; label: string }>();
    for (const symbol of symbols.values()) {
      // The brief's grammar: low-pay symbols are ornamented letters/numbers,
      // high-pay ones are themed motifs. So lows carry the short reel id (J, Q,
      // K, A) and everything else its name — "ALABASTER GLYPH" squeezed into a
      // 150px tile is technically legible and practically unreadable.
      tierBySlot.set(symbol.assetSlot, {
        tier: symbol.tier,
        label: symbol.tier === 'low' ? symbol.id : symbol.name,
      });
    }

    const assets: GeneratedAsset[] = theme.assetSlots.map((slot) => {
      const symbol = tierBySlot.get(slot.id);
      if (slot.kind === 'symbol' && symbol) {
        return {
          slotId: slot.id,
          kind: slot.kind,
          svg: symbolSvg(slot, theme, symbol.tier, symbol.label),
          prompt: `${theme.themeId}/${symbol.tier}: ${symbol.label}`,
        };
      }
      return {
        slotId: slot.id,
        kind: slot.kind,
        svg: furnitureSvg(slot, theme),
        prompt: `${theme.themeId}/${slot.kind}`,
      };
    });

    return Promise.resolve(assets);
  }
}

/** Deterministic per-slot variation, so sibling symbols are not identical. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c === "'" ? '&apos;' : '&quot;',
  );
}

/** Mixes two hex colours. Used to give each symbol its own shade within the palette. */
function mix(a: string, b: string, t: number): string {
  const parse = (hex: string): [number, number, number] => [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
  const [ar, ag, ab] = parse(a);
  const [br, bg, bb] = parse(b);
  const channel = (x: number, y: number): string =>
    Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(ar, br)}${channel(ag, bg)}${channel(ab, bb)}`;
}

/**
 * Symbol tiles.
 *
 * Labels are sized to fit the tile: a fixed font size clipped "ANKH" straight
 * through the border when the fixture pack did this, and the S7 legibility
 * validator now fails that outright.
 */
function symbolSvg(slot: AssetSlot, theme: ThemeDescriptor, tier: string, label: string): string {
  const { palette, shapeGrammar } = theme;
  const seed = hash(slot.id);
  const shade = ((seed >>> 8) % 40) / 100;

  const fill =
    tier === 'special'
      ? mix(palette.accent, palette.primary, shade)
      : tier === 'high'
        ? mix(palette.primary, palette.background, shade * 0.5)
        : mix(palette.secondary, palette.background, shade * 0.4);
  const stroke = tier === 'low' ? palette.primary : palette.text;
  const strokeWidth = tier === 'low' ? 6 : 10;

  const text = escapeXml(label.toUpperCase());
  // `textLength` pins the rendered width instead of trusting a font-metric
  // estimate. It has to: the rasteriser falls back to whatever font it has, not
  // the Georgia the markup asks for, and a 0.6em guess overflowed "ANKH" clean
  // through its tile border. This makes the output independent of which fonts
  // the machine happens to carry.
  const labelWidth = 196;
  const fontSize = Math.min(90, Math.floor(labelWidth / (0.85 * Math.max(1, text.length))));
  const fit =
    text.length > 1 ? ` textLength="${String(labelWidth)}" lengthAdjust="spacingAndGlyphs"` : '';

  const grammar = tier === 'low' ? shapeGrammar.low : shapeGrammar.high;
  const motif = tier === 'special' ? starMotif(stroke) : motifFor(grammar, stroke, seed);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="${String(slot.width)}" height="${String(slot.height)}">
  <rect x="12" y="12" width="232" height="232" rx="28" fill="${fill}" stroke="${stroke}" stroke-width="${String(strokeWidth)}"/>
  ${motif}
  <text x="128" y="${tier === 'low' ? '166' : '200'}" text-anchor="middle"
        font-family="Georgia, 'Times New Roman', serif" font-weight="700"
        font-size="${String(fontSize)}" fill="${palette.text}"${fit}>${text}</text>
</svg>
`;
}

/** The shape grammar: a different descriptor really does draw something different. */
function motifFor(grammar: string, stroke: string, seed: number): string {
  const jitter = (seed >>> 3) % 12;
  switch (grammar) {
    case 'ornamented-glyph':
      return `<path d="M64 ${String(58 + jitter)} h128 M64 ${String(70 + jitter)} h128" stroke="${stroke}" stroke-width="5" fill="none"/>`;
    case 'gemstone':
      return `<polygon points="128,42 178,84 158,132 98,132 78,84" fill="none" stroke="${stroke}" stroke-width="7"/>`;
    case 'card-pip':
      return `<circle cx="${String(100 + jitter)}" cy="80" r="14" fill="${stroke}"/><circle cx="${String(156 - jitter)}" cy="80" r="14" fill="${stroke}"/>`;
    case 'character-portrait':
      return `<circle cx="128" cy="80" r="34" fill="none" stroke="${stroke}" stroke-width="8"/><path d="M92 128 q36 -26 72 0" fill="none" stroke="${stroke}" stroke-width="7"/>`;
    case 'artifact':
      return `<rect x="98" y="${String(46 + jitter / 2)}" width="60" height="72" rx="10" fill="none" stroke="${stroke}" stroke-width="8"/>`;
    case 'themed-motif':
    default:
      return `<circle cx="128" cy="84" r="38" fill="none" stroke="${stroke}" stroke-width="8"/>`;
  }
}

function starMotif(stroke: string): string {
  return `<polygon points="128,32 143,78 192,78 152,107 167,153 128,124 89,153 104,107 64,78 113,78"
             fill="none" stroke="${stroke}" stroke-width="6"/>`;
}

function furnitureSvg(slot: AssetSlot, theme: ThemeDescriptor): string {
  const { palette } = theme;
  if (slot.kind === 'background') {
    const rings = Array.from(
      { length: 9 },
      (_, i) =>
        `<rect x="${String(40 + i * 8)}" y="${String(40 + i * 8)}" width="${String(slot.width - 80 - i * 16)}" height="${String(slot.height - 80 - i * 16)}" rx="18"/>`,
    ).join('\n    ');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(slot.width)} ${String(slot.height)}" width="${String(slot.width)}" height="${String(slot.height)}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${mix(palette.background, palette.primary, 0.12)}"/>
      <stop offset="100%" stop-color="${palette.background}"/>
    </linearGradient>
  </defs>
  <rect width="${String(slot.width)}" height="${String(slot.height)}" fill="url(#bg)"/>
  <g stroke="${palette.primary}" stroke-opacity="0.18" stroke-width="2" fill="none">
    ${rings}
  </g>
</svg>
`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(slot.width)} ${String(slot.height)}" width="${String(slot.width)}" height="${String(slot.height)}">
  <rect x="8" y="8" width="${String(slot.width - 16)}" height="${String(slot.height - 16)}" rx="20"
        fill="none" stroke="${palette.primary}" stroke-width="10"/>
  <rect x="26" y="26" width="${String(slot.width - 52)}" height="${String(slot.height - 52)}" rx="12"
        fill="#000000" fill-opacity="0.35"/>
</svg>
`;
}

/** Every generator the pipeline knows about, by id. */
export function generatorFor(id: string, spec: GameSpec): AssetGenerator {
  void spec;
  if (id === 'stub-procedural-svg') return new StubGenerator();
  throw new Error(
    `unknown asset generator "${id}". The network-backed adapter is opt-in and never runs in gates.`,
  );
}
