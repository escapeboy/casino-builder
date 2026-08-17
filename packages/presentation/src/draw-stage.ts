import { Container, Graphics, Sprite, Text, type Application, type Texture } from 'pixi.js';
import type { Draw, DrawGameSpec } from '@slotforge/spec';
import type { DrawRevealStep } from '@slotforge/engine-core';
import type { AssetPack } from './assets';
import type { PresentationBus } from './events';

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 720;
const BANNER_BAND = 64;
const BAR_HEIGHT = 132;
const BAR_TOP = STAGE_HEIGHT - BAR_HEIGHT;
const BOARD_TOP = BANNER_BAND;
const BOARD_BOTTOM = BAR_TOP - 10;
const SIDE_MARGIN = 40;
const TILE_GAP = 6;
const POINTER_HEIGHT = 26;
const CALL_CELL = 36;
const CALLS_PER_ROW = 15;

export interface DrawStageOptions {
  readonly app: Application;
  readonly spec: DrawGameSpec;
  readonly pack: AssetPack;
  readonly onPlay?: () => void;
}

export interface DrawMeters {
  readonly balanceMinor: number;
  readonly betMinor: number;
}

/**
 * The draw-game view.
 *
 * One class covering both draw kinds, which is the presentation-side mirror of
 * ADR-0013: keno and a wheel produce the same `draw-reveal` step, so they get
 * the same subscriber, the same bar and the same win banner. What differs is a
 * *board* — a numbered grid or a ring of segments — and that is one branch at
 * construction rather than a `kind` check in every method.
 *
 * Like every other stage here it is a subscriber to a decision. It paints the
 * step the engine produced and never intersects the drawn numbers with the held
 * ones to work out for itself what won: a board that agreed with its own
 * arithmetic instead of with the round would hide exactly the bug this layer
 * exists to expose.
 */
export class DrawStage {
  readonly #spec: DrawGameSpec;
  readonly #pack: AssetPack;
  readonly #root: Container;
  readonly #board: Board;
  readonly #balanceText: Text;
  readonly #betText: Text;
  readonly #winLabel: Text;
  readonly #winText: Text;
  readonly #bannerText: Text;
  #unsubscribe: (() => void) | null = null;

