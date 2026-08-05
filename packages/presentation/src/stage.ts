import { Container, Graphics, Sprite, Text, type Application, type Texture } from 'pixi.js';
import { paylines, symbolMap, type GameSpec } from '@slotforge/spec';
import type { RoundScenario } from '@slotforge/engine-core';
import type { AssetPack } from './assets';
import type { PresentationBus, PresentationEvent } from './events';

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 720;
const CELL = 150;
const CELL_GAP = 8;

export interface StageOptions {
  readonly app: Application;
  readonly spec: GameSpec;
  readonly pack: AssetPack;
}

/**
 * The PixiJS view.
 *
 * It is a *subscriber*: everything it draws comes from events the player
 * emitted, and every event was read out of the scenario. The stage holds no
 * game state of its own beyond what is needed to animate, and it never consults
 * the paytable — the only spec data it reads is layout (grid size, payline
 * shapes for highlighting, symbol-to-asset mapping).
 */
export class PixiStage {
  readonly #spec: GameSpec;
  readonly #pack: AssetPack;
  readonly #root: Container;
  readonly #cells: Sprite[][] = [];
  readonly #highlight: Graphics;
  readonly #winText: Text;
  readonly #bannerText: Text;
  readonly #slotBySymbol: Map<string, string>;
  #unsubscribe: (() => void) | null = null;
  #idleGrid: readonly (readonly string[])[] | null = null;

  constructor(options: StageOptions) {
    this.#spec = options.spec;
    this.#pack = options.pack;
    this.#slotBySymbol = new Map(
      [...symbolMap(options.spec)].map(([id, symbol]) => [id, symbol.assetSlot]),
    );

