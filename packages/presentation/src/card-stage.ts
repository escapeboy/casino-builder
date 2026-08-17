import { Container, Graphics, Sprite, Text, type Application, type Texture } from 'pixi.js';
import { symbolMap, type InstantWinSpec } from '@slotforge/spec';
import type { CardRevealStep } from '@slotforge/engine-core';
import type { AssetPack } from './assets';
import type { PresentationBus } from './events';

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 720;
const PANEL_GAP = 12;
const CELL_MAX = 170;
const BANNER_BAND = 64;
const BAR_HEIGHT = 132;
const BAR_TOP = STAGE_HEIGHT - BAR_HEIGHT;
const CARD_TOP = BANNER_BAND;
const CARD_BOTTOM = BAR_TOP - 10;
const FRAME_PAD = 32;
const SIDE_MARGIN = 40;

export interface CardStageOptions {
  readonly app: Application;
  readonly spec: InstantWinSpec;
  readonly pack: AssetPack;
  readonly onPlay?: () => void;
}

export interface CardMeters {
  readonly balanceMinor: number;
  readonly betMinor: number;
}

/**
 * The scratch-card view.
 *
 * A separate class from `PixiStage` rather than a mode inside it. The two share
 * a screen layout and nothing else: this one has no reels, no paylines, no
 * feature and no spin sequence — it shows one already-decided card. Folding it
 * into the slot stage would have meant a `gameType` branch in every method for
 * the sake of reusing a sprite grid.
 *
 * Like the slot stage it is a *subscriber to a decision*: it paints the step the
 * engine produced and never works out for itself whether the card won.
 */
export class CardStage {
  readonly #spec: InstantWinSpec;
  readonly #pack: AssetPack;
  readonly #root: Container;
  readonly #panels: Sprite[][] = [];
  readonly #highlight: Graphics;
  readonly #balanceText: Text;
  readonly #betText: Text;
  readonly #winLabel: Text;
  readonly #winText: Text;
  readonly #bannerText: Text;
  readonly #slotBySymbol: Map<string, string>;
  readonly #cell: number;
  #unsubscribe: (() => void) | null = null;

  constructor(options: CardStageOptions) {
    this.#spec = options.spec;
    this.#pack = options.pack;
    this.#slotBySymbol = new Map(
      [...symbolMap(options.spec)].map(([id, symbol]) => [id, symbol.assetSlot]),
    );

    const { rows, cols } = options.spec.card;
    this.#root = new Container();
    options.app.stage.addChild(this.#root);

    const background = new Sprite(this.#texture('background'));
    background.width = STAGE_WIDTH;
    background.height = STAGE_HEIGHT;
    this.#root.addChild(background);

    const availableWidth = STAGE_WIDTH - SIDE_MARGIN * 2 - FRAME_PAD * 2;
    const availableHeight = CARD_BOTTOM - CARD_TOP - FRAME_PAD * 2;
    const cell = Math.floor(
      Math.min(
        (availableWidth - (cols - 1) * PANEL_GAP) / cols,
        (availableHeight - (rows - 1) * PANEL_GAP) / rows,
        CELL_MAX,
      ),
    );
    this.#cell = cell;

    const cardWidth = cols * cell + (cols - 1) * PANEL_GAP;
    const cardHeight = rows * cell + (rows - 1) * PANEL_GAP;
    const originX = Math.round((STAGE_WIDTH - cardWidth) / 2);
    const originY = Math.round(CARD_TOP + (CARD_BOTTOM - CARD_TOP - cardHeight) / 2);

    const frameTexture = this.#pack.textures.get('reel-frame');
    if (frameTexture) {
      const frame = new Sprite(frameTexture);
      frame.width = cardWidth + FRAME_PAD * 2;
      frame.height = cardHeight + FRAME_PAD * 2;
      frame.position.set(originX - FRAME_PAD, originY - FRAME_PAD);
      this.#root.addChild(frame);
    }

    const card = new Container();
    card.position.set(originX, originY);
    this.#root.addChild(card);

    for (let col = 0; col < cols; col++) {
      const column: Sprite[] = [];
      for (let row = 0; row < rows; row++) {
        const sprite = new Sprite();
        sprite.width = cell;
        sprite.height = cell;
        sprite.position.set(col * (cell + PANEL_GAP), row * (cell + PANEL_GAP));
        card.addChild(sprite);
        column.push(sprite);
      }
      this.#panels.push(column);
    }

    this.#highlight = new Graphics();
    card.addChild(this.#highlight);

    const { palette } = options.spec.art;
    this.#bannerText = new Text({
      text: '',
      style: {
        fill: palette.primary,
        fontFamily: 'Georgia, serif',
        fontSize: 44,
        fontWeight: '700',
      },
    });
    this.#bannerText.anchor.set(0.5, 0.5);
    this.#bannerText.position.set(STAGE_WIDTH / 2, BANNER_BAND / 2);
    this.#root.addChild(this.#bannerText);

    const barTexture = this.#pack.textures.get('ui-panel');
    if (barTexture) {
      const bar = new Sprite(barTexture);
      bar.width = STAGE_WIDTH;
      bar.height = BAR_HEIGHT;
      bar.position.set(0, BAR_TOP);
      this.#root.addChild(bar);
    }

    const logoTexture = this.#pack.textures.get('ui-logo');
    if (logoTexture) {
      const logo = new Sprite(logoTexture);
      logo.width = 340;
      logo.height = 64;
      logo.position.set(SIDE_MARGIN, BAR_TOP + (BAR_HEIGHT - 64) / 2);
      this.#root.addChild(logo);
    }

    const label = (text: string, x: number): Text => {
      const node = new Text({
        text,
        style: {
          fill: palette.primary,
          fontFamily: 'Georgia, serif',
          fontSize: 15,
          fontWeight: '700',
          letterSpacing: 2,
        },
      });
      node.position.set(x, BAR_TOP + 34);
      this.#root.addChild(node);
      return node;
    };
    const value = (x: number): Text => {
      const node = new Text({
        text: '—',
        style: {
          fill: palette.text,
          fontFamily: 'Georgia, serif',
          fontSize: 30,
          fontWeight: '700',
        },
      });
      node.position.set(x, BAR_TOP + 58);
      this.#root.addChild(node);
      return node;
    };

    label('BALANCE', 440);
    this.#balanceText = value(440);
    label('PRICE', 660);
    this.#betText = value(660);
    this.#winLabel = label('WIN', 830);
    this.#winText = value(830);

    const buttonTexture = this.#pack.textures.get('ui-button-spin');
    if (buttonTexture) {
      const button = new Sprite(buttonTexture);
      button.width = 96;
      button.height = 96;
      button.position.set(STAGE_WIDTH - SIDE_MARGIN - 96, BAR_TOP + (BAR_HEIGHT - 96) / 2);
      if (options.onPlay) {
        button.eventMode = 'static';
        button.cursor = 'pointer';
        button.on('pointertap', options.onPlay);
      }
      this.#root.addChild(button);
    }
  }

