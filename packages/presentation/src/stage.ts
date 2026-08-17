import { Container, Graphics, Sprite, Text, type Application, type Texture } from 'pixi.js';
import { paylines, symbolMap, totalBetMinor, type ReelSlotSpec } from '@slotforge/spec';
import type { RoundScenario } from '@slotforge/engine-core';
import type { AssetPack } from './assets';
import type { PresentationBus, PresentationEvent } from './events';

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 720;
const CELL_GAP = 8;
/** Cells never grow past this, or a 3x3 board fills the screen with four symbols. */
const CELL_MAX = 150;
/** Reserved bands, top to bottom: banner, reels (frame padding included), panel. */
const BANNER_BAND = 64;
const PANEL_HEIGHT = 132;
const PANEL_TOP = STAGE_HEIGHT - PANEL_HEIGHT;
const REEL_TOP = BANNER_BAND;
const REEL_BOTTOM = PANEL_TOP - 10;
const FRAME_PAD = 32;
const SIDE_MARGIN = 40;

export interface StageOptions {
  readonly app: Application;
  readonly spec: ReelSlotSpec;
  readonly pack: AssetPack;
  /** Called when the player presses spin. Absent leaves the button inert. */
  readonly onSpin?: () => void;
}

export interface Meters {
  readonly balanceMinor: number;
  readonly betMinor: number;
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
  readonly #spec: ReelSlotSpec;
  readonly #pack: AssetPack;
  readonly #root: Container;
  readonly #cells: Sprite[][] = [];
  /** Per-cell value labels and their backing plates, used only by hold-and-spin. */
  readonly #values: Text[][] = [];
  readonly #valuePlates: Graphics;
  readonly #highlight: Graphics;
  readonly #winText: Text;
  readonly #winLabel: Text;
  readonly #balanceText: Text;
  readonly #betText: Text;
  readonly #bannerText: Text;
  readonly #slotBySymbol: Map<string, string>;
  /**
   * Symbol ids that stand in for others when highlighting a ways run.
   *
   * A wild whose `substitutesFor` is restricted could be highlighted where it
   * did not actually pay — the same order of approximation as drawing a whole
   * payline rather than only its matching run, which this stage has always done.
   */
  readonly #wilds: Set<string>;
  /** Column pitch, and the symbol size on a board whose reels are all one height. */
  readonly #cell: number;
  /** The fixed height every reel fills, whatever its own row count. */
  readonly #windowH: number;
  readonly #rows: number;
  readonly #totalBet: number;
  /** Rows currently showing per reel. Only a megaways board ever varies. */
  readonly #heights: number[];
  #unsubscribe: (() => void) | null = null;
  #idleGrid: readonly (readonly string[])[] | null = null;