  constructor(options: DrawStageOptions) {
    this.#spec = options.spec;
    this.#pack = options.pack;

    this.#root = new Container();
    options.app.stage.addChild(this.#root);

    const background = new Sprite(this.#texture('background'));
    background.width = STAGE_WIDTH;
    background.height = STAGE_HEIGHT;
    this.#root.addChild(background);

    const board = new Container();
    this.#root.addChild(board);
    this.#board = makeBoard(board, options);

    const { palette } = options.spec.art;
    this.#bannerText = new Text({
      text: '',
      style: {
        fill: palette.primary,
        fontFamily: 'Georgia, serif',
        fontSize: 40,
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
    label('STAKE', 660);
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

  attach(bus: PresentationBus): () => void {
    this.#unsubscribe?.();
    this.#unsubscribe = bus.on((event) => {
      if (event.type === 'draw:revealed') {
        this.showDraw({
          kind: 'draw-reveal',
          index: event.stepIndex,
          drawn: event.drawn,
          picked: event.picked,
          matched: event.matched,
          outcomeId: event.outcomeId,
          win: event.win,
          ...(event.hands ? { hands: event.hands } : {}),
        });
      }
    });
    return this.#unsubscribe;
  }

  setMeters(meters: DrawMeters): void {
    this.#balanceText.text = formatMoney(meters.balanceMinor, this.#spec);
    this.#betText.text = formatMoney(meters.betMinor, this.#spec);
  }

  showDraw(step: DrawRevealStep): void {
    this.#board.paint(step);

    if (step.win > 0) {
      this.#winLabel.text = 'WIN';
      this.#winText.text = formatMoney(step.win, this.#spec);
      this.#bannerText.text = `${this.#board.headline(step)} — ${formatMoney(step.win, this.#spec)}`;
    } else {
      this.#winLabel.text = 'NO WIN';
      this.#winText.text = '—';
      this.#bannerText.text = this.#board.headline(step);
    }
  }
}

/* --------------------------------------------------------------- boards */

interface Board {
  paint(step: DrawRevealStep): void;
  headline(step: DrawRevealStep): string;
}

/**
 * Picks the board for a draw kind.
 *
 * Keno and roulette share one: both lay out a fixed set of numbered positions,
 * mark the ones the round was placed on, and light the ones that came up. Only
 * the labels differ — keno counts from one, a wheel's pockets from zero — and
 * making that a parameter is cheaper and more honest than two near-identical
 * classes that would drift.
 */
function makeBoard(root: Container, options: DrawStageOptions): Board {
  const { spec, pack } = options;
  switch (spec.draw.kind) {
    case 'keno':
      return new NumberBoard(
        root,
        spec,
        Array.from({ length: spec.draw.population }, (_, i) => String(i + 1)),
        (step) => `${String(step.matched.length)} OF ${String(step.picked.length)}`,
      );
    case 'roulette':
      return new RouletteTable(root, spec, spec.draw);
    case 'bingo':
      // NOT the keno board, which is what this used to be. Keno has no card:
      // its population *is* the board, and marking the drawn numbers on it says
      // everything. A bingo payout is made of the card's geometry — a row, a
      // column, four corners — so a board of 75 loose numbers shows the one
      // thing that cannot be checked and hides the only thing that pays.
      return new BingoCard(root, spec, spec.draw);
    case 'baccarat':
      // Two hands, not one row of digits. Deal order is player, banker, player,
      // banker, and a row of six bare values says nothing about whose they are
      // or what they add to — which is the whole game.
      return new BaccaratBoard(root, spec);
    case 'dice':
      return new DiceBoard(root, spec);
    case 'wheel':
      return new WheelBoard(root, spec, pack, spec.draw.segments);
  }
}

/**
 * A board of numbered positions, all of them laid out at once.
 *
 * Three states per tile — placed on, come up, both — because that is what a
 * player checks. `both` is read straight off `step.matched` rather than
 * computed from the other two lists, so the board can never show a hit the
 * round did not pay for even if the engine's own intersection were wrong.
 */
class NumberBoard implements Board {
  readonly #tiles: { back: Graphics; label: Text }[] = [];
  readonly #labels: readonly string[];
  readonly #headline: (step: DrawRevealStep) => string;
  readonly #palette: DrawGameSpec['art']['palette'];

  constructor(
    root: Container,
    spec: DrawGameSpec,
    labels: readonly string[],
    headline: (step: DrawRevealStep) => string,
  ) {
    this.#palette = spec.art.palette;
    this.#labels = labels;
    this.#headline = headline;

    const population = labels.length;
    const cols = Math.ceil(Math.sqrt(population * 1.8));
    const rows = Math.ceil(population / cols);
    const availableWidth = STAGE_WIDTH - SIDE_MARGIN * 2;
    const availableHeight = BOARD_BOTTOM - BOARD_TOP - 16;
    const tile = Math.floor(
      Math.min(
        (availableWidth - (cols - 1) * TILE_GAP) / cols,
        (availableHeight - (rows - 1) * TILE_GAP) / rows,
      ),
    );

    const boardWidth = cols * tile + (cols - 1) * TILE_GAP;
    const boardHeight = rows * tile + (rows - 1) * TILE_GAP;
    root.position.set(
      Math.round((STAGE_WIDTH - boardWidth) / 2),
      Math.round(BOARD_TOP + (BOARD_BOTTOM - BOARD_TOP - boardHeight) / 2),
    );

    for (let i = 0; i < population; i++) {
      const x = (i % cols) * (tile + TILE_GAP);
      const y = Math.floor(i / cols) * (tile + TILE_GAP);

      const back = new Graphics();
      back.position.set(x, y);
      root.addChild(back);

      const label = new Text({
        text: labels[i] ?? '',
        style: {
          fill: spec.art.palette.text,
          fontFamily: 'Georgia, serif',
          fontSize: Math.max(11, Math.floor(tile * 0.42)),
          fontWeight: '700',
        },
      });
      label.anchor.set(0.5, 0.5);
      label.position.set(x + tile / 2, y + tile / 2);
      root.addChild(label);

      this.#tiles.push({ back, label });
      back.rect(0, 0, tile, tile).fill({ color: spec.art.palette.secondary, alpha: 0.5 });
      this.#size = tile;
    }
  }

  #size = 0;

  paint(step: DrawRevealStep): void {
    const held = new Set(step.picked);
    const drawn = new Set(step.drawn);
    const hit = new Set(step.matched);

    this.#tiles.forEach(({ back, label }, index) => {
      const n = this.#labels[index] ?? '';
      back.clear();

      if (hit.has(n)) {
        back.rect(0, 0, this.#size, this.#size).fill({ color: this.#palette.accent });
        label.alpha = 1;
      } else if (drawn.has(n)) {
        back.rect(0, 0, this.#size, this.#size).fill({ color: this.#palette.primary, alpha: 0.75 });
        label.alpha = 1;
      } else if (held.has(n)) {
        back
          .rect(0, 0, this.#size, this.#size)
          .fill({ color: this.#palette.secondary, alpha: 0.9 })
          .stroke({ width: 3, color: this.#palette.primary });
        label.alpha = 1;
      } else {
        back
          .rect(0, 0, this.#size, this.#size)
          .fill({ color: this.#palette.secondary, alpha: 0.35 });
        label.alpha = 0.4;
      }
    });
  }

  headline(step: DrawRevealStep): string {
    return this.#headline(step);
  }
}

/**
 * The felt: zero down the left, then thirty-six in three rows of twelve.
 *
 * Not the shared number grid this replaced. A roulette layout is not an
 * arbitrary rectangle — the numbers run *up* each column of three, which is why
 * a column bet is a horizontal line on the cloth and a dozen is a block of
 * four columns. Laid out nine-wide, a bet labelled Column covered twelve cells
 * scattered across the board and read as nonsense to anyone who knows the game.
 *
 * Red and black are drawn as red and black rather than in theme colours. A
 * player reads the colour off the cloth to know what an even-money bet means,
 * and a green "red" would make the one bet whose name states its coverage
 * uncheckable. The theme keeps the type, the borders and everything around it.
 */
const ROULETTE_RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const FELT_RED = 0x9c1f2a;
const FELT_BLACK = 0x17171b;
const FELT_GREEN = 0x136b3c;

class RouletteTable implements Board {
  readonly #tiles = new Map<string, { back: Graphics; label: Text; w: number; h: number }>();
  readonly #palette: DrawGameSpec['art']['palette'];
  readonly #bets: readonly { id: string; label: string }[];

  constructor(root: Container, spec: DrawGameSpec, draw: Extract<Draw, { kind: 'roulette' }>) {
    this.#palette = spec.art.palette;
    this.#bets = draw.bets;

    // Thirty-six numbers make three rows of twelve; anything else on the wheel
    // (a second zero) joins the zero column rather than inventing a geometry.
    const numbered = Math.min(36, Math.max(0, draw.pockets - 1));
    const cols = Math.ceil(numbered / 3);
    const zeros = draw.pockets - numbered;

    const availableW = STAGE_WIDTH - SIDE_MARGIN * 2;
    const availableH = BOARD_BOTTOM - BOARD_TOP - 24;
    const cell = Math.floor(
      Math.min(
        (availableW - (cols + zeros) * TILE_GAP) / (cols + zeros),
        (availableH - 2 * TILE_GAP) / 3,
        96,
      ),
    );
    const boardW = (cols + zeros) * cell + (cols + zeros - 1) * TILE_GAP;
    const boardH = 3 * cell + 2 * TILE_GAP;
    const originX = Math.round((STAGE_WIDTH - boardW) / 2);
    const originY = Math.round(BOARD_TOP + (BOARD_BOTTOM - BOARD_TOP - boardH) / 2);

    for (let z = 0; z < zeros; z++) {
      this.#add(root, String(z), originX + z * (cell + TILE_GAP), originY, cell, boardH);
    }
    for (let n = 1; n <= numbered; n++) {
      const col = Math.floor((n - 1) / 3);
      const row = 2 - ((n - 1) % 3); // 1 sits at the bottom, 3 at the top
      this.#add(
        root,
        String(n),
        originX + (zeros + col) * (cell + TILE_GAP),
        originY + row * (cell + TILE_GAP),
        cell,
        cell,
      );
    }
  }

  #add(root: Container, id: string, x: number, y: number, w: number, h: number): void {
    const back = new Graphics();
    back.position.set(x, y);
    root.addChild(back);

    const label = new Text({
      text: id,
      style: {
        fill: this.#palette.text,
        fontFamily: 'Georgia, serif',
        fontSize: Math.max(13, Math.floor(w * 0.42)),
        fontWeight: '700',
      },
    });
    label.anchor.set(0.5, 0.5);
    label.position.set(x + w / 2, y + h / 2);
    root.addChild(label);

    this.#tiles.set(id, { back, label, w, h });
  }

  paint(step: DrawRevealStep): void {
    const covered = new Set(step.picked);
    const landed = step.drawn[0];

    for (const [id, { back, label, w, h }] of this.#tiles) {
      const n = Number(id);
      const base = n === 0 ? FELT_GREEN : ROULETTE_RED.has(n) ? FELT_RED : FELT_BLACK;
      back.clear().roundRect(0, 0, w, h, 6).fill({ color: base });

      if (id === landed) {
        // The marble. Drawn over the pocket's own colour rather than replacing
        // it, so the player can still read what it landed on.
        back
          .roundRect(0, 0, w, h, 6)
          .stroke({ width: 5, color: this.#palette.text })
          .circle(w / 2, h / 2, Math.min(w, h) * 0.36)
          .fill({ color: this.#palette.text, alpha: 0.22 });
        label.alpha = 1;
      } else if (covered.has(id)) {
        back.roundRect(0, 0, w, h, 6).stroke({ width: 3, color: this.#palette.accent });
        label.alpha = 1;
      } else {
        label.alpha = 0.5;
      }
    }
  }

  headline(step: DrawRevealStep): string {
    const betId = step.outcomeId.slice(0, step.outcomeId.lastIndexOf('-'));
    const bet = this.#bets.find((b) => b.id === betId);
    const verdict = step.outcomeId.endsWith('-win') ? 'WINS' : 'LOSES';
    return `${step.drawn[0] ?? '—'} — ${(bet?.label ?? betId).toUpperCase()} ${verdict}`;
  }
}

/**
 * A bingo card, with the calls beneath it.
 *
 * The card is the game. A row, a column, four corners — every pattern that pays
 * is a *shape*, and the board this replaced showed seventy-five loose numbers in
 * which no shape could exist. A player could not check the one claim the round
 * makes.
 *
 * The card's own geometry comes from the spec (`cardCols`) rather than from
 * `sqrt(cardSize)`, because a guess would serve a square card and quietly
 * mis-draw a 3×8 — putting the "corners" four cells from where they are.
 */
class BingoCard implements Board {
  readonly #cells: { back: Graphics; label: Text }[] = [];
  readonly #calls: { back: Graphics; label: Text }[] = [];
  readonly #patterns: readonly { id: string; label: string; cells: readonly number[] }[];
  readonly #palette: DrawGameSpec['art']['palette'];
  readonly #cell: number;
  readonly #callCell: number;

  constructor(root: Container, spec: DrawGameSpec, draw: Extract<Draw, { kind: 'bingo' }>) {
    this.#palette = spec.art.palette;
    this.#patterns = draw.patterns;

    const cols = draw.cardCols;
    const rows = Math.ceil(draw.cardSize / cols);
    const callRows = Math.ceil(draw.calls / CALLS_PER_ROW);
    const callStrip = callRows * (CALL_CELL + TILE_GAP) + 22;

    const cardHeight = BOARD_BOTTOM - BOARD_TOP - callStrip - 12;
    const cell = Math.floor(
      Math.min((cardHeight - (rows - 1) * TILE_GAP) / rows, (STAGE_WIDTH * 0.5) / cols),
    );
    this.#cell = cell;
    this.#callCell = CALL_CELL;

    const cardW = cols * cell + (cols - 1) * TILE_GAP;
    const cardX = Math.round((STAGE_WIDTH - cardW) / 2);
    const cardY = Math.round(BOARD_TOP + 6);

    for (let i = 0; i < draw.cardSize; i++) {
      const x = cardX + (i % cols) * (cell + TILE_GAP);
      const y = cardY + Math.floor(i / cols) * (cell + TILE_GAP);
      this.#cells.push(this.#tile(root, x, y, cell, Math.max(13, Math.floor(cell * 0.4))));
    }

    const callsY = cardY + rows * (cell + TILE_GAP) + 20;
    for (let i = 0; i < draw.calls; i++) {
      const perRow = Math.min(draw.calls, CALLS_PER_ROW);
      const stripW = perRow * (CALL_CELL + TILE_GAP) - TILE_GAP;
      const x = Math.round((STAGE_WIDTH - stripW) / 2) + (i % perRow) * (CALL_CELL + TILE_GAP);
      const y = callsY + Math.floor(i / perRow) * (CALL_CELL + TILE_GAP);
      this.#calls.push(this.#tile(root, x, y, CALL_CELL, 15));
    }
  }

  #tile(
    root: Container,
    x: number,
    y: number,
    size: number,
    fontSize: number,
  ): { back: Graphics; label: Text } {
    const back = new Graphics();
    back.position.set(x, y);
    root.addChild(back);

    const label = new Text({
      text: '',
      style: {
        fill: this.#palette.text,
        fontFamily: 'Georgia, serif',
        fontSize,
        fontWeight: '700',
      },
    });
    label.anchor.set(0.5, 0.5);
    label.position.set(x + size / 2, y + size / 2);
    root.addChild(label);
    return { back, label };
  }

  paint(step: DrawRevealStep): void {
    const daubed = new Set(step.matched);
    const winning = new Set(this.#patterns.find((p) => p.id === step.outcomeId)?.cells ?? []);
    const onCard = new Set(step.picked);

    this.#cells.forEach(({ back, label }, index) => {
      const number = step.picked[index] ?? '';
      label.text = number;
      back.clear();

      const marked = daubed.has(number);
      if (winning.has(index)) {
        back
          .roundRect(0, 0, this.#cell, this.#cell, 8)
          .fill({ color: this.#palette.accent })
          .stroke({ width: 4, color: this.#palette.text });
        label.alpha = 1;
      } else if (marked) {
        back
          .roundRect(0, 0, this.#cell, this.#cell, 8)
          .fill({ color: this.#palette.primary, alpha: 0.85 });
        label.alpha = 1;
      } else {
        back
          .roundRect(0, 0, this.#cell, this.#cell, 8)
          .fill({ color: this.#palette.secondary, alpha: 0.4 })
          .stroke({ width: 2, color: this.#palette.primary, alpha: 0.5 });
        label.alpha = 0.55;
      }
    });

    this.#calls.forEach(({ back, label }, index) => {
      const number = step.drawn[index] ?? '';
      label.text = number;
      back.clear();
      const hit = onCard.has(number);
      back.roundRect(0, 0, this.#callCell, this.#callCell, 6).fill({
        color: hit ? this.#palette.primary : this.#palette.secondary,
        alpha: hit ? 0.9 : 0.5,
      });
      label.alpha = hit ? 1 : 0.6;
    });
  }

  headline(step: DrawRevealStep): string {
    const pattern = this.#patterns.find((p) => p.id === step.outcomeId);
    return pattern ? pattern.label.toUpperCase() : 'NO PATTERN';
  }
}

/**
 * Two baccarat hands, dealt and totalled.
 *
 * The split comes from `step.hands` — the engine's own record of which card it
 * gave to whom. Deriving it here would mean re-running the third-card rule in
 * the view, and a view that recomputes the round can disagree with it.
 */
class BaccaratBoard implements Board {
  readonly #rows: { title: Text; total: Text; cards: { back: Graphics; label: Text }[] }[] = [];
  readonly #palette: DrawGameSpec['art']['palette'];
  readonly #card = 96;

  constructor(root: Container, spec: DrawGameSpec) {
    this.#palette = spec.art.palette;
    const centreY = BOARD_TOP + (BOARD_BOTTOM - BOARD_TOP) / 2;

    // Two rows, player above banker, three card slots each — the most punto
    // banco ever deals to one side.
    for (let hand = 0; hand < 2; hand++) {
      const y = Math.round(centreY + (hand === 0 ? -1 : 1) * 78) - this.#card / 2;
      const title = new Text({
        text: '',
        style: {
          fill: spec.art.palette.text,
          fontFamily: 'Georgia, serif',
          fontSize: 20,
          fontWeight: '700',
        },
      });
      title.anchor.set(0, 0.5);
      title.position.set(360, y + this.#card / 2);
      root.addChild(title);

      const cards: { back: Graphics; label: Text }[] = [];
      for (let i = 0; i < 3; i++) {
        const x = 560 + i * (this.#card + 14);
        const back = new Graphics();
        back.position.set(x, y);
        root.addChild(back);

        const label = new Text({
          text: '',
          style: {
            fill: spec.art.palette.text,
            fontFamily: 'Georgia, serif',
            fontSize: 46,
            fontWeight: '700',
          },
        });
        label.anchor.set(0.5, 0.5);
        label.position.set(x + this.#card / 2, y + this.#card / 2);
        root.addChild(label);
        cards.push({ back, label });
      }

      const total = new Text({
        text: '',
        style: {
          fill: spec.art.palette.text,
          fontFamily: 'Georgia, serif',
          fontSize: 40,
          fontWeight: '700',
        },
      });
      total.anchor.set(0.5, 0.5);
      total.position.set(900, y + this.#card / 2);
      root.addChild(total);

      this.#rows.push({ title, total, cards });
    }
  }

  paint(step: DrawRevealStep): void {
    // This board only exists for a draw that deals, and the engine always sets
    // `hands` for one. It went missing once anyway — the stage rebuilt the step
    // from the bus event and dropped the field — and the failure was a blank
    // table with a correct headline above it, which is exactly the kind of
    // silence that ships.
    if (!step.hands) throw new Error('a baccarat round reached the board without its hands');
    const hands = step.hands;
    const winner = step.matched[0];

    this.#rows.forEach((row, index) => {
      const hand = hands[index];
      const won = hand !== undefined && hand.label.toLowerCase() === winner;
      row.title.text = hand?.label.toUpperCase() ?? '';
      row.title.alpha = won ? 1 : 0.55;
      row.total.text = hand ? String(hand.total) : '';
      row.total.alpha = won ? 1 : 0.55;

      row.cards.forEach(({ back, label }, slot) => {
        const value = hand?.cards[slot];
        label.text = value ?? '';
        back.clear();
        if (value === undefined) return;
        back
          .roundRect(0, 0, this.#card, this.#card, 12)
          .fill({ color: this.#palette.secondary, alpha: won ? 1 : 0.7 })
          .stroke({ width: 3, color: won ? this.#palette.accent : this.#palette.primary });
        label.alpha = won ? 1 : 0.7;
      });
    });
  }

  headline(step: DrawRevealStep): string {
    const bet = step.picked[0]?.toUpperCase() ?? '';
    const result = step.matched[0]?.toUpperCase() ?? '';
    // A tie pushes a side bet, so "TIE" against a banker stake is a *return*,
    // not a loss, and saying only who won would misreport it.
    const verdict = step.outcomeId.endsWith('-push')
      ? 'PUSH'
      : step.outcomeId.endsWith('-win')
        ? 'WIN'
        : 'LOSE';
    return `${result} — ${bet} ${verdict}`;
  }
}

/** A row of dice faces, showing exactly what the round rolled. */
class DiceBoard implements Board {
  readonly #faces: Text[] = [];
  readonly #headline: (step: DrawRevealStep) => string;

  constructor(
    root: Container,
    spec: DrawGameSpec,
    slots?: number,
    headline?: (step: DrawRevealStep) => string,
  ) {
    this.#headline = headline ?? ((step) => step.outcomeId.replace('sum-', 'TOTAL '));
    const count = slots ?? (spec.draw.kind === 'dice' ? spec.draw.count : 0);
    const size = 140;
    const gap = 24;
    const width = count * size + (count - 1) * gap;
    const originX = Math.round((STAGE_WIDTH - width) / 2);
    const centreY = BOARD_TOP + (BOARD_BOTTOM - BOARD_TOP) / 2;

    for (let i = 0; i < count; i++) {
      const back = new Graphics();
      back
        .roundRect(originX + i * (size + gap), centreY - size / 2, size, size, 18)
        .fill({ color: spec.art.palette.secondary })
        .stroke({ width: 4, color: spec.art.palette.primary });
      root.addChild(back);

      const face = new Text({
        text: '—',
        style: {
          fill: spec.art.palette.text,
          fontFamily: 'Georgia, serif',
          fontSize: 64,
          fontWeight: '700',
        },
      });
      face.anchor.set(0.5, 0.5);
      face.position.set(originX + i * (size + gap) + size / 2, centreY);
      root.addChild(face);
      this.#faces.push(face);
    }
  }

  paint(step: DrawRevealStep): void {
    this.#faces.forEach((face, i) => {
      face.text = step.drawn[i] ?? '—';
    });
  }

  headline(step: DrawRevealStep): string {
    return this.#headline(step);
  }
}

/**
 * A wheel: wedges inside a rim, a hub, and a pointer fixed at the top.
 *
 * The disc **turns** so the landed wedge comes to rest under the pointer. That
 * is not decoration. A pointer drawn over a wheel that never moves points at
 * whichever wedge happens to be first in the spec while a different one lights
 * up, so the picture says one thing and the round says another — the failure
 * this whole layer exists to make visible. Either the wheel turns or it has no
 * pointer; it cannot have a pointer that lies.
 *
 * The wedges are equal, not weighted. Drawn to scale, Verdigris at 4/10000
 * would be a sliver two pixels wide, and the geometry is not claiming to
 * communicate the odds — the paytable is.
 */
class WheelBoard implements Board {
  readonly #segments: { id: string; sprite: Sprite; label: Text; x: number; y: number }[] = [];
  readonly #wedges: Graphics;
  readonly #disc: Container;
  readonly #palette: DrawGameSpec['art']['palette'];
  readonly #radius: number;
  readonly #count: number;
  readonly #labelDrop: number;

  constructor(
    root: Container,
    spec: DrawGameSpec,
    pack: AssetPack,
    segments: readonly { id: string; label: string; symbolId: string }[],
  ) {
    const slotBySymbol = new Map(spec.symbols.map((s) => [s.id, s.assetSlot]));
    const palette = spec.art.palette;
    const centreX = STAGE_WIDTH / 2;
    const centreY = BOARD_TOP + (BOARD_BOTTOM - BOARD_TOP) / 2;

    // The rim has to clear the pointer above it and the meter bar below. The
    // previous radius was sized as if a segment were a point, so the bottom of
    // the ring sat 30px inside the bar and the last two segments were sliced.
    const radius = Math.min((BOARD_BOTTOM - BOARD_TOP) / 2 - POINTER_HEIGHT - 4, 232);
    this.#palette = palette;
    this.#radius = radius;
    this.#count = segments.length;

    this.#disc = new Container();
    this.#disc.position.set(centreX, centreY);
    root.addChild(this.#disc);

    this.#wedges = new Graphics();
    this.#disc.addChild(this.#wedges);

    const spriteRadius = radius * 0.6;
    // Whichever binds first: the arc between two spokes at that radius, or the
    // radial room left over once the rim and the hub have taken theirs.
    const tile = Math.min(
      2 * spriteRadius * Math.sin(Math.PI / segments.length) * 0.82,
      radius * 0.34,
    );
    this.#labelDrop = tile / 2 + 13;

    segments.forEach((segment, index) => {
      const bisector = this.#bisector(index);
      const x = Math.cos(bisector) * spriteRadius;
      const y = Math.sin(bisector) * spriteRadius;

      const slot = slotBySymbol.get(segment.symbolId);
      // `DRAW_WHEEL_SEGMENT_ART_MISSING` rejects a spec whose segment has no
      // symbol, so reaching here without a slot is impossible; reaching here
      // without a *texture* would be a packing fault and is worth saying so.
      if (!slot) throw new Error(`wheel segment "${segment.id}" has no asset slot`);
      const texture = pack.textures.get(slot);
      if (!texture) throw new Error(`asset pack has no texture for slot "${slot}"`);

      const sprite = new Sprite(texture);
      sprite.width = tile;
      sprite.height = tile;
      sprite.anchor.set(0.5, 0.5);
      sprite.position.set(x, y);
      this.#disc.addChild(sprite);

      const label = new Text({
        text: segment.label,
        style: {
          fill: palette.text,
          fontFamily: 'Georgia, serif',
          fontSize: 15,
          fontWeight: '700',
        },
      });
      label.anchor.set(0.5, 0.5);
      label.position.set(x, y + tile / 2 + 13);
      this.#disc.addChild(label);

      this.#segments.push({ id: segment.id, sprite, label, x, y });
    });

    const hub = new Graphics();
    hub
      .circle(0, 0, radius * 0.15)
      .fill({ color: palette.background })
      .stroke({ width: 5, color: palette.primary });
    this.#disc.addChild(hub);

    // Outside the disc, so it stays put while the wheel turns.
    const pointer = new Graphics();
    pointer
      .poly([
        centreX,
        centreY - radius + 10,
        centreX - 17,
        centreY - radius - POINTER_HEIGHT,
        centreX + 17,
        centreY - radius - POINTER_HEIGHT,
      ])
      .fill({ color: palette.accent })
      .stroke({ width: 3, color: palette.text });
    root.addChild(pointer);

    this.#drawWedges(null);
  }

  /** Wedge `index` bisected; index 0 points straight up at rotation zero. */
  #bisector(index: number): number {
    return (index / this.#count) * Math.PI * 2 - Math.PI / 2;
  }

  #drawWedges(landedIndex: number | null): void {
    const step = (Math.PI * 2) / this.#count;
    this.#wedges.clear();

    for (let i = 0; i < this.#count; i++) {
      const from = this.#bisector(i) - step / 2;
      const landed = i === landedIndex;
      this.#wedges
        .moveTo(0, 0)
        .arc(0, 0, this.#radius, from, from + step)
        .lineTo(0, 0)
        .fill({
          color: landed ? this.#palette.accent : this.#palette.secondary,
          alpha: landed ? 1 : i % 2 === 0 ? 0.85 : 0.55,
        })
        .stroke({ width: 2, color: this.#palette.primary, alpha: 0.7 });
    }

    this.#wedges.circle(0, 0, this.#radius).stroke({ width: 7, color: this.#palette.primary });
  }

  paint(step: DrawRevealStep): void {
    const landedIndex = this.#segments.findIndex((s) => s.id === step.outcomeId);
    this.#drawWedges(landedIndex < 0 ? null : landedIndex);

    // Bring the landed wedge to the pointer. `bisector(i) + rotation === -PI/2`.
    const rotation = landedIndex < 0 ? 0 : -(landedIndex / this.#count) * Math.PI * 2;
    this.#disc.rotation = rotation;

    this.#segments.forEach(({ sprite, label, x, y }, index) => {
      // The disc turns; what is written on it stays upright and, more easily
      // missed, stays *under its own tile on screen*. A label offset fixed in
      // disc space swings out to the side as the wheel comes to rest, which
      // reads as though the name belongs to the neighbouring wedge.
      sprite.rotation = -rotation;
      label.rotation = -rotation;
      label.position.set(
        x + Math.sin(rotation) * this.#labelDrop,
        y + Math.cos(rotation) * this.#labelDrop,
      );
      const landed = index === landedIndex;
      sprite.alpha = landed ? 1 : 0.6;
      label.alpha = landed ? 1 : 0.65;
    });
  }

  headline(step: DrawRevealStep): string {
    return step.outcomeId.toUpperCase().replace(/-/g, ' ');
  }
}

function formatMoney(minor: number, spec: DrawGameSpec): string {
  const digits = spec.bet.currencyMinorDigits;
  if (digits === 0) return String(minor);
  return (minor / 10 ** digits).toFixed(digits);
}