  #texture(slotId: string): Texture {
    const texture = this.#pack.textures.get(slotId);
    if (!texture) throw new Error(`asset pack has no texture for slot "${slotId}"`);
    return texture;
  }

  /**
   * Subscribes the view to a bus, exactly as the slot stage does.
   *
   * The stage paints only what arrives as an event, so the log the contract
   * verifies and the pixels the player sees come from the same source.
   */
  attach(bus: PresentationBus): () => void {
    this.#unsubscribe?.();
    this.#unsubscribe = bus.on((event) => {
      if (event.type === 'card:revealed') {
        this.showCard({
          kind: 'card-reveal',
          index: event.stepIndex,
          panels: event.panels,
          matchSymbolId: event.matchSymbolId,
          matched: event.matched,
          prizeId: event.prizeId,
          win: event.win,
        });
      }
    });
    return this.#unsubscribe;
  }

  setMeters(meters: CardMeters): void {
    this.#balanceText.text = formatMoney(meters.balanceMinor, this.#spec);
    this.#betText.text = formatMoney(meters.betMinor, this.#spec);
  }

  /**
   * Paints one revealed card.
   *
   * Everything drawn here comes out of the step: which symbols sit where, which
   * of them matched, and what it paid. The stage does not count panels to decide
   * whether there was a win — if it did, a filler bug would be hidden by a view
   * that agreed with itself.
   */
  showCard(step: CardRevealStep): void {
    this.#highlight.clear();

    step.panels.forEach((column, col) => {
      column.forEach((symbolId, row) => {
        const sprite = this.#panels[col]?.[row];
        if (!sprite) return;
        const slot = this.#slotBySymbol.get(symbolId);
        if (!slot) throw new Error(`spec has no asset slot for symbol "${symbolId}"`);
        sprite.texture = this.#texture(slot);
        sprite.alpha = step.matchSymbolId === null || symbolId === step.matchSymbolId ? 1 : 0.45;
      });
    });

    for (const [col, row] of step.matched) {
      this.#highlight
        .rect(
          col * (this.#cell + PANEL_GAP),
          row * (this.#cell + PANEL_GAP),
          this.#cell,
          this.#cell,
        )
        .stroke({ width: 6, color: this.#spec.art.palette.accent });
    }

    if (step.win > 0) {
      this.#winLabel.text = 'WIN';
      this.#winText.text = formatMoney(step.win, this.#spec);
      this.#bannerText.text = `${String(step.matchSymbolId ?? '')} — ${formatMoney(step.win, this.#spec)}`;
    } else {
      this.#winLabel.text = 'NO WIN';
      this.#winText.text = '—';
      this.#bannerText.text = 'NO MATCH';
    }
  }
}

function formatMoney(minor: number, spec: InstantWinSpec): string {
  const digits = spec.bet.currencyMinorDigits;
  if (digits === 0) return String(minor);
  return (minor / 10 ** digits).toFixed(digits);
}
