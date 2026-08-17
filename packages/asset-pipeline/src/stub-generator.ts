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
      // Always the name, never the id. Lows used to carry the id on the theory
      // that it was a short reel letter — J, Q, K, A — which holds only for a
      // deck-themed brief. Everywhere else the id is an internal slug, and the
      // reels showed a player "RIV", "TON" and "BEL" where the game means
      // Rivet, Tongs and Bellows.
      //
      // Long names are no longer the reason to avoid them: the tile wraps.
      tierBySlot.set(symbol.assetSlot, { tier: symbol.tier, label: symbol.name });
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
      if (slot.kind === 'ui') {
        return {
          slotId: slot.id,
          kind: slot.kind,
          svg: uiSvg(slot, theme, spec.name),
          prompt: `${theme.themeId}/ui: ${slot.id}`,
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

  // `textLength` pins the rendered width instead of trusting a font-metric
  // estimate. It has to: the rasteriser falls back to whatever font it has, not
  // the Georgia the markup asks for, and a 0.6em guess overflowed "ANKH" clean
  // through its tile border. This makes the output independent of which fonts
  // the machine happens to carry.
  const labelWidth = 196;
  const lines = wrapLabel(label.toUpperCase());
  const longest = Math.max(...lines.map((line) => line.length));
  // Sized from the longest line, not from the whole string. Shrinking a
  // thirteen-character name to fit one line put "QUENCH BARREL" on the reels at
  // seventeen pixels on a 256px tile — inside the border, and unreadable.
  // Floored, because `textLength` pins the width regardless: below the floor
  // the glyphs were not getting narrower, only shorter, so a long single word
  // like EMBERWRIGHT — which has no space to wrap at — came out full width and
  // twenty pixels tall. Raising the floor condenses it instead.
  const fontSize = Math.max(
    30,
    Math.min(88, Math.floor(labelWidth / (0.85 * Math.max(1, longest)))),
  );
  const leading = Math.round(fontSize * 1.02);
  // Two lines grow upward from the single-line baseline, so the block stays
  // clear of the tile's bottom border.
  const baseline = (tier === 'low' ? 166 : 200) - (lines.length - 1) * leading;

  const text = lines
    .map((line, i) => {
      // Each line's width is scaled by its own length so the glyphs stay the
      // same size across lines; pinning both to `labelWidth` would stretch a
      // short line to match a long one.
      const width = Math.round(labelWidth * (line.length / longest));
      const fit =
        line.length > 1 ? ` textLength="${String(width)}" lengthAdjust="spacingAndGlyphs"` : '';
      return `<text x="128" y="${String(baseline + i * leading)}" text-anchor="middle"
        font-family="Georgia, 'Times New Roman', serif" font-weight="700"
        font-size="${String(fontSize)}" fill="${palette.text}"${fit}>${escapeXml(line)}</text>`;
    })
    .join('\n  ');

  const grammar = tier === 'low' ? shapeGrammar.low : shapeGrammar.high;
  const motif = tier === 'special' ? starMotif(stroke) : motifFor(grammar, stroke, seed);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="${String(slot.width)}" height="${String(slot.height)}">
  <rect x="12" y="12" width="232" height="232" rx="28" fill="${fill}" stroke="${stroke}" stroke-width="${String(strokeWidth)}"/>
  ${motif}
  ${text}
</svg>
`;
}

/**
 * Splits a label across at most two lines, balanced so neither is much longer.
 *
 * One word stays one line however long it is — hyphenating "EMBERWRIGHT" would
 * read worse than shrinking it. Anything past two words folds into two lines,
 * which is as much as a square tile holds above its motif.
 */
function wrapLabel(label: string): string[] {
  const words = label.split(/\s+/).filter(Boolean);
  if (words.length < 2) return [label];

  let best: [string, string] | null = null;
  for (let split = 1; split < words.length; split++) {
    const pair: [string, string] = [words.slice(0, split).join(' '), words.slice(split).join(' ')];
    const worst = Math.max(pair[0].length, pair[1].length);
    if (!best || worst < Math.max(best[0].length, best[1].length)) best = pair;
  }
  return best ?? [label];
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

/**
 * Control-bar furniture.
 *
 * Text here is pinned with `textLength` for the same reason symbol labels are:
 * the rasteriser substitutes its own font, so an unpinned title renders a
 * different width on every machine and the pack stops being reproducible.
 */
function uiSvg(slot: AssetSlot, theme: ThemeDescriptor, gameName: string): string {
  const { palette } = theme;
  const w = slot.width;
  const h = slot.height;
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(w)} ${String(h)}" width="${String(w)}" height="${String(h)}">`;

  if (slot.id === 'ui-panel') {
    return `${open}
  <defs>
    <linearGradient id="panel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${mix(palette.background, palette.secondary, 0.55)}"/>
      <stop offset="100%" stop-color="${palette.background}"/>
    </linearGradient>
  </defs>
  <rect width="${String(w)}" height="${String(h)}" fill="url(#panel)"/>
  <rect x="0" y="0" width="${String(w)}" height="3" fill="${palette.primary}" fill-opacity="0.75"/>
</svg>
`;
  }

  if (slot.id === 'ui-logo') {
    const text = escapeXml(gameName.toUpperCase());
    // Long titles shrink rather than overflow the plate.
    const inset = 36;
    const width = w - inset * 2;
    const fontSize = Math.min(54, Math.floor(width / (0.62 * Math.max(1, text.length))));
    return `${open}
  <rect x="6" y="6" width="${String(w - 12)}" height="${String(h - 12)}" rx="${String((h - 12) / 2)}"
        fill="${mix(palette.background, palette.primary, 0.16)}"
        stroke="${palette.primary}" stroke-width="3" stroke-opacity="0.7"/>
  <text x="${String(w / 2)}" y="${String(h / 2 + fontSize * 0.35)}" text-anchor="middle"
        font-family="Georgia, 'Times New Roman', serif" font-weight="700" letter-spacing="2"
        font-size="${String(fontSize)}" fill="${palette.text}"
        textLength="${String(width)}" lengthAdjust="spacingAndGlyphs">${text}</text>
</svg>
`;
  }

  // ui-button-spin: a ring with a chevron, so it reads as "go" without a label.
  const r = Math.min(w, h) / 2 - 10;
  const cx = w / 2;
  const cy = h / 2;
  return `${open}
  <circle cx="${String(cx)}" cy="${String(cy)}" r="${String(r)}"
          fill="${mix(palette.primary, palette.background, 0.25)}"
          stroke="${palette.text}" stroke-width="6"/>
  <circle cx="${String(cx)}" cy="${String(cy)}" r="${String(r - 14)}"
          fill="none" stroke="${palette.text}" stroke-width="3" stroke-opacity="0.5"/>
  <path d="M${String(cx - 18)} ${String(cy - 26)} L${String(cx + 26)} ${String(cy)} L${String(cx - 18)} ${String(cy + 26)} Z"
        fill="${palette.text}"/>
</svg>
`;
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