    const { rows, cols } = options.spec.grid;
    this.#root = new Container();
    options.app.stage.addChild(this.#root);

    const background = new Sprite(this.#texture('background'));
    background.width = STAGE_WIDTH;
    background.height = STAGE_HEIGHT;
    this.#root.addChild(background);

    const gridWidth = cols * CELL + (cols - 1) * CELL_GAP;
    const gridHeight = rows * CELL + (rows - 1) * CELL_GAP;
    const originX = (STAGE_WIDTH - gridWidth) / 2;
    const originY = (STAGE_HEIGHT - gridHeight) / 2 - 20;

    const frameTexture = this.#pack.textures.get('reel-frame');
    if (frameTexture) {
      const frame = new Sprite(frameTexture);
      frame.width = gridWidth + 64;
      frame.height = gridHeight + 64;
      frame.position.set(originX - 32, originY - 32);
      this.#root.addChild(frame);
    }

    const grid = new Container();
    grid.position.set(originX, originY);
    this.#root.addChild(grid);

    for (let col = 0; col < cols; col++) {
      const column: Sprite[] = [];
      for (let row = 0; row < rows; row++) {
        const sprite = new Sprite();
        sprite.width = CELL;
        sprite.height = CELL;
        sprite.position.set(col * (CELL + CELL_GAP), row * (CELL + CELL_GAP));
        grid.addChild(sprite);
        column.push(sprite);
      }
      this.#cells.push(column);
    }

    this.#highlight = new Graphics();
    grid.addChild(this.#highlight);

    this.#winText = new Text({
      text: '',
      style: {
        fill: options.spec.art.palette.text,
        fontFamily: 'Georgia, serif',
        fontSize: 34,
        fontWeight: '700',
      },
    });
    this.#winText.position.set(originX, originY + gridHeight + 24);
    this.#root.addChild(this.#winText);

    this.#bannerText = new Text({
      text: '',
      style: {
        fill: options.spec.art.palette.primary,
        fontFamily: 'Georgia, serif',
        fontSize: 52,
        fontWeight: '700',
      },
    });
    this.#bannerText.anchor.set(0.5, 0.5);
    // Above the reel frame, not across it: at the default grid size the frame's
    // top edge sits at y=75, and a centred banner at y=76 cut straight through it.
    this.#bannerText.position.set(STAGE_WIDTH / 2, Math.max(34, originY - 66));
    this.#root.addChild(this.#bannerText);
  }

  #texture(slotId: string): Texture {
    const texture = this.#pack.textures.get(slotId);
    if (!texture) throw new Error(`asset pack has no texture for slot "${slotId}"`);
    return texture;
  }

  #textureForSymbol(symbolId: string): Texture {
    const slot = this.#slotBySymbol.get(symbolId);
    if (!slot) throw new Error(`spec has no asset slot for symbol "${symbolId}"`);
    return this.#texture(slot);
  }

  /**
   * Clears every transient visual back to the idle board.
   *
   * Needed by `seekTo` (S6): a visual baseline must depend only on *which*
   * events have been replayed, never on what was on screen beforehand.
   */
  reset(): void {
    this.#winText.text = '';
    this.#bannerText.text = '';
    this.#highlight.clear();
    if (this.#idleGrid) this.showGrid(this.#idleGrid);
  }

  /** Paints a grid without animation — used for the idle state and screenshots. */
  showGrid(grid: readonly (readonly string[])[]): void {
    this.#idleGrid = grid;
    grid.forEach((column, col) => {
      column.forEach((symbolId, row) => {
        const sprite = this.#cells[col]?.[row];
        if (!sprite) return;
        sprite.texture = this.#textureForSymbol(symbolId);
        sprite.alpha = 1;
      });
    });
  }

  attach(bus: PresentationBus, scenario: RoundScenario): () => void {
    this.#unsubscribe?.();
    this.#unsubscribe = bus.on((event) => {
      this.#handle(event, scenario);
    });
    return this.#unsubscribe;
  }

  #handle(event: PresentationEvent, scenario: RoundScenario): void {
    switch (event.type) {
      case 'round:started':
        this.#winText.text = '';
        this.#bannerText.text = '';
        this.#highlight.clear();
        break;

      case 'spin:started':
        this.#highlight.clear();
        for (const column of this.#cells) for (const sprite of column) sprite.alpha = 0.35;
        break;

      case 'reel:stopped': {
        const column = this.#cells[event.reel];
        if (!column) break;
        event.symbols.forEach((symbolId, row) => {
          const sprite = column[row];
          if (!sprite) return;
          sprite.texture = this.#textureForSymbol(symbolId);
          sprite.alpha = 1;
        });
        break;
      }

      case 'win:presented': {
        this.#drawHighlight(event.lineId, scenario, event.stepIndex);
        this.#winText.text = `${event.tier.toUpperCase()} WIN  ${formatMoney(event.amount, this.#spec)}`;
        break;
      }

      case 'feature:entered':
        this.#bannerText.text = `FREE SPINS  x${String(event.spinsAwarded)}`;
        break;
      case 'feature:retriggered':
        this.#bannerText.text = `+${String(event.spinsAwarded)} FREE SPINS`;
        break;
      case 'feature:exited':
        this.#bannerText.text = `FEATURE WIN  ${formatMoney(event.featureWin, this.#spec)}`;
        break;
      case 'cap:applied':
        this.#bannerText.text = 'MAX WIN';
        break;

      case 'round:settled':
        this.#highlight.clear();
        this.#winText.text =
          event.win > 0 ? `WIN  ${formatMoney(event.win, this.#spec)}` : 'NO WIN';
        break;
    }
  }

  #drawHighlight(winId: string, scenario: RoundScenario, stepIndex: number): void {
    this.#highlight.clear();
    const step = scenario.steps[stepIndex];
    if (!step || !('grid' in step)) return;

    const cells: [number, number][] = [];
    const line = paylines(this.#spec).find((l) => l.id === winId);
    if (line) {
      line.positions.forEach((row, col) => cells.push([col, row]));
    } else if (winId.startsWith('SCATTER:')) {
      const symbolId = winId.slice('SCATTER:'.length);
      step.grid.forEach((column, col) => {
        column.forEach((id, row) => {
          if (id === symbolId) cells.push([col, row]);
        });
      });
    }

    for (const [col, row] of cells) {
      this.#highlight
        .rect(col * (CELL + CELL_GAP), row * (CELL + CELL_GAP), CELL, CELL)
        .stroke({ width: 5, color: this.#spec.art.palette.accent });
    }
  }
}

function formatMoney(minor: number, spec: GameSpec): string {
  const digits = spec.bet.currencyMinorDigits;
  if (digits === 0) return String(minor);
  const divisor = 10 ** digits;
  return (minor / divisor).toFixed(digits);
}