  constructor(options: StageOptions) {
    this.#spec = options.spec;
    this.#pack = options.pack;
    this.#slotBySymbol = new Map(
      [...symbolMap(options.spec)].map(([id, symbol]) => [id, symbol.assetSlot]),
    );
    this.#wilds = new Set(
      [...symbolMap(options.spec)].filter(([, s]) => s.kind === 'wild').map(([id]) => id),
    );

    const { rows, cols } = options.spec.grid;
    this.#root = new Container();
    options.app.stage.addChild(this.#root);

    const background = new Sprite(this.#texture('background'));
    background.width = STAGE_WIDTH;
    background.height = STAGE_HEIGHT;
    this.#root.addChild(background);

    // The cell is derived, not fixed. A fixed 150px cell made a 4-row board
    // 624px tall on a 720px stage, which left no room above the frame and drove
    // the banner down through the top row of symbols.
    const availableWidth = STAGE_WIDTH - SIDE_MARGIN * 2 - FRAME_PAD * 2;
    const availableHeight = REEL_BOTTOM - REEL_TOP - FRAME_PAD * 2;
    const widthFit = (availableWidth - (cols - 1) * CELL_GAP) / cols;
    const heightFit = (availableHeight - (rows - 1) * CELL_GAP) / rows;

    /**
     * A megaways board is a fixed *window* each reel fills, not a grid of equal
     * cells. Sized as a grid it obeyed the tallest reel: seven rows forced a
     * 57px cell, the board used 460 of 1200 available pixels, and every reel
     * shorter than seven hung from the top of a frame with a hole under it.
     *
     * So the column is allowed to be wider than it is tall — up to twice, which
     * is what a real one looks like — and each reel's symbols are sized to that
     * reel. On a board whose reels are all one height this expression is
     * `min(widthFit, heightFit, CELL_MAX)`, exactly what it was before.
     */
    const ragged = options.spec.payMode.kind === 'megaways';
    const cell = Math.floor(Math.min(widthFit, ragged ? heightFit * 2 : heightFit, CELL_MAX));
    this.#cell = cell;
    this.#rows = rows;
    this.#totalBet = totalBetMinor(options.spec);
    this.#heights = new Array<number>(cols).fill(rows);
    this.#windowH = ragged ? availableHeight : rows * cell + (rows - 1) * CELL_GAP;

    const gridWidth = cols * cell + (cols - 1) * CELL_GAP;
    const gridHeight = this.#windowH;
    const originX = Math.round((STAGE_WIDTH - gridWidth) / 2);
    const originY = Math.round(REEL_TOP + (REEL_BOTTOM - REEL_TOP - gridHeight) / 2);

    const frameTexture = this.#pack.textures.get('reel-frame');
    if (frameTexture) {
      const frame = new Sprite(frameTexture);
      frame.width = gridWidth + FRAME_PAD * 2;
      frame.height = gridHeight + FRAME_PAD * 2;
      frame.position.set(originX - FRAME_PAD, originY - FRAME_PAD);
      this.#root.addChild(frame);
    }

    const grid = new Container();
    grid.position.set(originX, originY);
    this.#root.addChild(grid);

    for (let col = 0; col < cols; col++) {
      const column: Sprite[] = [];
      for (let row = 0; row < rows; row++) {
        const sprite = new Sprite();
        grid.addChild(sprite);
        column.push(sprite);
      }
      this.#cells.push(column);
    }

    // What a locked cell is worth, on a plate over the tile. The step carries a
    // `multiplierX` per cell and nothing was drawing it, so the board showed a
    // screen of stuck symbols and a total with no visible arithmetic. Added
    // after every sprite so no later reel paints over an earlier reel's plate.
    //
    // Built and attached only for a game that actually holds. A `Text` costs a
    // texture and a scene-graph node even while empty, and the perf smoke sits
    // close enough to its 17 ms budget that it is worth this layer adding
    // *nothing* to the render path of a game that will never use it.
    const holds = options.spec.features?.holdAndSpin !== undefined;
    this.#valuePlates = new Graphics();
    if (holds) grid.addChild(this.#valuePlates);
    for (let col = 0; holds && col < cols; col++) {
      const values: Text[] = [];
      for (let row = 0; row < rows; row++) {
        const value = new Text({
          text: '',
          style: {
            fill: options.spec.art.palette.text,
            fontFamily: 'Georgia, serif',
            fontSize: Math.max(13, Math.round(cell * 0.24)),
            fontWeight: '700',
          },
        });
        value.anchor.set(0.5, 0.5);
        grid.addChild(value);
        values.push(value);
      }
      this.#values.push(values);
    }
    for (let col = 0; col < cols; col++) this.#layout(col);

    this.#highlight = new Graphics();
    grid.addChild(this.#highlight);

    this.#bannerText = new Text({
      text: '',
      style: {
        fill: options.spec.art.palette.primary,
        fontFamily: 'Georgia, serif',
        fontSize: 44,
        fontWeight: '700',
      },
    });
    this.#bannerText.anchor.set(0.5, 0.5);
    this.#bannerText.position.set(STAGE_WIDTH / 2, BANNER_BAND / 2);
    this.#root.addChild(this.#bannerText);

    const meters = this.#buildPanel(options);
    this.#balanceText = meters.balance;
    this.#betText = meters.bet;
    this.#winLabel = meters.winLabel;
    this.#winText = meters.win;
  }

  /**
   * The control bar: logo, meters, spin button.
   *
   * The meters are live `Text`, not baked art — only the plate, the title and
   * the button come from the asset pack, so a number never has to survive a
   * rasteriser round-trip to stay correct.
   */
  #buildPanel(options: StageOptions): {
    balance: Text;
    bet: Text;
    winLabel: Text;
    win: Text;
  } {
    const { palette } = options.spec.art;

    // Everything in here is drawn once and never changes: the plate, the title
    // and the six caption words. Grouping it and caching it as one texture
    // collapses what were separate draw calls — each `Text` carries its own
    // texture and breaks the sprite batch it sits between. Only the four live
    // numbers stay outside, because those really do change.
    const furniture = new Container();
    this.#root.addChild(furniture);

    const panelTexture = this.#pack.textures.get('ui-panel');
    if (panelTexture) {
      const panel = new Sprite(panelTexture);
      panel.width = STAGE_WIDTH;
      panel.height = PANEL_HEIGHT;
      panel.position.set(0, PANEL_TOP);
      furniture.addChild(panel);
    }

    const logoTexture = this.#pack.textures.get('ui-logo');
    if (logoTexture) {
      const logo = new Sprite(logoTexture);
      logo.width = 340;
      logo.height = 64;
      logo.position.set(SIDE_MARGIN, PANEL_TOP + (PANEL_HEIGHT - 64) / 2);
      furniture.addChild(logo);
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
      node.position.set(x, PANEL_TOP + 34);
      furniture.addChild(node);
      return node;
    };
    const value = (x: number): Text => {
      const node = new Text({
        text: '',
        style: {
          fill: palette.text,
          fontFamily: 'Georgia, serif',
          fontSize: 30,
          fontWeight: '700',
        },
      });
      node.position.set(x, PANEL_TOP + 58);
      this.#root.addChild(node);
      return node;
    };

    label('BALANCE', 440);
    const balance = value(440);
    label('BET', 660);
    const bet = value(660);
    const win = value(830);

    // Outside the cached group: this one is rewritten on every win tier.
    const winLabel = new Text({
      text: 'WIN',
      style: {
        fill: palette.primary,
        fontFamily: 'Georgia, serif',
        fontSize: 15,
        fontWeight: '700',
        letterSpacing: 2,
      },
    });
    winLabel.position.set(830, PANEL_TOP + 34);
    this.#root.addChild(winLabel);

    furniture.cacheAsTexture(true);

    const buttonTexture = this.#pack.textures.get('ui-button-spin');
    if (buttonTexture) {
      const button = new Sprite(buttonTexture);
      button.width = 96;
      button.height = 96;
      button.position.set(STAGE_WIDTH - SIDE_MARGIN - 96, PANEL_TOP + (PANEL_HEIGHT - 96) / 2);
      if (options.onSpin) {
        button.eventMode = 'static';
        button.cursor = 'pointer';
        button.on('pointertap', options.onSpin);
      }
      this.#root.addChild(button);
    }

    return { balance, bet, winLabel, win };
  }

  /**
   * Balance and bet are the shell's state, so the stage is told them rather
   * than deriving them.
   *
   * Deliberately *not* driven by the event log: seeking replays a prefix of the
   * log to rebuild a frame, and a balance reconstructed that way would show the
   * post-round figure on a mid-round frame. Keeping it outside the log means a
   * seeked frame never displays a number the round had not reached yet.
   */
  setMeters(meters: Meters): void {
    this.#balanceText.text = formatMoney(meters.balanceMinor, this.#spec);
    this.#betText.text = formatMoney(meters.betMinor, this.#spec);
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
    this.#winText.text = '—';
    this.#winLabel.text = 'WIN';
    this.#bannerText.text = '';
    this.#highlight.clear();
    this.#clearValues();
    if (this.#idleGrid) this.showGrid(this.#idleGrid);
  }

  /** Paints a grid without animation — used for the idle state and screenshots. */
  showGrid(grid: readonly (readonly string[])[]): void {
    this.#idleGrid = grid;
    this.#setHeights(grid.map((column) => column.length));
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
        this.#winLabel.text = 'WIN';
        this.#bannerText.text = '';
        this.#highlight.clear();
        this.#clearValues();
        break;

      case 'spin:started':
        this.#highlight.clear();
        for (const column of this.#cells) for (const sprite of column) sprite.alpha = 0.35;
        break;

      case 'reel:stopped': {
        const column = this.#cells[event.reel];
        if (!column) break;
        const heights = [...this.#heights];
        heights[event.reel] = event.symbols.length;
        this.#setHeights(heights);
        event.symbols.forEach((symbolId, row) => {
          const sprite = column[row];
          if (!sprite) return;
          sprite.texture = this.#textureForSymbol(symbolId);
          sprite.alpha = 1;
        });
        // A megaways reel is shorter than the grid it sits in, and the sprites
        // past its height still hold the previous spin's symbols. Hiding them
        // is not cosmetic: leaving them visible would show the player symbols
        // that were never on this board and never paid.
        for (let row = event.symbols.length; row < column.length; row++) {
          const sprite = column[row];
          if (sprite) sprite.alpha = 0;
        }
        break;
      }

      case 'cascade:stepped': {
        // Repaint the whole grid from the event rather than clearing the cells
        // this stage thinks were cleared. The event carries the refilled board
        // the engine produced; deriving it here would be the stage agreeing
        // with its own arithmetic instead of with the round.
        this.#highlight.clear();
        this.#setHeights(event.grid.map((column) => column.length));
        event.grid.forEach((column, col) => {
          const sprites = this.#cells[col];
          if (!sprites) return;
          column.forEach((symbolId, row) => {
            const sprite = sprites[row];
            if (!sprite) return;
            sprite.texture = this.#textureForSymbol(symbolId);
            sprite.alpha = 1;
          });
        });
        break;
      }

      case 'hold:respun': {
        // Same rule as the cascade branch: repaint from the event's board. The
        // locked cells are already in it, so the stage never has to remember
        // which ones stuck — remembering would be a second source of truth.
        this.#highlight.clear();
        this.#setHeights(event.grid.map((column) => column.length));
        event.grid.forEach((column, col) => {
          const sprites = this.#cells[col];
          if (!sprites) return;
          column.forEach((symbolId, row) => {
            const sprite = sprites[row];
            if (!sprite) return;
            sprite.texture = this.#textureForSymbol(symbolId);
            sprite.alpha = 1;
          });
        });
        this.#clearValues();
        for (const cell of event.locked) {
          const [col, row] = cell.position;
          const sprite = this.#cells[col]?.[row];
          if (sprite) sprite.alpha = 1;
          const value = this.#values[col]?.[row];
          if (value) {
            const rect = this.#cellRect(col, row);
            // Cash, not the multiplier. `multiplierX` is a tuned float — the
            // solver scales the whole value ladder to hit the target — so
            // printing it put "0.1630267139030398x" across the reels. Rounded
            // the same way the engine rounds each cell, so the amounts on the
            // board add up to the amount paid.
            value.text = formatMoney(Math.round(cell.multiplierX * this.#totalBet), this.#spec);
            const plateW = Math.min(rect.w - 8, value.width + 18);
            const plateH = value.height + 8;
            const plateX = rect.x + (rect.w - plateW) / 2;
            const plateY = rect.y + rect.h - plateH - 6;
            this.#valuePlates
              .roundRect(plateX, plateY, plateW, plateH, 6)
              .fill({ color: this.#spec.art.palette.background, alpha: 0.92 })
              .stroke({ width: 2, color: this.#spec.art.palette.text, alpha: 0.8 });
            value.position.set(plateX + plateW / 2, plateY + plateH / 2);
          }
        }
        break;
      }

      case 'win:presented': {
        this.#drawHighlight(event.lineId, scenario, event.stepIndex);
        this.#winLabel.text = `${event.tier.toUpperCase()} WIN`;
        this.#winText.text = formatMoney(event.amount, this.#spec);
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
        this.#winLabel.text = event.win > 0 ? 'WIN' : 'NO WIN';
        this.#winText.text = event.win > 0 ? formatMoney(event.win, this.#spec) : '—';
        break;
    }
  }

  /**
   * Where cell `(col, row)` sits, given how many rows that reel is showing.
   *
   * The stack is centred in the window, so a short reel sits in the middle of
   * the frame rather than hanging from its top edge.
   */
  #cellRect(col: number, row: number): { x: number; y: number; w: number; h: number } {
    const height = this.#heights[col] ?? this.#rows;
    const size = Math.floor(
      Math.min(this.#cell, (this.#windowH - (height - 1) * CELL_GAP) / height),
    );
    const stack = height * size + (height - 1) * CELL_GAP;
    return {
      x: col * (this.#cell + CELL_GAP),
      y: Math.round((this.#windowH - stack) / 2) + row * (size + CELL_GAP),
      w: this.#cell,
      h: size,
    };
  }

  #clearValues(): void {
    this.#valuePlates.clear();
    for (const column of this.#values) for (const value of column) value.text = '';
  }

  #layout(col: number): void {
    const column = this.#cells[col];
    if (!column) return;
    column.forEach((sprite, row) => {
      const { x, y, w, h } = this.#cellRect(col, row);
      sprite.position.set(x, y);
      sprite.width = w;
      sprite.height = h;
    });
  }

  /** Records the rows each reel is showing and re-lays the ones that moved. */
  #setHeights(heights: readonly number[]): void {
    heights.forEach((height, col) => {
      if (this.#heights[col] === height) return;
      this.#heights[col] = height;
      this.#layout(col);
    });
  }

  #drawHighlight(winId: string, scenario: RoundScenario, stepIndex: number): void {
    this.#highlight.clear();
    const step = scenario.steps[stepIndex];
    // Needs both a grid *and* win records. `'grid' in step` alone was enough
    // until `hold-respin` arrived — it carries a board but pays nothing, and
    // the ways branch below reads `step.wins`.
    if (!step || !('grid' in step) || !('wins' in step)) return;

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
    } else if (winId.startsWith('WAYS:')) {
      // A ways win has no payline to trace, so the run is read back off the
      // step: the record says which symbol paid and over how many reels, and
      // every matching cell in those reels contributed to the ways count.
      // Without this branch a ways game highlighted nothing at all — no brief
      // used the mode, so the gap sat unnoticed until one did.
      const win = step.wins.find((w) => w.id === winId);
      if (win) {
        for (let col = 0; col < win.count; col++) {
          step.grid[col]?.forEach((id, row) => {
            if (id === win.symbolId || this.#wilds.has(id)) cells.push([col, row]);
          });
        }
      }
    }

    for (const [col, row] of cells) {
      // Through `#cellRect`, not the uniform pitch: on a ragged board the box
      // would otherwise be drawn where the cell would have been if every reel
      // were the same height, and ring an empty patch beside the symbol it
      // claims paid.
      const { x, y, w, h } = this.#cellRect(col, row);
      this.#highlight.rect(x, y, w, h).stroke({ width: 5, color: this.#spec.art.palette.accent });
    }
  }
}

function formatMoney(minor: number, spec: ReelSlotSpec): string {
  const digits = spec.bet.currencyMinorDigits;
  if (digits === 0) return String(minor);
  const divisor = 10 ** digits;
  return (minor / divisor).toFixed(digits);
}
