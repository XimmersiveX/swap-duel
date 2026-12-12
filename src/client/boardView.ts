import { Assets, Container, FillGradient, Graphics, MeshRope, Point, Rectangle, Sprite, Text, Texture, type Application, type FederatedPointerEvent } from 'pixi.js';
import { adjacent, isPowerKind, key, samePos, type Board } from '../logic/board';
import type { GoalKind } from '../logic/game';
import { CLOCK } from '../logic/clock';
import { COLOR_NAMES } from '../logic/levels';
import { touches, type GameEvent, type Phase, type Piece, type Pos } from '../logic/types';
import { buzz, Sfx } from './audio';
import { Particles } from './fx';
import { Tweens, ease, type Ease } from './tween';

/** Milliseconds per unit of an event's delay (one cell of a rocket's flight). */
const UNIT = 42;
/** How many spent effect sprites are kept for reuse. */
const PUFF_POOL = 128;
/** Spare goal-piece images kept for the next flights (see collect). */
const FLY_POOL = 48;
/**
 * A propeller's flight, after the reference game's (about 1.2 s from going off to the hit, the speed
 * climbing from about 3 to 14 cells a second): it lifts `rise` cells in `lift` ms, then flies for
 * `fly` ms on a curve that first bows `swing` cells out. `drift` is the share of its speed it starts
 * with (1 would be steady; the rest builds up as it goes). A propeller whose target was cleared under
 * it hops on to the new one: `hop` ms, a little longer the further it is, up to `hopMax`.
 */
/** A propeller's last dive onto its target (launchPropeller's land): on the clock it starts this long before the hit. */
const LAND_DIVE = 110;
/** (`fly`: what is left of the rules' flight, CLOCK.flight, after the lift and the dive.) */
const PROPELLER = { lift: 280, rise: 0.75, fly: CLOCK.flight - 280 - LAND_DIVE, swing: 0.45, drift: 0.3, hop: 180, hopMax: 450 };
/** How quickly an eased change of pace gets there (ms for about two thirds of the way; see pace). */
const PACE_EASE = 70;
/** Falling acceleration in cells per second squared: one cell takes about 110 ms from rest. */
const GRAVITY = 165;
/** Delay between pieces starting to fall, from the bottom of a column up. */
const FALL_STAGGER = 30;
/**
 * The beats of the no-moves shuffle, in ms from its start. The sign has the board to itself until
 * `gather`, when the gems lift onto the wheel (each takes `lift`, the last starting `sweep` later).
 * The wheel tightens from `tighten` and lets go at `burst`; a gem then waits `stagger` per cell
 * between the middle and its new place, flies for `fly` and bounces for `settle`.
 * `turns` is how far the wheel gets round by the burst, `size` a gem's scale on it, and `fling`
 * how far (in cells) a flight bends along the wheel's turn.
 */
const SHUFFLE = { gather: 380, sweep: 140, lift: 420, tighten: 1150, burst: 1270, stagger: 20, fly: 290, settle: 170, turns: 0.8, size: 0.58, fling: 1.2 };
/**
 * The beats of the end-of-level bonus, in ms. Each leftover move leaves the moves counter as a shooting
 * star: the first `gap` after the one before, each later gap `quicken` times the last, down to `floor`
 * (so a few can each be followed, and twenty still pour out in two seconds). A star flies for `fly`,
 * trailing `tail` ms of its path behind it, and its gem pops into a power-up over `pop`. When the last
 * has landed, and `hold` into its pop, every power-up swells by `grow` and shivers for `swell`, and
 * they go off one after another down the board, `chain` apart, or less so that all of them have
 * started within `chainSpan`. From `linger` after the last has gone off, the rest (the blasts still
 * playing, then the refill and its matches) plays at `settle` times a move's pace, a touch slower,
 * so it can be watched, without cheers. Power-ups the refill's matches make go off in rounds of
 * their own (see `AGAIN`), and propellers fly quicker than a move's (`SHOW_PROPELLER`). A show with
 * many rounds would run long at that pace, so the falls and matches that make no power-up (nothing
 * to see but the board settling) quicken, up to `rush` times a move's pace, to keep what follows
 * the first blast near `rest` ms; the power-ups forming and going off never do. A tap plays what
 * is left of the show `hurry` times faster (see hurry).
 */
const BONUS = { gap: 200, quicken: 0.9, floor: 90, fly: 500, tail: 150, pop: 300, hold: 120, swell: 360, grow: 0.3, chain: 150, chainSpan: 1050, chainFloor: 50, linger: 120, settle: 0.9, rush: 1.7, rest: 5500, hurry: 5 };
/**
 * A later round of the end-of-level show (power-ups its own cascades made), in ms: the settled board
 * is held for `hold`, the new power-ups light up and swell by `grow` over `swell`, and go off
 * `chain` apart, or less so that all have started within `chainSpan`.
 */
const AGAIN = { hold: 100, swell: 280, grow: 0.22, chain: 120, chainSpan: 480 };
/** A propeller's lift-off and flight in the end-of-level show (see PROPELLER for a move's): it must not hold the show up. */
const SHOW_PROPELLER = { lift: 150, fly: 420, hop: 110, hopMax: 260 };
/** How far the gems dim while the stars fly in (their tint, from white), so the gold and the new power-ups stand out. */
const BONUS_DIM = 0x7570b0;
/** The light under a meadow tile in bloom: warm, so it reads as sun on the grass and not as more green. */
const BLOOM_LIGHT = 0xffe58a;
/**
 * A power-up thrown from the tray (see animDrop), in ms: the throw to the board (a middling one), the first hop (each
 * later one takes `quicken` of the one before) and how high it goes in cells, how many hops, the pop
 * of the landing, and the buzzes of a touch-down and of the landing.
 */
const DROP = { fly: 330, hop: 150, quicken: 0.85, height: 0.5, hops: 2, pop: 300, tick: 5, buzz: 22, tint: 0xfff1a8 };
/** Gem tints for particles, by colour. */
const GEM_TINT = [0xff4d6d, 0x4da3ff, 0x3ddc84, 0xffd23f, 0xb36bff, 0xff8a3d];
const FONT = 'Lilita One, system-ui, sans-serif';

export interface Textures {
  gems: Texture[];
  rocket: Texture;
  bomb: Texture;
  propeller: Texture;
  orb: Texture;
  crate: Texture;
  crateCracked: Texture;
  ice: Texture;
  /** The frost over a frozen gem, and the shards it breaks into. */
  frost: Texture;
  frostFx: Texture;
  moon: Texture;
  spark: Texture;
  coin: Texture;
  dot: Texture;
  /** Effect textures, all white so they take a tint: a soft blob, a shockwave ring, a gem chip, a comet streak, light rays, a crisp glint. */
  glow: Texture;
  ember: Texture;
  /** The sun tile on a cell's floor: lit (also its goal icon), and dark. */
  sun: Texture;
  sunDark: Texture;
  /** The meadow tile on a cell's floor: in bloom (also its goal icon), and bare; and a petal, white so it takes a tint. */
  bloom: Texture;
  bloomBare: Texture;
  petal: Texture;
  ring: Texture;
  shard: Texture;
  streak: Texture;
  rays: Texture;
  glint: Texture;
  plank: Texture;
}

export async function loadTextures(): Promise<Textures> {
  const load = (name: string) => Assets.load<Texture>({ src: `art/${name}.svg`, data: { resolution: 2 } });
  const [gems, rest] = await Promise.all([
    Promise.all(COLOR_NAMES.map((c) => load(`tile-${c}`))),
    Promise.all(
      ['power-rocket', 'power-bomb', 'power-propeller', 'power-orb', 'crate', 'crate-cracked', 'ice', 'frost', 'fx-frost', 'moon', 'spark', 'coin', 'fx-glow', 'fx-ring', 'fx-shard', 'fx-streak', 'fx-rays', 'fx-glint', 'fx-plank', 'ember', 'sun', 'sun-dark', 'bloom', 'bloom-bare', 'fx-petal'].map(load),
    ),
  ]);
  const [rocket, bomb, propeller, orb, crate, crateCracked, ice, frost, frostFx, moon, spark, coin, glow, ring, shard, streak, rays, glint, plank, ember, sun, sunDark, bloom, bloomBare, petal] = rest;
  return { gems, rocket, bomb, propeller, orb, crate, crateCracked, ice, frost, frostFx, moon, spark, coin, dot: Texture.WHITE, glow, ring, shard, streak, rays, glint, plank, ember, sun, sunDark, bloom, bloomBare, petal };
}

export interface BoardHooks {
  swap(a: Pos, b: Pos): void;
  tap(p: Pos): void;
  /** Where on screen a cleared thing flies to (the middle of its goal counter's icon, and how wide that icon is), or null if it isn't a goal. */
  collectTarget(k: GoalKind): { x: number; y: number; size?: number } | null;
  /** One of them has landed in its counter. */
  collected(k: GoalKind): void;
  /** One more is needed: an ember spread (its counter counts up). */
  goalGrew?(k: GoalKind): void;
  /** End-of-level bonus: where on screen the leftover moves fly from (the moves counter), or null to skip the flight. */
  bonusFrom?(): { x: number; y: number } | null;
  /** The i-th of n leftover moves has left the counter (count it down). */
  bonusSent?(i: number, n: number): void;
  /** The i-th of the n bonus power-ups goes off (its share of the blasts' points can be counted now). */
  bonusBlast?(i: number, n: number): void;
  scored(points: number): void;
  /**
   * What a touch does while the board is busy: nothing (`locked`, the default), or make the move
   * alongside what is playing (`alongside`: levels, see playAlongside, on pieces at rest; Race, in its
   * own chain; Scramble, on the pieces shown, which the server judges).
   */
  busyInput?(): 'locked' | 'alongside';
  /** A touch came while the board was locked, and was ignored. */
  ignored?(): void;
}

/**
 * What a phase changes on the board (see touches): its cells (by key) and pieces, or the whole board.
 * A phase of a later turn waits for the phases of earlier ones still playing that share any of it.
 */
interface Footprint {
  cells: Set<number>;
  ids: Set<number>;
  all: boolean;
}

function footprint(ph: Phase, w: number): Footprint {
  const f: Footprint = { cells: new Set(), ids: new Set(), all: false };
  for (const e of ph.events) {
    const t = touches(e);
    for (const p of t.cells) f.cells.add(key(p, w));
    for (const n of t.ids) f.ids.add(n);
    if (t.all) f.all = true;
  }
  return f;
}

function overlap(a: Footprint, b: Footprint) {
  if (a.all || b.all) return true;
  for (const c of a.cells) if (b.cells.has(c)) return true;
  for (const n of a.ids) if (b.ids.has(n)) return true;
  return false;
}

/** A phase of a turn playing alongside others: its footprint, whether it is over, and when (`finish` ends it). */
interface Playing extends Footprint {
  over: boolean;
  done: Promise<void>;
  finish: () => void;
}

/** Draws the board and plays a turn's phases as animation. Knows nothing about rules. */
export class BoardView {
  readonly root = new Container();
  /** A soft dark pool behind the board, so it stands off the sky. */
  private ambient: Sprite;
  private bg = new Graphics();
  /** Sun tiles: on the floor, under ice and gems. */
  private sunLayer = new Container();
  private iceLayer = new Container();
  /** Glows under the gems: the selected one and the hinted pair. */
  private underLayer = new Container();
  /** Little glints that play over resting gems. */
  private glintLayer = new Container();
  private pieceLayer = new Container();
  private pieceMask = new Graphics();
  private crateLayer = new Container();
  private fxLayer = new Container();
  private textLayer = new Container();
  private select = new Graphics();
  /**
   * Pieces flying to their goal counters. The counters are HTML over the canvas, so the flyers are
   * images in a page layer above both (see pageLayer), moved by the same tweens as everything else.
   */
  private flyers = new Set<HTMLImageElement>();
  private flyPool: HTMLImageElement[] = [];
  /** When the next flyer may set off: they leave one after another, so they land as a patter, not a lump. */
  private flyNext = 0;
  /** Score popups on screen, oldest first: lettering in a page layer above the flyers. */
  private pops: { el: HTMLElement; cut: boolean }[] = [];
  /**
   * A banner's words across the middle of the board: until when (on this.time), and how far above and
   * below the middle they reach. Popups are over the canvas, so they keep out of the words' way themselves.
   */
  private words = { until: 0, half: 0 };
  /** Rockets in flight; with more than a couple, each sheds fewer sparks. */
  private rockets = 0;
  /**
   * End-of-level bonus: the lights of each power-up waiting to go off (by piece id), a pool of gold
   * under it and rays turning slowly behind it, and how bright they are.
   */
  private armed = new Map<number, { glow: Sprite; rays: Sprite; level: number }>();
  /** End-of-level bonus: how far the gems are dimmed, from 0 (not at all) to 1. */
  private dimmed = 0;
  /** A power-up on its way from the tray (see dropFrom): where on screen it leaves, and how wide it is there. */
  private drop: { from: { x: number; y: number; size: number } | null } | null = null;
  /** End-of-level bonus: stars in the air now; with more than a few, each lands with a smaller flash. */
  private starsUp = 0;
  /** End-of-level bonus: power-ups still punching in from their star's landing (their own tween sizes them). */
  private popping = new Set<Sprite>();
  /** End-of-level bonus: how far the waiting power-ups have charged before the blast, from 0 to 1 (they swell by BONUS.grow, or AGAIN.grow in a later round, and shiver). */
  private charge = 0;
  /** Whether the end-of-level show is playing (its propellers fly quicker, see SHOW_PROPELLER). */
  private inShow = false;
  /** The pace of the show's later part now: BONUS.settle, or quicker through a plain fall or match (see showPaces). */
  private showPace: number = BONUS.settle;
  /**
   * The end-of-level show hurried along by a tap (see hurry); and the show's later part, played at
   * BONUS.settle times a move's pace.
   */
  private hurried = false;
  private settling = false;
  /** The pace asked for and the pace now, which follows it (see pace). */
  private paceTo = 1;
  private paceNow = 1;
  /** When a blast last sounded (see animActivate), on the view's clock. */
  private blastAt = -1000;
  private particles: Particles;
  private tw: Tweens;

  private board!: Board;
  private cs = 48;
  private sprites = new Map<number, Sprite>();
  private kinds = new Map<number, Piece['kind']>();
  private ices = new Map<number, Sprite>();
  /** Sun tiles by cell, and the light a lit one gives off under its gem (see syncSun). */
  private suns = new Map<number, Sprite>();
  private sunGlows = new Map<number, Sprite>();
  /** Meadow tiles by cell (see syncBloom); they lie in the sun tiles' layer. */
  private blooms = new Map<number, Sprite>();
  /** The light a tile in bloom keeps giving off, by cell: it reaches past the gem on it (see floorLight). */
  private bloomGlows = new Map<number, Sprite>();
  /** When the next tile may start to bloom (the view's clock): see animBloom. */
  private bloomNext = 0;
  private crates = new Map<number, Sprite>();
  /** Frost over frozen gems, by cell (a frozen gem never moves). */
  private frosts = new Map<number, Sprite>();
  private base = { x: 0, y: 0 };
  /** Space around the board that its frame may grow into. */
  private room = { x: 12, y: 12 };
  private shakeAmt = 0;
  private time = 0;

  private _busy = false;
  /** A layout asked for while a turn was playing, applied when it ends. */
  private pendingArea: { x: number; y: number; w: number; h: number } | null = null;
  /** The touch in progress: where it landed. */
  private down: { p: Pos; x: number; y: number } | null = null;
  /** The piece the selected cell showed when it was picked (see setSelected). */
  private selShown: number | null = null;
  /** Turns playing alongside each other (see playAlongside), by phase. */
  private playing: Playing[][] = [];
  private selected: Pos | null = null;
  private hint: { a: Pos; b: Pos } | null = null;
  private hintAt = 0;
  /** Glows under the selected gem and under a hinted pair. */
  private selGlow: Sprite;
  private hintGlows: Sprite[] = [];
  /**
   * The ember that will spread next (see setEmberGlow): the light under it, the heat over it and the
   * ring it gives off, when its beat began and when it next throws a spark, and the ember's own
   * sprite while it swells.
   */
  private emberGlow!: Sprite;
  private emberHeat!: Sprite;
  private emberRing!: Sprite;
  private glowAt: Pos | null = null;
  private glowFrom = 0;
  private glowSpark = 0;
  private glowOn: Sprite | null = null;
  /**
   * Moons that can be pushed out (see setMoonPush): where each is, and its lights (with the moon it is
   * dipping now), kept for the next ones; and when the sign began.
   */
  private pushAt: Pos[] = [];
  private pushCues: PushCue[] = [];
  private pushFrom = 0;
  /** Glints playing over resting gems, and spare sprites for the next ones. */
  private glints: { s: Sprite; t: number; life: number; size: number }[] = [];
  private glintPool: Sprite[] = [];
  private glintAt = 0;
  /** A sheen that crosses the board corner to corner now and then: when the next one starts, and the one playing. */
  private sweepAt = 0;
  private sweep: { from: number; done: number } | null = null;
  private textFills = new Map<number, FillGradient>();
  /** How many pieces have popped just now (it drains in a moment). */
  private popLoad = 0;
  /** Spent puff sprites (see puff), waiting to be used again. */
  private puffPool: Sprite[] = [];

  constructor(
    app: Application,
    private tex: Textures,
    private audio: Sfx,
    private hooks: BoardHooks,
  ) {
    this.tw = new Tweens(app.ticker);
    this.particles = new Particles(app.ticker);
    this.pieceLayer.mask = this.pieceMask;
    this.ambient = new Sprite(tex.glow);
    this.ambient.anchor.set(0.5);
    this.ambient.tint = 0x07031f;
    this.ambient.alpha = 0.75;
    this.root.addChild(this.ambient, this.bg, this.sunLayer, this.iceLayer, this.underLayer, this.select, this.pieceMask, this.pieceLayer, this.glintLayer, this.crateLayer, this.fxLayer, this.particles.layer, this.textLayer);
    const under = () => {
      const s = new Sprite(tex.glow);
      s.anchor.set(0.5);
      s.blendMode = 'add';
      s.visible = false;
      this.underLayer.addChild(s);
      return s;
    };
    this.selGlow = under();
    this.selGlow.tint = 0xffe26b;
    this.hintGlows = [under(), under()];
    this.emberGlow = under();
    this.emberGlow.tint = 0xff6a1a;
    // Over the crates and under the effects, and not in a layer that a rebuild empties.
    const over = (t: Texture, tint: number) => {
      const s = new Sprite(t);
      s.anchor.set(0.5);
      s.blendMode = 'add';
      s.tint = tint;
      s.visible = false;
      this.root.addChildAt(s, this.root.getChildIndex(this.fxLayer));
      return s;
    };
    this.emberHeat = over(tex.glow, 0xffa53a);
    this.emberRing = over(tex.ring, 0xff9a3a);
    app.stage.addChild(this.root);
    this.root.eventMode = 'static';
    this.root.on('pointerdown', (e) => this.onDown(e));
    this.root.on('globalpointermove', (e) => this.onMove(e));
    this.root.on('pointerup', (e) => this.onUp(e));
    this.root.on('pointerupoutside', () => (this.down = null));
    app.ticker.add((t) => this.frame(t.deltaMS));
  }

  // --- setup ------------------------------------------------------------------------------------

  /** Shows a board, fitted into the given screen rectangle. */
  show(board: Board, area: { x: number; y: number; w: number; h: number }) {
    this.board = board;
    this._busy = false;
    this.setMoonPush([]);
    this.pendingArea = null;
    this.dropFlights();
    this.layout(area);
  }

  /** Input is ignored while busy, unless the game lets a move be made alongside. */
  private locked() {
    return this.busy && (this.hooks.busyInput?.() ?? 'locked') === 'locked';
  }

  /**
   * End-of-level show: plays the rest of it BONUS.hurry times faster, sparks and shards too, so it
   * still reads as the show (a tap asks for this). A new board, or leaving this one, turns it off.
   */
  hurry(on: boolean) {
    this.hurried = on;
    this.pace();
  }

  /**
   * Sets the pace of everything playing from what is going on. `eased`: the pace slides there over a
   * few frames (see frame) instead of jumping, so the show's pace changes like something pushed, not
   * like a skipped frame; a tap hurrying the show, and a new board, jump as they always did.
   */
  private pace(eased = false) {
    this.paceTo = this.hurried ? BONUS.hurry : this.settling ? this.showPace : 1;
    if (!eased) this.paceNow = this.paceTo;
    this.applyPace();
  }

  private applyPace() {
    this.tw.speed = this.paceNow;
    this.particles.speed = this.paceNow;
  }

  /**
   * Stops everything playing on this board at once, for a new board and when the board is left: every
   * tween is dropped where it is (so no animation goes on, and none needs to check whether its board
   * is still up), and what they would have tidied away goes now. That is the flying pieces and score
   * popups (on the page, not the canvas, so hiding the canvas doesn't hide them), what was over the
   * board (sparks, flashes, rockets, propellers in the air, big words), ice and crates on their way
   * out, and an end-of-level show's pace. Whoever was waiting on the board (play, banner, wait) goes on.
   * The pieces themselves are left as they are, for the next show() or sync().
   */
  dropFlights() {
    this.tw.cancel();
    for (const el of this.flyers) this.landed(el);
    this.flyNext = 0;
    for (const p of this.pops) p.el.remove();
    this.pops = [];
    this.words = { until: 0, half: 0 };
    this.particles.clear();
    const pieces = new Set<unknown>([...this.sprites.values(), ...this.ices.values(), ...this.crates.values(), ...this.frosts.values()]);
    for (const layer of [this.fxLayer, this.textLayer, this.iceLayer, this.crateLayer]) {
      for (const c of [...layer.children]) if (!pieces.has(c)) destroyFx(c);
    }
    this.flights.clear();
    this.playing = [];
    // A chain on the clock goes with the board: the next move starts a new one.
    this.chain = null;
    this.chainCut.clear();
    this.fallGen.clear();
    this.rockets = 0;
    this.drop = null;
    this.starsUp = 0;
    this.popping.clear();
    this.settling = false;
    this.inShow = false;
    this.hurried = false;
    this.pace();
  }

  /** Waits ms on the board's clock (hurried along with it), or until the board is dropped. */
  wait(ms: number) {
    return this.tw.until(this.tw.wait(ms));
  }

  /** While busy, input is ignored and re-layouts wait (rebuilding would pull sprites from under the animation). */
  get busy() {
    return this._busy;
  }

  set busy(v: boolean) {
    this._busy = v;
    // A turn is about to move the pieces: a dipped moon is back in its cell before it does.
    if (v) this.moonPushRest();
    if (!v && this.pendingArea) {
      const area = this.pendingArea;
      this.pendingArea = null;
      this.layout(area);
    }
  }

  layout(area: { x: number; y: number; w: number; h: number }) {
    if (!this.board) return;
    if (this._busy) {
      this.pendingArea = area;
      return;
    }
    const { w, h } = this.board;
    // A little height is kept back for the frame's lower edge, which is the deepest.
    this.cs = Math.floor(Math.min(area.w / w, (area.h - 8) / h, 96));
    const bw = this.cs * w;
    const bh = this.cs * h;
    this.base = { x: Math.round(area.x + (area.w - bw) / 2), y: Math.round(area.y + (area.h - bh) / 2) };
    // Free space beside and below the board (the area itself sits at least 12 px inside the screen and the HUD).
    this.room = { x: this.base.x, y: 12 + (area.h - bh) / 2 };
    this.root.position.set(this.base.x, this.base.y);
    this.root.hitArea = new Rectangle(0, 0, bw, bh);
    // Sparks and shards stay on the board: past its frame they fade out, not fall on the scenery.
    this.particles.fence = { left: -this.cs * 0.1, right: bw + this.cs * 0.1, bottom: bh + this.cs * 0.1, soft: this.cs * 0.35 };
    this.drawBackground();
    this.rebuild();
  }

  /** Gradients the board's frame and tiles are filled with; rebuilt with the layout. */
  private fills: FillGradient[] = [];

  private drawBackground() {
    const B = this.board;
    const cs = this.cs;
    const g = this.bg.clear();
    const m = this.pieceMask.clear();
    for (const f of this.fills) f.destroy();
    this.fills = [];
    const cells: Pos[] = [];
    B.forEachCell((c, x, y) => !c.hole && cells.push({ x, y }));
    const W = B.w * cs;
    const H = B.h * cs;
    this.ambient.position.set(W / 2, H / 2 + cs * 0.3);
    this.ambient.width = W * 2;
    this.ambient.height = H * 1.75;

    // The frame is a thick gold tray seen a little from above: a dark outline, the tray's side showing
    // under its lower edge, the gold face (lit from the top), a bevel down into the well, then the tiles.
    // Each layer is the cell shape grown a little; only the board's outer corners are rounded, so the
    // frame runs smoothly between cells.
    const has = (x: number, y: number) => B.playable(x, y);
    const F = Math.max(6, Math.min(13, Math.round(cs * 0.21), Math.floor(this.room.x - 3), Math.floor((this.room.y - 2) / 1.55)));
    const side = Math.round(F * 0.55);
    const layer = (grow: number, dy: number, fill: number | FillGradient) => {
      const r = Math.max(2, cs * 0.14 + grow);
      for (const { x, y } of cells) {
        const radii = [
          !has(x - 1, y) && !has(x, y - 1) && !has(x - 1, y - 1) ? r : 0,
          !has(x + 1, y) && !has(x, y - 1) && !has(x + 1, y - 1) ? r : 0,
          !has(x + 1, y) && !has(x, y + 1) && !has(x + 1, y + 1) ? r : 0,
          !has(x - 1, y) && !has(x, y + 1) && !has(x - 1, y + 1) ? r : 0,
        ];
        cornerRect(g, x * cs - grow, y * cs - grow + dy, cs + grow * 2, cs + grow * 2, radii);
        g.fill(fill);
      }
    };
    const vertical = (y0: number, y1: number, stops: [number, number][], space: 'global' | 'local' = 'global') => {
      const f = new FillGradient({ type: 'linear', start: { x: 0, y: y0 }, end: { x: 0, y: y1 }, textureSpace: space, colorStops: stops.map(([offset, color]) => ({ offset, color })) });
      this.fills.push(f);
      return f;
    };
    layer(F + 2, side, 0x12072f);
    layer(F + 2, 0, 0x12072f);
    layer(F, side, vertical(H * 0.5, H + F + side, [[0, 0x8a5216], [1, 0x5a300a]]));
    layer(F, 0, vertical(-F, H + F, [[0, 0xfff6c4], [0.04, 0xffe48c], [0.5, 0xf0bd52], [0.96, 0xd4932c], [1, 0xb87818]]));
    layer(F * 0.45 + 1.2, 0, vertical(-F, H + F, [[0, 0xc98a2a], [1, 0xfff0a8]]));
    layer(F * 0.45, 0, vertical(-F, H + F, [[0, 0x7a4a14], [1, 0xa86a1a]]));
    layer(2, 0, 0x0e0832);

    // Tiles: a faint checkerboard in deep indigo, so the blue gem and the bomb stand off it. Each tile
    // is lit from above (the light eases out by the middle, no band) and has a rounded lip.
    const light = vertical(0, 1, [[0, 0x443f88], [0.5, 0x34306f], [1, 0x2b275f]], 'local');
    const dark = vertical(0, 1, [[0, 0x3c3779], [0.5, 0x2d2963], [1, 0x252154]], 'local');
    for (const p of cells) {
      const x = p.x * cs;
      const y = p.y * cs;
      g.roundRect(x + 1, y + 1, cs - 2, cs - 2, cs * 0.17).fill((p.x + p.y) % 2 === 0 ? light : dark);
      g.roundRect(x + 1.5, y + 1.5, cs - 3, cs - 3, cs * 0.16).stroke({ width: 1, color: 0xa9a2ff, alpha: 0.14 });
      m.rect(x, y, cs, cs).fill(0xffffff);
    }
    // The frame's shadow falling into the well, along its top and left edges.
    for (const { x, y } of cells) {
      if (!has(x, y - 1)) {
        g.rect(x * cs, y * cs - 1, cs, cs * 0.1).fill({ color: 0x05021c, alpha: 0.3 });
        g.rect(x * cs, y * cs - 1, cs, cs * 0.2).fill({ color: 0x05021c, alpha: 0.16 });
      }
      if (!has(x - 1, y)) g.rect(x * cs - 1, y * cs, cs * 0.09, cs).fill({ color: 0x05021c, alpha: 0.2 });
    }
  }

  /** Recreates every sprite from the board as it is now. */
  rebuild() {
    for (const s of this.sprites.values()) s.destroy();
    for (const s of this.ices.values()) s.destroy();
    for (const s of [...this.suns.values(), ...this.sunGlows.values(), ...this.blooms.values(), ...this.bloomGlows.values()]) s.destroy();
    for (const s of this.crates.values()) s.destroy();
    for (const s of this.frosts.values()) s.destroy();
    this.sprites.clear();
    this.kinds.clear();
    this.ices.clear();
    this.suns.clear();
    this.sunGlows.clear();
    this.blooms.clear();
    this.bloomGlows.clear();
    this.crates.clear();
    this.frosts.clear();
    for (const g of this.glints) g.s.destroy();
    this.glints = [];
    this.sweep = null;
    this.sweepAt = this.time + 900; // a welcome shimmer once the board is up
    for (const s of [this.selGlow, ...this.hintGlows]) s.visible = false;
    for (const c of this.pushCues) c.dip = null; // their sprites went with the rest
    this.setEmberGlow(null);
    this.sync();
  }

  /** Brings sprites in line with the board, in case an animation and the rules disagree. */
  sync() {
    const B = this.board;
    const alive = new Set<number>();
    // Whatever the end-of-level bonus left (a show cut short): no lights under pieces, no dimmed gems.
    for (const id of [...this.armed.keys()]) this.disarm(id);
    this.popping.clear();
    this.dimmed = 0;
    this.charge = 0;
    B.forEachCell((c, x, y) => {
      const k = key({ x, y }, B.w);
      if (c.piece) {
        alive.add(c.piece.id);
        let s = this.sprites.get(c.piece.id);
        if (!s) s = this.addPiece(c.piece, { x, y });
        const at = this.centre({ x, y });
        s.position.set(at.x, at.y);
        s.alpha = 1;
        s.rotation = 0;
        s.tint = 0xffffff;
        this.setScale(s, 1);
        if (s.parent !== this.pieceLayer) this.pieceLayer.addChild(s);
      }
      this.syncSun(k, c.sun, { x, y });
      this.syncBloom(k, c.bloom, { x, y });
      this.syncIce(k, c.ice, { x, y });
      this.syncCrate(k, c.crate, { x, y }, !!c.ember);
      this.syncFrost(k, c.frost, { x, y });
    });
    for (const [id, s] of this.sprites) {
      if (!alive.has(id)) {
        s.destroy();
        this.sprites.delete(id);
        this.kinds.delete(id);
      }
    }
  }

  /** A sun tile as the board has it: 1 dark, 2 lit (with its light on), 0 none. */
  private syncSun(k: number, sun: number, p: Pos) {
    if (this.syncFloorTile(this.suns, k, sun, p, this.tex.sunDark, this.tex.sun)) this.sunLight(k, p, sun >= 2);
  }

  /** A meadow tile as the board has it: 1 bare, 2 in bloom, 0 none. */
  private syncBloom(k: number, bloom: number, p: Pos) {
    if (this.syncFloorTile(this.blooms, k, bloom, p, this.tex.bloomBare, this.tex.bloom)) this.floorLight(this.bloomGlows, k, p, bloom >= 2, BLOOM_LIGHT);
  }

  /**
   * A tile on a cell's floor (sun, meadow) as the board has it: `state` 0 none, 1 `off`, 2+ `on`, at
   * rest. False if there was no tile and there is none now.
   */
  private syncFloorTile(tiles: Map<number, Sprite>, k: number, state: number, p: Pos, off: Texture, on: Texture): boolean {
    let s = tiles.get(k);
    if (!state) {
      if (!s) return false;
      s.destroy();
      tiles.delete(k);
      return true;
    }
    if (!s) {
      s = new Sprite(off);
      s.anchor.set(0.5);
      const c = this.centre(p);
      s.position.set(c.x, c.y);
      this.sunLayer.addChild(s);
      tiles.set(k, s);
    }
    s.texture = state >= 2 ? on : off;
    s.tint = 0xffffff;
    s.rotation = 0;
    s.scale.set(this.sunScale(s));
    return true;
  }

  /** A sun tile's resting scale: a hair inside its cell, so the floor's seams still show between two. */
  private sunScale(s: Sprite) {
    return (this.cs * 0.94) / s.texture.width;
  }

  /** The warm light a lit sun tile keeps giving off (it breathes: see frame), put on or taken away. */
  private sunLight(k: number, p: Pos, on: boolean) {
    this.floorLight(this.sunGlows, k, p, on, 0xffb83a);
  }

  /** The light a floor tile keeps giving off under its gem (one sprite a tile), put on or taken away. */
  private floorLight(glows: Map<number, Sprite>, k: number, p: Pos, on: boolean, tint: number) {
    let g = glows.get(k);
    if (!on) {
      if (g) {
        g.destroy();
        glows.delete(k);
      }
      return;
    }
    if (g) return;
    g = new Sprite(this.tex.glow);
    g.anchor.set(0.5);
    g.blendMode = 'add';
    g.tint = tint;
    g.alpha = 0;
    const c = this.centre(p);
    g.position.set(c.x, c.y);
    g.scale.set((this.cs * 1.7) / g.texture.width);
    this.underLayer.addChildAt(g, 0);
    glows.set(k, g);
  }

  private syncIce(k: number, layers: number, p: Pos) {
    let s = this.ices.get(k);
    if (!layers) {
      if (s) {
        s.destroy();
        this.ices.delete(k);
      }
      return;
    }
    if (!s) {
      s = new Sprite(this.tex.ice);
      s.anchor.set(0.5);
      const c = this.centre(p);
      s.position.set(c.x, c.y);
      s.width = s.height = this.cs * 0.98;
      this.iceLayer.addChild(s);
      this.ices.set(k, s);
    }
    s.alpha = layers >= 2 ? 1 : 0.7;
    s.tint = layers >= 2 ? 0xd6f1ff : 0xffffff;
  }

  private syncFrost(k: number, frost: number, p: Pos) {
    let s = this.frosts.get(k);
    if (!frost) {
      if (s) {
        s.destroy();
        this.frosts.delete(k);
      }
      return;
    }
    if (s) return;
    s = new Sprite(this.tex.frost);
    s.anchor.set(0.5);
    const c = this.centre(p);
    s.position.set(c.x, c.y);
    s.width = s.height = this.cs;
    this.crateLayer.addChild(s);
    this.frosts.set(k, s);
  }

  private syncCrate(k: number, hp: number, p: Pos, ember = false) {
    let s = this.crates.get(k);
    if (!hp) {
      if (s) {
        s.destroy();
        this.crates.delete(k);
      }
      return;
    }
    if (!s) {
      s = new Sprite(this.tex.crate);
      s.anchor.set(0.5);
      const c = this.centre(p);
      s.position.set(c.x, c.y);
      s.width = s.height = this.cs * 0.96;
      this.crateLayer.addChild(s);
      this.crates.set(k, s);
    }
    s.texture = ember ? this.tex.ember : hp >= 2 ? this.tex.crate : this.tex.crateCracked;
    s.scale.set(this.crateScale(s));
  }

  /** A crate (or ember) sprite's resting scale. */
  private crateScale(s: Sprite) {
    return (this.cs * 0.96) / s.texture.width;
  }

  private textureFor(p: Piece): Texture {
    switch (p.kind) {
      case 'gem':
        return this.tex.gems[p.color];
      case 'moon':
        return this.tex.moon;
      case 'rocketH':
      case 'rocketV':
        return this.tex.rocket;
      case 'bomb':
        return this.tex.bomb;
      case 'propeller':
        return this.tex.propeller;
      case 'orb':
        return this.tex.orb;
    }
  }

  private addPiece(p: Piece, at: Pos): Sprite {
    // One sprite per piece: a sprite left behind under a new one would never be cleared. Playback
    // shouldn't re-add a live piece, so say so while developing.
    if (this.sprites.has(p.id)) {
      if (import.meta.env.DEV) console.warn(`boardView: piece ${p.id} added twice`);
      this.removeSprite(p.id);
    }
    const s = new Sprite(this.textureFor(p));
    s.anchor.set(0.5);
    const c = this.centre(at);
    s.position.set(c.x, c.y);
    if (p.kind === 'rocketV') s.rotation = -Math.PI / 2;
    this.setScale(s, 1);
    this.pieceLayer.addChild(s);
    this.sprites.set(p.id, s);
    this.kinds.set(p.id, p.kind);
    return s;
  }

  private setScale(s: Sprite, k: number, ky = k) {
    if (s.destroyed) return; // a bounce still playing on a piece the next phase removed
    const base = (this.cs * 0.9) / s.texture.width;
    s.scale.set(base * k, base * ky);
  }

  private centre(p: Pos) {
    return { x: (p.x + 0.5) * this.cs, y: (p.y + 0.5) * this.cs };
  }

  /** Where a cell's centre is on the canvas, in CSS pixels (dev: main.ts devTouch puts a finger there). */
  onScreen(p: Pos) {
    return this.root.toGlobal(this.centre(p));
  }

  // --- input ------------------------------------------------------------------------------------

  private cellAt(e: FederatedPointerEvent): Pos | null {
    const l = this.root.toLocal(e.global);
    const p = { x: Math.floor(l.x / this.cs), y: Math.floor(l.y / this.cs) };
    return this.board.playable(p.x, p.y) ? p : null;
  }

  private onDown(e: FederatedPointerEvent) {
    this.audio.unlock();
    this.setHint(null);
    if (this.locked()) return void this.hooks.ignored?.();
    const p = this.cellAt(e);
    if (!p) return;
    // Playing alongside: only a piece at rest can be moved.
    if (this.busy && this.inPlay(p)) return;
    this.down = { p, x: e.global.x, y: e.global.y };
  }

  private onMove(e: FederatedPointerEvent) {
    if (!this.down || this.locked()) return;
    const dx = e.global.x - this.down.x;
    const dy = e.global.y - this.down.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < this.cs * 0.35) return;
    const from = this.down.p;
    const to = Math.abs(dx) > Math.abs(dy) ? { x: from.x + Math.sign(dx), y: from.y } : { x: from.x, y: from.y + Math.sign(dy) };
    this.down = null;
    this.setSelected(null);
    if (!this.board.playable(to.x, to.y) || this.inPlay(to)) return;
    this.hooks.swap(from, to);
  }

  private onUp(e: FederatedPointerEvent) {
    if (!this.down || this.locked()) return;
    const p = this.cellAt(e);
    const start = this.down.p;
    this.down = null;
    if (!p || !samePos(p, start)) return;
    const sel = this.selected;
    if (sel && adjacent(sel, p) && !this.inPlay(sel)) {
      const picked = this.selShown;
      this.setSelected(null);
      // The selected gem was picked on an earlier touch: on a busy board it must still be the one shown then.
      if (this.busy && picked !== this.shownIn(sel)) {
        this.hooks.ignored?.();
        return this.refuse([sel, p]);
      }
      this.hooks.swap(sel, p);
      return;
    }
    const piece = this.board.piece(p.x, p.y);
    // (On a busy board, the piece the cell shows: Scramble's board is ahead of the screen.)
    const id = this.busy ? this.shownIn(p) : piece?.id;
    if (isPowerKind(id == null ? undefined : this.kinds.get(id))) {
      // A power-up goes off on a tap, like the swap would.
      this.setSelected(null);
      this.hooks.tap(p);
      return;
    }
    if (sel && samePos(sel, p)) {
      this.setSelected(null);
      return;
    }
    this.setSelected(piece ? p : null);
  }

  /** The piece a cell shows: the sprite sitting in it (null: none there, or one still on its way). */
  shownIn(p: Pos): number | null {
    const at = this.centre(p);
    const r = this.cs * 0.2;
    for (const [id, s] of this.sprites) {
      if (!s.destroyed && s.visible && Math.abs(s.position.x - at.x) < r && Math.abs(s.position.y - at.y) < r) return id;
    }
    return null;
  }

  /**
   * Scramble: a swipe's swap shows at once, on the pieces shown (`ids`, from shownIn), though its move
   * plays only when the server sends it back. Returns what puts them back if the server refuses it
   * (if nothing has moved them since).
   */
  showSwap(a: Pos, b: Pos, ids: [number, number]): (why: string) => void {
    const swapped = this.animSwap(ids[0], b, ids[1], a);
    return (why) =>
      void swapped.then(() => {
        if (why === 'moved') this.refuse([a, b]);
        if (this.shownIn(b) !== ids[0] || this.shownIn(a) !== ids[1]) return;
        // No match then: the swap goes back as any swap with no match does.
        if (why === 'no-match') this.audio.invalid();
        void this.animSwap(ids[0], a, ids[1], b);
      });
  }

  /**
   * A swipe on pieces that had moved on by the time it counted (Scramble: the server's 'moved'; a
   * selected gem no longer shown there): nothing is played, and each cell says so: a pale ring closes in on it
   * over a soft blink of light under the gems, the reverse of the rings that open when something
   * happens, all in 150 ms. It is drawn on the cells, not the gems: the pieces there may still be on
   * their way (a fall), and nothing here moves, sizes or turns them. Cool white, as
   * it is no mistake of the player's (the swap-back's two low notes and gold are for those).
   */
  refuse(cells: Pos[]) {
    this.audio.refused();
    for (const c of cells) {
      const at = this.centre(c);
      void this.puff(this.tex.glow, at, { from: 1.5, to: 1.05, ms: 150, tint: 0xb9c6ff, alpha: 0.5, hold: 0.3, layer: this.underLayer });
      void this.puff(this.tex.ring, at, { from: 1.3, to: 0.78, ms: 150, tint: 0xe4eaff, alpha: 0.8, hold: 0.45 });
    }
  }

  private spriteAt(p: Pos) {
    const piece = this.board.piece(p.x, p.y);
    return piece ? this.sprites.get(piece.id) : undefined;
  }

  private setSelected(p: Pos | null) {
    // Put back the size of the gem the old selection was lifting.
    if (this.selected && this.board) {
      const s = this.spriteAt(this.selected);
      if (s) this.setScale(s, 1);
    }
    this.selected = p;
    this.selShown = p ? this.shownIn(p) : null;
    const g = this.select.clear();
    this.selGlow.visible = !!p;
    if (!p) return;
    const cs = this.cs;
    const c = this.centre(p);
    const h = cs / 2;
    // A gold ring with a bright inner line; frame() makes it breathe.
    g.roundRect(-h + 1.5, -h + 1.5, cs - 3, cs - 3, cs * 0.2).fill({ color: 0xfff1a8, alpha: 0.22 }).stroke({ width: 3.5, color: 0xffd23f, alpha: 1 });
    g.roundRect(-h + 4, -h + 4, cs - 8, cs - 8, cs * 0.16).stroke({ width: 1.5, color: 0xffffff, alpha: 0.85 });
    g.position.set(c.x, c.y);
    this.selGlow.position.set(c.x, c.y);
    this.selGlow.scale.set((cs * 2.1) / this.selGlow.texture.width);
  }

  setHint(m: { a: Pos; b: Pos } | null, afterMs = 6000) {
    // Put back the size of pieces the old hint was wiggling.
    if (this.hint && this.board) {
      for (const p of [this.hint.a, this.hint.b]) {
        const s = this.spriteAt(p);
        if (s) this.setScale(s, 1);
      }
    }
    for (const s of this.hintGlows) s.visible = false;
    this.hint = this.hints ? m : null;
    this.hintAt = this.time + afterMs;
  }

  /**
   * The moons that can be pushed out now (the rules' Board.moonPush: one row above the bottom of its
   * column, it swaps down with the gem under it and needs no match), found by the game when the board
   * comes to rest. Each shows the way out while the player can move: moonlight pools under the gem in
   * its way, a pale double chevron slides down from the moon across that gem, and the moon dips after
   * it. A rule's sign, not a hint: the Hints setting doesn't touch it.
   */
  setMoonPush(moons: Pos[], afterMs = 450) {
    this.moonPushRest();
    this.pushAt = moons;
    this.pushFrom = this.time + afterMs;
  }

  /** The sign's lights go off and the moons it dipped sit in their cells again (a turn is playing, or the moons have changed). */
  private moonPushRest() {
    for (const c of this.pushCues) pushRelease(c);
  }

  /** The lights of one moon's sign: the pool of moonlight under the gems, the chevrons over them. */
  private moonPushCue() {
    const pool = new Sprite(this.tex.glow);
    pool.anchor.set(0.5);
    pool.blendMode = 'add';
    pool.tint = 0xbcd2ff;
    pool.visible = false;
    this.underLayer.addChild(pool);
    // Two chevrons, one under the other, in a box 100 across: the moon's own white inside its own indigo line.
    const arrow = new Graphics();
    for (const [width, color, alpha] of [[15, 0x2b3270, 0.85], [7.5, 0xf4f7ff, 1]] as const) {
      for (const y of [-17, 9]) arrow.moveTo(-22, y - 9).lineTo(0, y + 9).lineTo(22, y - 9).stroke({ width, color, alpha, cap: 'round', join: 'round' });
    }
    arrow.visible = false;
    arrow.eventMode = 'none';
    // Over the pieces and crates, under the effects, and not in a layer that a rebuild empties.
    this.root.addChildAt(arrow, this.root.getChildIndex(this.fxLayer));
    return { pool, arrow, dip: null };
  }

  /** The ember that will spread after the next move unless one is put out, or null: it glows. */
  setEmberGlow(p: Pos | null) {
    this.glowAt = p;
    this.emberRest();
  }

  /** The glowing ember's light goes off and it settles back to its size (a turn is playing, or it is no longer the one). */
  private emberRest() {
    this.emberGlow.visible = this.emberHeat.visible = this.emberRing.visible = false;
    const s = this.glowOn;
    this.glowOn = null;
    if (s && !s.destroyed) s.scale.set(this.crateScale(s));
  }

  /** A glint that twinkles once over a resting piece. */
  private glintOn(s: Sprite, big = false) {
    const cs = this.cs;
    const g = this.glintPool.pop() ?? new Sprite(this.tex.glint);
    g.anchor.set(0.5);
    g.blendMode = 'add';
    g.position.set(s.x - cs * (0.1 + Math.random() * 0.14), s.y - cs * (0.12 + Math.random() * 0.14));
    g.scale.set(0);
    this.glintLayer.addChild(g);
    this.glints.push({ s: g, t: 0, life: 380 + Math.random() * 220, size: (cs * (big ? 0.42 : 0.3 + Math.random() * 0.2)) / g.texture.width });
  }

  // --- per-frame --------------------------------------------------------------------------------

  private frame(dt: number) {
    this.time += dt;
    // An eased change of pace (see pace) closes on the pace asked for.
    if (this.paceNow !== this.paceTo) {
      this.paceNow += (this.paceTo - this.paceNow) * (1 - Math.exp(-dt / PACE_EASE));
      if (Math.abs(this.paceTo - this.paceNow) < 0.02) this.paceNow = this.paceTo;
      this.applyPace();
    }
    // Idle motion on power-ups. Before the end-of-level blast the waiting ones shiver too (propellers spin up).
    for (const [id, kind] of this.kinds) {
      const s = this.sprites.get(id);
      if (!s || s.parent !== this.pieceLayer) continue;
      const shake = this.charge && this.armed.has(id) ? this.charge * 0.11 * Math.sin(this.time / 19 + id * 2.3) : 0;
      if (kind === 'propeller') s.rotation += dt * (0.004 + (shake ? this.charge * 0.02 : 0));
      else if (kind === 'orb') s.rotation = Math.sin(this.time / 500 + id) * 0.12 + shake;
      else if (kind === 'bomb') s.rotation = Math.sin(this.time / 180 + id) * 0.06 + shake;
      else if (kind === 'rocketH') s.rotation = Math.sin(this.time / 140 + id) * 0.05 + shake;
      else if (kind === 'rocketV') s.rotation = -Math.PI / 2 + Math.sin(this.time / 140 + id) * 0.05 + shake;
    }
    // Hint: the pair wiggles, with a soft light breathing under each.
    if (this.hint && !this.busy && this.time > this.hintAt) {
      const k = ((this.time - this.hintAt) % 2200) / 2200;
      const w = k < 0.4 ? Math.sin(k * Math.PI * 10) * (1 - k / 0.4) : 0;
      [this.hint.a, this.hint.b].forEach((p, i) => {
        const s = this.spriteAt(p);
        if (s) this.setScale(s, 1 + Math.abs(w) * 0.12);
        const glow = this.hintGlows[i];
        const c = this.centre(p);
        glow.visible = true;
        glow.position.set(c.x, c.y);
        glow.scale.set((this.cs * 1.9) / glow.texture.width);
        glow.alpha = Math.min(1, (this.time - this.hintAt) / 400) * (0.45 + 0.4 * Math.sin(k * Math.PI) ** 2);
      });
    }
    // A moon that can be pushed out shows the way: every few seconds a pair of chevrons slides from it
    // down across the gem in its way and fades at the floor, the moon dips after them and comes back,
    // and the moonlight pooled under that gem swells as they pass. Slow, and still between passes.
    if (this.pushAt.length && !this.busy && this.time > this.pushFrom) {
      const cs = this.cs;
      const fadeIn = Math.min(1, (this.time - this.pushFrom) / 500);
      const calm = calmMotion.matches;
      this.pushAt.forEach((p, i) => {
        const cue = (this.pushCues[i] ??= this.moonPushCue());
        const low = { x: p.x, y: p.y + 1 };
        const s = this.spriteAt(p);
        // Held, or in a swap that is going back: its moon is left alone until it rests.
        const still = !!s && s.parent === this.pieceLayer && !this.inPlay(p) && !this.inPlay(low) && !(this.down && (samePos(this.down.p, p) || samePos(this.down.p, low)));
        if (!still) return pushRelease(cue);
        // Moons side by side go a beat apart, so they read as one sign each, not a marching row.
        // With reduced motion the sign holds still, half-way down, and the moon doesn't dip.
        const k = calm ? 0.25 : (((this.time - this.pushFrom - i * 210) % 2600) + 2600) % 2600 / 2600;
        const pass = Math.min(1, k / 0.5); // the chevrons' way down, the first half of the beat
        const c = this.centre(p);
        const floor = (low.y + 1) * cs;
        const lit = pass < 1 ? Math.sin(pass * Math.PI) : 0;
        cue.pool.visible = true;
        cue.pool.position.set(c.x, floor - cs * 0.1);
        cue.pool.scale.set((cs * (1.5 + lit * 0.2)) / cue.pool.texture.width, (cs * (0.62 + lit * 0.16)) / cue.pool.texture.height);
        cue.pool.alpha = fadeIn * (0.62 + 0.38 * lit);
        const a = cue.arrow;
        a.visible = pass < 1;
        a.position.set(c.x, c.y + cs * (0.52 + 0.5 * (1 - (1 - pass) ** 2)));
        a.scale.set((cs * 0.76) / 100);
        a.alpha = fadeIn * Math.min(1, pass / 0.18, (1 - pass) / 0.42);
        if (calm) return;
        s.y = c.y + cs * 0.085 * swell((k - 0.05) / 0.5);
        cue.dip = { s, y: c.y };
      });
    }
    // Lit sun tiles breathe, slowly and each a little out of step with the next, so a lit board glows
    // like morning and no tile looks switched on.
    for (const [k, g] of this.sunGlows) {
      const to = 0.3 + 0.1 * Math.sin(this.time / 1100 + k * 1.7);
      g.alpha += (to - g.alpha) * Math.min(1, dt / 220);
    }
    // Tiles in bloom do the same in their own light, a little brighter: it is what tells them from bare ground under a gem.
    for (const [k, g] of this.bloomGlows) {
      const to = 0.26 + 0.09 * Math.sin(this.time / 900 + k * 1.7);
      g.alpha += (to - g.alpha) * Math.min(1, dt / 220);
    }
    // The ember that will spread next has a heartbeat: two quick swells and a rest, in the light under
    // it, the heat over it and its own size; each beat sends one ring out of it, and now and then a
    // spark gets away. The other embers sit still, so this is the only thing on the board that moves like it.
    if (this.glowAt && !this.busy) {
      const cs = this.cs;
      const s = this.crates.get(key(this.glowAt, this.board.w)) ?? null;
      if (s !== this.glowOn) {
        this.emberRest();
        this.glowOn = s;
        this.glowFrom = this.time;
        this.glowSpark = this.time + 300;
      }
      const k = ((this.time - this.glowFrom) % 1250) / 1250;
      const beat = swell(k / 0.24) + 0.6 * swell((k - 0.2) / 0.3);
      const fadeIn = Math.min(1, (this.time - this.glowFrom) / 260);
      const c = this.centre(this.glowAt);
      const g = this.emberGlow;
      g.visible = true;
      g.position.set(c.x, c.y);
      g.scale.set((cs * (2.1 + beat * 0.5)) / g.texture.width);
      g.alpha = fadeIn * (0.7 + beat * 0.3);
      const h = this.emberHeat;
      h.visible = true;
      h.position.set(c.x, c.y + cs * 0.06);
      h.scale.set((cs * (1.0 + beat * 0.3)) / h.texture.width);
      h.alpha = fadeIn * (0.26 + beat * 0.5);
      const r = this.emberRing;
      const out = Math.min(1, k / 0.62);
      r.visible = true;
      r.position.set(c.x, c.y);
      r.scale.set((cs * (0.42 + 0.34 * (1 - (1 - out) ** 2))) / 0.44 / r.texture.width);
      r.alpha = fadeIn * 0.85 * (1 - out) ** 1.5;
      if (s) s.scale.set(this.crateScale(s) * (1 + beat * 0.09));
      if (this.time > this.glowSpark) {
        this.glowSpark = this.time + 260 + Math.random() * 320;
        this.particles.emit(this.tex.dot, c.x, c.y - cs * 0.2, { count: 1, angle: -Math.PI / 2, spread: 1.3, speed: cs * 1.5, life: 0.75, tint: 0xffc24a, scale: cs / 210, endScale: cs / 520, add: true, gravity: -cs * 2.2, drag: 0.95, spin: 0, radius: cs * 0.24 });
      }
    } else if (this.glowOn || this.emberGlow.visible) this.emberRest();
    // The selected gem lifts a little and its ring breathes.
    if (this.selected) {
      const beat = Math.sin(this.time / 170);
      this.select.scale.set(1 + beat * 0.035);
      this.selGlow.alpha = 0.6 + beat * 0.2;
      const s = this.spriteAt(this.selected);
      if (s && !this.busy) this.setScale(s, 1.08 + beat * 0.035);
    }
    // End-of-level bonus: the lights of the waiting power-ups breathe, each on its own beat, and their
    // rays turn; a board full of them is lit less each, or the gold would drown the gems.
    if (this.armed.size) {
      const share = 1 / (1 + Math.max(0, this.armed.size - 4) * 0.05);
      for (const [id, g] of this.armed) {
        const beat = 0.85 + 0.15 * Math.sin(this.time / 130 + id * 1.7);
        g.glow.alpha = Math.min(1, g.level * beat * share);
        g.rays.alpha = Math.min(1, g.level * 0.6 * share);
        g.rays.rotation = this.time / 1100 + id * 0.9;
      }
    }
    this.sparkle(dt);
    if (this.popLoad > 0) this.popLoad = Math.max(0, this.popLoad - dt * 0.1);
    // Screen shake.
    if (this.shakeAmt > 0.2) {
      this.root.position.set(this.base.x + (Math.random() - 0.5) * this.shakeAmt, this.base.y + (Math.random() - 0.5) * this.shakeAmt);
      this.shakeAmt *= 0.86 ** (dt / 16);
    } else if (this.shakeAmt) {
      this.shakeAmt = 0;
      this.root.position.set(this.base.x, this.base.y);
    }
  }

  /** Idle life: now and then a glint on a resting gem, and every few seconds a sheen sweeps the board. */
  private sparkle(dt: number) {
    const B = this.board;
    if (B && !this._busy) {
      if (this.time > this.glintAt) {
        this.glintAt = this.time + 240 + Math.random() * 420;
        const s = this.spriteAt({ x: Math.floor(Math.random() * B.w), y: Math.floor(Math.random() * B.h) });
        if (s && s.parent === this.pieceLayer) this.glintOn(s);
      }
      if (!this.sweep && this.time > this.sweepAt) this.sweep = { from: this.time, done: -1 };
      if (this.sweep) {
        // One diagonal of the board at a time.
        const d = Math.floor((this.time - this.sweep.from) / 55);
        for (let k = this.sweep.done + 1; k <= d; k++) {
          for (let x = 0; x < B.w; x++) {
            const s = k - x >= 0 && k - x < B.h ? this.spriteAt({ x, y: k - x }) : undefined;
            if (s && s.parent === this.pieceLayer) this.glintOn(s, true);
          }
        }
        this.sweep.done = d;
        if (d >= B.w + B.h) {
          this.sweep = null;
          this.sweepAt = this.time + 6500 + Math.random() * 3000;
        }
      }
    } else if (this.sweep) {
      this.sweep = null;
      this.sweepAt = this.time + 5000;
    }
    if (!this.glints.length) return;
    const keep: typeof this.glints = [];
    for (const g of this.glints) {
      g.t += dt;
      const k = g.t / g.life;
      if (k >= 1) {
        this.glintLayer.removeChild(g.s);
        this.glintPool.push(g.s);
        continue;
      }
      const a = Math.sin(k * Math.PI);
      g.s.scale.set(g.size * a);
      g.s.alpha = Math.min(1, a * 1.4);
      g.s.rotation = k * 1.1;
      keep.push(g);
    }
    this.glints = keep;
  }

  /** Vibrates for the player's own board; the Race opponent's small board stays still. */
  vibrates = true;
  /** The Hints setting: when off, setHint shows nothing. */
  hints = true;

  private buzz(ms: number) {
    if (this.vibrates) buzz(ms);
  }

  /**
   * The next power-up a gem turns into comes from the player's tray: it is thrown from `from` (a point
   * on screen, and the icon's width there) and hops to its gem (see animDrop). With no `from` (reduced
   * motion) it only appears, with the landing's buzz.
   */
  dropFrom(from: { x: number; y: number; size: number } | null) {
    this.drop = { from };
  }

  shake(amount: number) {
    this.shakeAmt = Math.max(this.shakeAmt, amount);
  }

  // --- playback ---------------------------------------------------------------------------------

  /**
   * Plays a turn's phases, one after another. `finale` marks the end-of-level show: its power-ups go
   * off one after another down the board (see playBlast), where a move's all go off together, in
   * every round of it, and what follows the first blast plays a touch slower (BONUS.settle). A board that is left
   * or replaced mid-turn (see dropFlights) takes the rest of the turn with it, and this returns then.
   */
  play(phases: Phase[], finale = false) {
    return this.tw.until(this.playPhases(phases, finale));
  }

  /**
   * Plays a turn alongside the turns still playing (levels: a move may be made before the last has
   * played out). The rules have the turns one after another, and so does the board wherever they
   * meet: each phase first waits for the phases of earlier turns that share a cell or a piece with it
   * (see footprint); everywhere else they play at once. Cells still in play take no touches (inPlay).
   * Resolves true when this was the last turn playing (undefined when the board is dropped).
   */
  playAlongside(phases: Phase[]): Promise<boolean | undefined> {
    const w = this.board.w;
    const turn = phases.map((ph) => {
      const q = { ...footprint(ph, w), over: false } as Playing;
      q.done = new Promise<void>((r) => {
        q.finish = () => {
          q.over = true;
          r();
        };
      });
      return q;
    });
    // A turn's phases end in order, so the last one of each earlier turn that shares anything is enough.
    const lastShared = (t: Playing[], mine: Playing) => {
      for (let j = t.length - 1; j >= 0; j--) if (!t[j].over && overlap(t[j], mine)) return t[j].done;
    };
    const waits = turn.map((mine) => this.playing.map((t) => lastShared(t, mine)));
    this.playing.push(turn);
    const run = async () => {
      try {
        await this.playPhases(
          phases,
          false,
          async (i) => {
            await Promise.all(waits[i]);
            // The swap sounds as it starts, not as the move is made (it may wait for an earlier turn).
            if (i === 0 && phases[0].events[0]?.type === 'swap') this.audio.swap();
          },
          (i) => turn[i].finish(),
        );
      } finally {
        turn.forEach((q) => q.finish());
        this.playing = this.playing.filter((t) => t !== turn);
      }
      return this.playing.length === 0;
    };
    return this.tw.until(run());
  }

  /** Whether a cell is still to be changed by a turn playing alongside (its piece is not at rest). */
  private inPlay(p: Pos) {
    const c = key(p, this.board.w);
    return this.playing.some((t) => t.some((q) => !q.over && (q.all || q.cells.has(c))));
  }

  private async playPhases(phases: Phase[], finale: boolean, before?: (i: number) => Promise<void>, after?: (i: number) => void) {
    this.setSelected(null);
    // The biggest cascade this turn has cheered for (turns playing alongside each keep their own).
    const cheered = { n: 0 };
    // End-of-level show: its rounds so far, and the power-ups gone off and to go off in all of them.
    const blast = { round: 0, done: 0, of: finale ? phases.reduce((n, ph) => n + (ph.round ? activations(ph) : 0), 0) : 0 };
    this.inShow = finale;
    this.showPace = BONUS.settle;
    const paces = finale ? showPaces(phases) : null;
    try {
      for (const [i, ph] of phases.entries()) {
        await before?.(i);
        if (paces && this.settling && paces[i] !== this.showPace) {
          this.showPace = paces[i];
          this.pace(true);
        }
        // (A wave set off by the blasts before it goes off at once, as in a move: only a round's start swells.)
        if (finale && ph.round) await this.playBlast(ph, blast);
        else await this.playPhase(ph, cheered);
        after?.(i);
      }
    } finally {
      if (finale) this.inShow = false;
      if (this.settling) {
        this.settling = false;
        this.pace();
      }
    }
  }

  private async playPhase(ph: Phase, cheered: { n: number }) {
    const cascade = Math.max(1, ...ph.events.map((e) => (e.type === 'score' ? e.cascade : 0)));
    if (cascade >= 3 && cascade > cheered.n && !this.settling) {
      cheered.n = cascade;
      void this.cheer(cascade);
    }
    // A landing phase waits for its propellers to reach their targets before the hits play.
    const lands = ph.events.filter((e) => e.type === 'land');
    if (lands.length) await Promise.all(lands.map((e) => this.landPropeller(e.key, e.at)));
    // Everything the phase scored is written as one number, over its biggest match.
    let scored = 0;
    let best: Extract<GameEvent, { type: 'score' }> | null = null;
    for (const e of ph.events) {
      if (e.type !== 'score') continue;
      this.hooks.scored(e.amount);
      scored += e.amount;
      if (!best || e.amount > best.amount) best = e;
    }
    if (best && !this.hurried) this.scorePop(scored, best.at, cascade);
    // End-of-level bonus: the lights go down a little as the stars set off.
    const stars = ph.events.filter((e) => e.type === 'transform' && e.bonus !== undefined).length;
    if (stars && this.hooks.bonusFrom) void this.tw.run(280, (t) => this.setDim(t));
    await Promise.all(ph.events.map((e) => this.playEvent(e, cascade, stars)));
  }

  /** An event of a chain on the clock (see playChain), other than a fall. */
  private async playTimedEvent(e: GameEvent, cheered: { n: number }) {
    switch (e.type) {
      case 'score':
        this.hooks.scored(e.amount);
        if (e.cascade >= 3 && e.cascade > cheered.n) {
          cheered.n = e.cascade;
          void this.cheer(e.cascade);
        }
        if (!this.hurried) this.scorePop(e.amount, e.at, e.cascade);
        return;
      case 'land':
        return this.landPropeller(e.key, e.at);
      case 'transform':
        // Only a power-up from the tray is thrown in (an orb combo's gems change where they are).
        if (e.tray) return this.animDrop(e, this.drop?.from ?? null);
        return this.animTransform(e.fromId, e.piece, e.at);
      default:
        return this.playEvent(e, e.type === 'clear' ? (e.cascade ?? 1) : 1);
    }
  }

  /**
   * A fall on the clock: each piece is at each cell of its path at the time the rules say, played
   * from `from` ms of the move (a chain replayed after a new move picks a fall up where it is). A
   * piece is moved by the latest playback of its chain only (`gen`, see playChain).
   */
  private async animTimedFall(e: Extract<GameEvent, { type: 'fall' }>, from: number, gen: number) {
    await Promise.all(
      e.paths.map(async (p) => {
        const times = p.times!;
        if ((this.fallGen.get(p.id) ?? -1) > gen) return;
        this.fallGen.set(p.id, gen);
        let s = this.sprites.get(p.id);
        if (!s && p.spawned) s = this.addPiece(p.spawned, p.path[0]);
        if (!s) return;
        const sprite = s;
        const t0 = Math.max(times[0], from);
        const total = times[times.length - 1] - t0;
        let j = 0;
        const place = (now: number) => {
          while (j < times.length - 2 && times[j + 1] <= now) j++;
          const span = times[j + 1] - times[j];
          const f = span > 0 ? Math.min(1, Math.max(0, (now - times[j]) / span)) : 1;
          const a = this.centre(p.path[j]);
          const b = this.centre(p.path[j + 1] ?? p.path[j]);
          sprite.position.set(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f);
        };
        if (total > 0) {
          await this.tw.run(total, (u) => {
            if (this.fallGen.get(p.id) === gen) place(t0 + u * total);
          }, { ease: ease.linear });
        }
        if (this.fallGen.get(p.id) !== gen) return;
        place(times[times.length - 1]);
        if (this.sprites.get(p.id) === sprite) this.squash(sprite);
      }),
    );
  }

  /** Which playback of a chain last moved each piece (see animTimedFall). */
  private fallGen = new Map<number, number>();
  /** The chain of moves playing on the clock: when it started on the tweens' clock. */
  private chain: { start: number } | null = null;
  /** The current playback of the chain; and for each one replaced, the time the next took over from. */
  private chainGen = 0;
  private chainCut = new Map<number, number>();

  /** On the clock: how far into the chain still playing (ms of rule time), or null when none is. */
  chainTime(): number | null {
    const t = this.chainNow();
    // (Rounded up: an event at a time already reached has played, and the next playback starts after it.)
    return t === null ? null : Math.max(0, Math.ceil(t));
  }

  /** chainTime as it is: negative while a chain waits to start (see playChain), null with none. */
  chainNow(): number | null {
    return this.chain ? this.tw.now - this.chain.start : null;
  }

  /**
   * ADR 0002, "move at any time": plays a chain's timeline from `from` ms (0 for a new chain). A move
   * made while it plays gives the whole chain again, replayed by the rules with the move added, and
   * it is played from the move's time: what started before then (the same in both) carries on, falls
   * pick up where they are, and what the old one had still to start is dropped. The chain's clock is
   * at `from` now (a `from` behind it goes back a little; a negative one starts the chain that much
   * later). Resolves true when it played to the end, false when a later move replaced it (or the
   * board was dropped).
   */
  async playChain(phases: Phase[], from: number): Promise<boolean> {
    // (A board dropped mid-chain ends its playback, as if replaced: whoever waits on it goes on.)
    return (await this.tw.until(this.runChain(phases, from))) ?? false;
  }

  private async runChain(phases: Phase[], from: number): Promise<boolean> {
    const gen = ++this.chainGen;
    this.chain = { start: this.tw.now - from };
    if (gen > 1) this.chainCut.set(gen - 1, from);
    const ph = phases[0];
    const times = ph.times!;
    const cheered = { n: 0 };
    // Each event starts at its time; a propeller's dive LAND_DIVE before it touches down.
    const start = (i: number) => (ph.events[i].type === 'land' ? Math.max(0, times[i] - LAND_DIVE) : times[i]);
    const order = ph.events.map((_, i) => i).sort((a, b) => start(a) - start(b));
    // Still this playback's to play: it is the latest, or it was replaced from a time after this.
    const mine = (t: number) => gen === this.chainGen || t < (this.chainCut.get(gen) ?? Infinity);
    const playing: Promise<unknown>[] = [];
    let k = 0;
    // What started before `from` has played, but a fall under way picks up where it is.
    for (; k < order.length && start(order[k]) < from; k++) {
      const e = ph.events[order[k]];
      if (e.type === 'fall' && e.paths[0].times!.at(-1)! > from) playing.push(this.animTimedFall(e, from, gen));
    }
    const startTo = (now: number) => {
      for (; k < order.length && start(order[k]) <= now; k++) {
        const t = start(order[k]);
        if (!mine(t)) {
          k = order.length;
          return;
        }
        const e = ph.events[order[k]];
        playing.push(e.type === 'fall' ? this.animTimedFall(e, t, gen) : this.playTimedEvent(e, cheered));
      }
    };
    // One clock for the whole playback (not a wait per event): it starts each event as its time comes.
    startTo(from);
    const last = k < order.length ? start(order[order.length - 1]) : from;
    if (last > from) await this.tw.run(last - from, (u) => startTo(from + u * (last - from)), { ease: ease.linear });
    startTo(Infinity);
    await Promise.all(playing);
    if (gen !== this.chainGen) return false;
    for (const rest of phases.slice(1)) await this.playPhase(rest, cheered);
    if (gen !== this.chainGen) return false;
    this.chain = null;
    this.chainCut.clear();
    this.fallGen.clear();
    return true;
  }

  /**
   * The end-of-level blast: every power-up on the board goes off, as the rules say, but as a chain.
   * While the last star's power-up is still punching in (BONUS.hold after it lands) they all swell
   * and start to shiver as the lights come back up, and then they go off one after another in the
   * phase's own order, which runs down the board row by row: each activation and the hits that
   * follow it in the phase start a step later than the one before. That is the order the rules
   * resolved them in, so every gem is cleared by the blast that reaches it first on screen too.
   * The last one gets BONUS.linger at full length, and from there the pace is BONUS.settle (it stays
   * so until the turn is over, see play).
   *
   * The rounds after the first (the power-ups the show's own cascades made, `blast.round` > 0) are
   * the same in small (AGAIN): the board is held a moment, they light up and swell, and go off in a
   * quicker chain. `blast` counts the power-ups gone off through all the rounds, for the score.
   */
  private async playBlast(ph: Phase, blast: { round: number; done: number; of: number }) {
    const acts = ph.events.filter((e) => e.type === 'activate');
    const first = blast.round++ === 0;
    const beat = first ? BONUS : AGAIN;
    const dim = this.dimmed;
    if (!first || this.armed.size) await this.tw.wait(beat.hold);
    // Power-ups that were on the board already get their lights now, with the rest.
    const lit = [...this.armed.values()].map((g) => ({ g, from: g.level }));
    for (const e of acts) if (!this.armed.has(e.id) && this.sprites.has(e.id)) lit.push({ g: this.arm(e.id, e.at), from: 0 });
    // Hurried along, the swell is over in a blink: its sound is left out.
    if (!this.hurried) this.audio.bonusCharge(beat.swell / 1000);
    await this.tw.run(beat.swell, (t) => {
      this.charge = t;
      for (const e of acts) {
        const s = this.sprites.get(e.id);
        if (s && !this.popping.has(s)) this.setScale(s, this.swollen(beat.grow));
      }
      for (const l of lit) l.g.level = l.from + (1.3 - l.from) * t;
      if (dim) this.setDim(dim * (1 - t));
    }, { ease: ease.inQuad });
    const gap = Math.max(BONUS.chainFloor, Math.min(beat.chain, beat.chainSpan / Math.max(1, acts.length - 1)));
    // (A blast phase has no score events: its points are counted as the power-ups go off, see bonusBlast.)
    let turn = -1;
    await Promise.all([
      ...ph.events.map((e) => {
        if (e.type === 'activate') turn++;
        const i = turn;
        return this.tw.wait(Math.max(0, i) * gap).then(() => {
          if (e.type !== 'activate') return this.playEvent(e, 1);
          this.hooks.bonusBlast?.(blast.done++, blast.of);
          return this.animActivate(e, this.swollen(beat.grow));
        });
      }),
      first &&
        this.tw.wait((acts.length - 1) * gap + BONUS.linger).then(() => {
          this.settling = true;
          this.pace();
        }),
    ]);
    this.charge = 0;
  }

  /** End-of-level bonus: lights a power-up that is waiting to go off (see armed); they start dark. */
  private arm(id: number, at: Pos) {
    const c = this.centre(at);
    const light = (tex: Texture, tint: number, cells: number) => {
      const s = new Sprite(tex);
      s.anchor.set(0.5);
      s.blendMode = 'add';
      s.tint = tint;
      s.position.set(c.x, c.y);
      s.scale.set((this.cs * cells) / tex.width);
      s.alpha = 0;
      return s;
    };
    const g = { glow: light(this.tex.glow, 0xffc867, 3.1), rays: light(this.tex.rays, 0xffd98a, 2.5), level: 0 };
    // All the pools under all the rays, so each kind is drawn in one go.
    this.underLayer.addChildAt(g.glow, 0);
    this.underLayer.addChild(g.rays);
    this.armed.set(id, g);
    return g;
  }

  private disarm(id: number) {
    const g = this.armed.get(id);
    if (!g) return;
    this.armed.delete(id);
    g.glow.destroy();
    g.rays.destroy();
  }

  /** The size the waiting power-ups have swelled to (see charge). */
  private swollen(grow = BONUS.grow) {
    return 1 + grow * this.charge;
  }

  /** Dims the gems (not the power-ups) by k, from 0 to 1: the end-of-level bonus plays on a darker board. */
  private setDim(k: number) {
    this.dimmed = k;
    const tint = mix(0xffffff, BONUS_DIM, k);
    for (const [id, s] of this.sprites) if (this.kinds.get(id) === 'gem') s.tint = tint;
  }

  /** `stars`: how many end-of-level stars the phase sends (see animBonus). */
  private playEvent(e: GameEvent, cascade: number, stars = 0): Promise<void> {
    switch (e.type) {
      case 'swap':
        return this.animSwap(e.aId, e.b, e.bId, e.a);
      case 'swapBack':
        return this.animSwapBack(e);
      case 'merge':
        return this.animMerge(e.id, e.to);
      case 'clear':
        return this.animClear(e, cascade);
      case 'create':
        return this.animCreate(e.piece, e.at);
      case 'transform':
        if (e.bonus !== undefined) return this.animBonus(e, stars);
        if (this.drop) return this.animDrop(e, this.drop.from);
        return this.animTransform(e.fromId, e.piece, e.at);
      case 'activate':
        return this.animActivate(e);
      case 'crate':
        return this.animCrate(e.at, e.hp, e.delay ?? 0);
      case 'ice':
        return this.animIce(e.at, e.layers, e.delay ?? 0);
      case 'frost':
        return this.animFrost(e.at, e.delay ?? 0);
      case 'ember':
        return this.animEmberOut(e.at, e.delay ?? 0);
      case 'sun':
        return this.animSun(e.at, e.delay ?? 0);
      case 'bloom':
        return this.animBloom(e.at);
      case 'spread':
        return this.animSpread(e.from, e.at, e.id);
      case 'moon':
        return this.animMoon(e.id, e.at);
      case 'fall':
        return this.animFall(e);
      case 'shuffle':
        return this.animShuffle(e.moves);
      case 'land':
        return Promise.resolve(); // played in playPhase, before the phase's hits
      case 'garbage':
        return this.animGarbage(e.cells, e.ids);
      case 'score':
        return Promise.resolve(); // written in playPhase, one popup for the whole phase
    }
  }

  private async animSwap(aId: number, toA: Pos, bId: number, toB: Pos) {
    const a = this.sprites.get(aId);
    const b = this.sprites.get(bId);
    if (a) this.pieceLayer.addChild(a);
    const pa = this.centre(toA);
    const pb = this.centre(toB);
    await Promise.all([a && this.tw.to(a.position, pa, 150, { ease: ease.inOutQuad }), b && this.tw.to(b.position, pb, 150, { ease: ease.inOutQuad })]);
  }

  private async animSwapBack(e: Extract<GameEvent, { type: 'swapBack' }>) {
    this.audio.invalid();
    await this.animSwap(e.aId, e.b, e.bId, e.a);
    await this.animSwap(e.aId, e.a, e.bId, e.b);
  }

  private async animMerge(id: number, to: Pos) {
    const s = this.sprites.get(id);
    if (!s) return;
    this.audio.swap();
    await this.tw.to(s.position, this.centre(to), 140, { ease: ease.inQuad });
    this.flash(this.centre(to), 1.6, 0xffffff);
    this.ring(this.centre(to), this.cs * 0.9, 0xfff1a8, 300);
    this.removeSprite(id);
  }

  private async animClear(e: Extract<GameEvent, { type: 'clear' }>, cascade: number) {
    const delay = (e.delay ?? 0) * UNIT;
    const s = this.sprites.get(e.id);
    if (!s) return;
    if (delay) await this.tw.wait(delay);
    const at = this.centre(e.at);
    if (e.toward) {
      // Drawn into a power-up being made; from there it goes on to its counter.
      const to = this.centre(e.toward);
      if (e.kind === 'gem') this.collect({ type: 'gem', color: e.color }, to, 140);
      await this.tw.run(140, (t) => {
        s.position.set(at.x + (to.x - at.x) * t, at.y + (to.y - at.y) * t);
        this.setScale(s, 1 - t * 0.35);
      }, { ease: ease.inQuad });
      this.removeSprite(e.id);
      return;
    }
    this.fxLayer.addChild(s);
    this.audio.pop(cascade);
    const tint = e.color >= 0 ? GEM_TINT[e.color] : 0xffffff;
    this.pop(at, tint);
    // A goal gem lifts off whole and flies to its counter; the burst plays where it was.
    if (e.kind === 'gem' && this.collect({ type: 'gem', color: e.color }, at)) s.visible = false;
    await this.tw.run(60, (t) => this.setScale(s, 1 + t * 0.2));
    // Shrinks away; the gems above start dropping just before it's gone (as in the best match-3s).
    this.sprites.delete(e.id);
    this.kinds.delete(e.id);
    void this.tw.run(110, (t) => {
      this.setScale(s, 1.2 * (1 - t));
      s.alpha = 1 - t;
    }, { ease: ease.inQuad }).then(() => s.destroy());
    // About 200 ms from match to drop, measured on a top match-3 game (see the project's notes).
    await this.tw.wait(130);
  }

  private async animCreate(piece: Piece, at: Pos) {
    await this.tw.wait(110);
    const s = this.addPiece(piece, at);
    this.setScale(s, 0);
    const c = this.centre(at);
    // Light gathers behind the new power-up as it grows in.
    this.flash(c, 1.9, 0xfff3b0);
    void this.puff(this.tex.rays, c, { from: 1, to: 3, ms: 560, tint: 0xffe9a0, alpha: 0.85, hold: 0.4, spin: 1.5, rot: Math.random() * 3 });
    this.ring(c, this.cs * 1.15, 0xfff3b0, 420);
    this.particles.emit(this.tex.spark, c.x, c.y, { count: 10, speed: this.cs * 3.5, life: 0.5, scale: (this.cs / 128) * 0.55, add: true, gravity: 0 });
    this.audio.create();
    // Grows in while the board refills around it.
    void this.tw.run(300, (t) => this.setScale(s, t), { ease: ease.outBack });
  }

  private async animTransform(fromId: number, piece: Piece, at: Pos) {
    await this.tw.wait(160);
    this.removeSprite(fromId);
    const s = this.addPiece(piece, at);
    const c = this.centre(at);
    this.flash(c, 1.4, 0xffffff);
    this.ring(c, this.cs * 0.8, 0xfff1a8, 300);
    this.audio.create();
    void this.tw.run(220, (t) => this.setScale(s, 0.4 + t * 0.6), { ease: ease.outBack });
  }

  /**
   * A power-up placed from the tray: it is thrown up from its button in an arc, comes down a cell or
   * two away from its gem (which the rules chose; where it touches down first is only for show), hops
   * from cell to cell with a tick, and lands on its gem with a pop and a buzz. The gem is the power-up
   * from then on, as in animTransform.
   */
  private async animDrop(e: Extract<GameEvent, { type: 'transform' }>, from: { x: number; y: number; size: number } | null) {
    this.drop = null;
    if (!from) {
      await this.animTransform(e.fromId, e.piece, e.at);
      this.buzz(DROP.buzz);
      return;
    }
    const cs = this.cs;
    // Where it touches down: a walk of DROP.hops steps out from its gem, over cells of the board, played backwards.
    const stops: Pos[] = [e.at];
    for (let k = 0; k < DROP.hops; k++) {
      const p = stops[0];
      const next = [{ x: p.x + 1, y: p.y }, { x: p.x - 1, y: p.y }, { x: p.x, y: p.y + 1 }, { x: p.x, y: p.y - 1 }].filter(
        (n) => this.board.playable(n.x, n.y) && !stops.some((q) => q.x === n.x && q.y === n.y),
      );
      if (!next.length) break;
      // On gems when it can, so it is never seen sitting on a crate or on another power-up.
      const gems = next.filter((n) => this.board.piece(n.x, n.y)?.kind === 'gem');
      const pick = gems.length ? gems : next;
      stops.unshift(pick[Math.floor(Math.random() * pick.length)]);
    }
    const a = this.root.toLocal(from);
    const s = new Sprite(this.textureFor(e.piece));
    s.anchor.set(0.5);
    const turn = e.piece.kind === 'rocketV' ? -Math.PI / 2 : 0;
    const unit = (cs * 0.9) / s.texture.width;
    const glow = new Sprite(this.tex.glow);
    glow.anchor.set(0.5);
    glow.blendMode = 'add';
    glow.tint = DROP.tint;
    this.fxLayer.addChild(glow, s);
    const put = (x: number, y: number, k: number, ky = k, rot = 0) => {
      s.position.set(x, y);
      s.scale.set(unit * k, unit * ky);
      s.rotation = turn + rot;
      glow.position.set(x, y);
      glow.scale.set(((cs * 1.9) / glow.texture.width) * k);
    };
    // The throw: up out of the tray, bowing to the side it is headed away from, and down onto the first cell.
    const b = this.centre(stops[0]);
    const small = from.size / (cs * 0.9);
    const side = b.x >= a.x ? -1 : 1;
    const ctrl = { x: (a.x + b.x) / 2 + side * cs * 0.9, y: Math.min(a.y, b.y) - cs * 0.6 + (b.y - a.y) * 0.25 };
    // A rocket keeps its heading; the others tumble once.
    const tumble = e.piece.kind === 'rocketH' || e.piece.kind === 'rocketV' ? 0 : -side * Math.PI * 2;
    let shedX = a.x;
    let shedY = a.y;
    this.audio.swap();
    // A throw to the far end of the board takes a little longer than one to its near edge.
    await this.tw.run(DROP.fly * (0.8 + 0.4 * Math.min(1, Math.hypot(b.x - a.x, b.y - a.y) / (cs * 8))), (t) => {
      const u = 1 - t;
      const x = u * u * a.x + 2 * u * t * ctrl.x + t * t * b.x;
      const y = u * u * a.y + 2 * u * t * ctrl.y + t * t * b.y;
      // Nearer the eye in mid-air, and its own size as it comes down.
      put(x, y, small + (1 - small) * ease.outCubic(t) + 0.3 * Math.sin(Math.PI * t), undefined, tumble * ease.outQuad(t));
      glow.alpha = 0.55 * Math.min(1, t * 4);
      if (Math.hypot(x - shedX, y - shedY) > cs * 0.55) {
        shedX = x;
        shedY = y;
        this.particles.emit(this.tex.glint, x, y, { count: 1, speed: cs * 0.5, life: 0.4, tint: DROP.tint, scale: (cs / 64) * 0.34, add: true, gravity: cs * 1.5, spin: 3, radius: cs * 0.12 });
      }
    }, { ease: ease.inOutQuad });
    // The hops: each touch-down is a tick, a small ring and a squash; each hop is a little quicker.
    for (let k = 0; k < stops.length - 1; k++) {
      const p = this.centre(stops[k]);
      const q = this.centre(stops[k + 1]);
      this.ring(p, cs * 0.55, 0xffffff, 240, 0, 0.7);
      this.audio.click();
      this.buzz(DROP.tick);
      const ms = DROP.hop * DROP.quicken ** k;
      await this.tw.run(ms, (t) => {
        const up = Math.sin(Math.PI * t);
        // Squashed as it leaves the cell, stretched at the top of the hop.
        const press = Math.max(0, 1 - t * 5) * 0.2;
        put(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t - up * cs * DROP.height, 1 + 0.12 * up + press, 1 + 0.12 * up - press);
      }, { ease: ease.linear });
    }
    // The landing: the gem bursts into chips of its own colour and the power-up punches in where it was.
    const c = this.centre(e.at);
    const gem = this.sprites.get(e.fromId);
    const tint = GEM_TINT[gem ? this.tex.gems.indexOf(gem.texture) : -1] ?? 0xffffff;
    destroyFx(s);
    destroyFx(glow);
    this.removeSprite(e.fromId);
    const piece = this.addPiece(e.piece, e.at);
    this.flash(c, 1.5, 0xffffff);
    void this.puff(this.tex.rays, c, { from: 0.9, to: 2.4, ms: 420, tint: DROP.tint, alpha: 0.6, hold: 0.3, spin: 1.3, rot: Math.random() * 3 });
    this.ring(c, cs * 1.05, DROP.tint, 360);
    this.shards(c, tint, 5);
    this.particles.emit(this.tex.spark, c.x, c.y, { count: 6, speed: cs * 3.2, life: 0.45, tint: DROP.tint, scale: (cs / 128) * 0.45, add: true, gravity: 0 });
    this.audio.create();
    this.buzz(DROP.buzz);
    void this.tw.run(DROP.pop, (t) => this.setScale(piece, 0.55 + 0.45 * punch(t)), { ease: ease.linear });
  }

  /**
   * End-of-level bonus: one leftover move (the i-th of n, see BONUS for the beats) leaves the moves
   * counter as a shooting star and its gem turns into a power-up where it lands. A gold light
   * gathers under the gem while the star is on its way and the gem rises to meet it; the power-up
   * punches in out of the flash, and its lights (see arm) stay on until it goes off.
   */
  private async animBonus(e: Extract<GameEvent, { type: 'transform' }>, n: number) {
    const i = e.bonus ?? 0;
    let leave = 0;
    for (let k = 0, gap = BONUS.gap; k < i; k++, gap = Math.max(BONUS.floor, gap * BONUS.quicken)) leave += gap;
    await this.tw.wait(leave);
    const cs = this.cs;
    const b = this.centre(e.at);
    const gem = this.sprites.get(e.fromId);
    const tint = GEM_TINT[gem ? this.tex.gems.indexOf(gem.texture) : -1] ?? 0xffffff;
    const from = this.hooks.bonusFrom?.();
    this.hooks.bonusSent?.(i, n);
    const lit = this.arm(e.piece.id, e.at);
    if (from) {
      // A show being hurried along (a tap) keeps some of the blasts' sounds (see animActivate) and leaves out the stars'.
      if (!this.hurried) this.audio.bonusLaunch(i, n);
      await this.flyStar(this.root.toLocal(from), b, i, (t) => {
        // The last stretch: the gem swells and brightens as the star comes in.
        const near = Math.max(0, (t - 0.55) / 0.45);
        lit.level = 0.6 * near;
        if (gem) {
          this.setScale(gem, 1 + 0.14 * near * near);
          gem.tint = mix(0xffffff, BONUS_DIM, this.dimmed * (1 - near));
        }
      });
    }
    lit.level = 1;
    this.removeSprite(e.fromId);
    const s = this.addPiece(e.piece, e.at);
    this.setScale(s, 0.35);
    // The landing: a burst of gold light, a ring, a short turn of rays, and chips of the gem that
    // was there. With several stars about to land it is kept small, so each new power-up can be made out.
    // The burst's bloom is painted, not added like other lights: on top of the pool of gold already
    // under it, added light comes out white. Only the star at its heart is added.
    const crowd = this.starsUp > 3;
    const size = crowd ? 1 : 1.4;
    void this.puff(this.tex.glow, b, { from: size * 0.5, to: size * 1.3, ms: 300, tint: 0xffb832, hold: 0.3, add: false });
    void this.puff(this.tex.spark, b, { from: size * 0.3, to: size * 0.75, ms: 260, tint: 0xffc35a, alpha: 0.85, spin: 1 });
    this.ring(b, cs * (crowd ? 0.8 : 0.95), 0xffd98a, 340);
    if (!crowd) void this.puff(this.tex.rays, b, { from: 0.9, to: 2.5, ms: 420, tint: 0xffc864, alpha: 0.6, hold: 0.3, spin: 1.3, rot: Math.random() * 3 });
    this.shards(b, tint, 3);
    this.particles.emit(this.tex.spark, b.x, b.y, { count: 4, speed: cs * 3.2, life: 0.4, tint: 0xffe9a0, scale: (cs / 128) * 0.42, add: true, gravity: 0 });
    if (!this.hurried) {
      this.audio.bonusLand(i, n);
      this.buzz(8);
    }
    // It punches in by itself: the blast's swell starts while the last one still is (see playBlast).
    this.popping.add(s);
    void this.tw.run(BONUS.pop, (t) => this.setScale(s, (0.35 + 0.65 * punch(t)) * this.swollen()), { ease: ease.linear }).then(() => this.popping.delete(s));
  }

  /**
   * A shooting star from a to b (the board's own coordinates): a turning gold star with a soft bloom
   * and a ribbon of light behind it that follows the bend of its path. It bursts out of the counter,
   * slows as it crosses the sky (where it can be followed), and dives onto its gem; stars leave to
   * alternate sides, so a run of them fans out like a fountain. `step` is called with its progress.
   * Resolves as it lands; the ribbon then runs into the landing by itself.
   */
  private async flyStar(a: { x: number; y: number }, b: { x: number; y: number }, i: number, step: (t: number) => void) {
    const cs = this.cs;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const far = Math.hypot(dx, dy) || 1;
    const side = (i % 2 ? 1 : -1) * (0.55 + Math.random() * 0.45);
    const bow = Math.min(cs * 2.4, far * 0.4) * side;
    const W = this.board.w * cs;
    // The path bends through a point pushed out sideways from the straight line; kept over the board, and below the counter.
    const ctrl = {
      x: Math.max(cs * 0.2, Math.min(W - cs * 0.2, a.x + dx * 0.45 - (dy / far) * bow)),
      y: Math.max(a.y + cs * 0.5, a.y + dy * 0.45 + (dx / far) * bow),
    };
    /** Where it is at time t (written into `spot`, which every call shares): quick out, slow across, quick in. */
    const spot = { x: a.x, y: a.y };
    const at = (t: number) => {
      const c = Math.max(0, Math.min(1, t));
      const p = c + (0.5 * Math.sin(2 * Math.PI * c)) / (2 * Math.PI);
      const u = 1 - p;
      spot.x = u * u * a.x + 2 * u * p * ctrl.x + p * p * b.x;
      spot.y = u * u * a.y + 2 * u * p * ctrl.y + p * p * b.y;
      return spot;
    };

    // The ribbon is the comet streak laid along the last stretch of the path (its bright end at the star).
    const thick = (cs * 0.6) / this.tex.streak.height;
    const pts = Array.from({ length: 9 }, () => new Point(a.x / thick, a.y / thick));
    const ribbon = new MeshRope({ texture: this.tex.streak, points: pts });
    ribbon.scale.set(thick);
    ribbon.blendMode = 'add';
    ribbon.tint = 0xffc94f;
    const span = BONUS.tail / BONUS.fly;
    const lay = (t: number) => {
      for (let j = 0; j < pts.length; j++) {
        const q = at(t + span * (0.13 - 1.13 * (1 - j / (pts.length - 1))));
        pts[j].set(q.x / thick, q.y / thick);
      }
    };
    const bloom = new Sprite(this.tex.glow);
    bloom.anchor.set(0.5);
    bloom.blendMode = 'add';
    bloom.tint = 0xffb938;
    const star = new Sprite(this.tex.spark);
    star.anchor.set(0.5);
    // Additive like its ribbon and bloom, so a sky full of stars is still drawn in one go.
    star.blendMode = 'add';
    const size = (cs * 0.95) / star.texture.width;
    this.fxLayer.addChild(ribbon, bloom, star);
    // The counter flares as the star leaves it (the counter itself is on the page, over this light).
    void this.puff(this.tex.glow, a, { from: 2.2, to: 3.6, ms: 300, tint: 0xffd76b, alpha: 0.5 });

    let shedX = a.x;
    let shedY = a.y;
    this.starsUp++;
    await this.tw.run(BONUS.fly, (t) => {
      lay(t);
      const p = at(t);
      const k = 0.7 + 0.5 * Math.sin(Math.PI * t); // nearer the eye in mid-flight
      star.position.set(p.x, p.y);
      star.scale.set(size * k);
      star.rotation = t * 6 * Math.sign(side);
      bloom.position.set(p.x, p.y);
      bloom.scale.set(((cs * 1.7) / bloom.texture.width) * k);
      bloom.alpha = 0.75;
      if (Math.hypot(p.x - shedX, p.y - shedY) > cs * 0.7) {
        shedX = p.x;
        shedY = p.y;
        this.particles.emit(this.tex.glint, p.x, p.y, { count: 1, speed: cs * 0.5, life: 0.45, tint: 0xffe9a0, scale: (cs / 64) * 0.36, add: true, gravity: cs * 1.5, spin: 3, radius: cs * 0.12 });
      }
      step(t);
    }, { ease: ease.linear });
    this.starsUp--;
    star.destroy();
    bloom.destroy();
    void this.tw.run(BONUS.tail * 0.7, (t) => {
      lay(1 + span * t);
      ribbon.alpha = 1 - t;
    }, { ease: ease.linear }).then(() => destroyFx(ribbon));
  }

  /** A power-up goes off. `from` is the size it bursts from: in the end-of-level blast it has swelled already. */
  private async animActivate(e: Extract<GameEvent, { type: 'activate' }>, from = 1) {
    const at = this.centre(e.at);
    const s = this.sprites.get(e.id);
    if (s) {
      this.fxLayer.addChild(s);
      void this.tw.run(160, (t) => {
        this.setScale(s, from + t * 0.5);
        s.alpha = 1 - t;
      }).then(() => this.removeSprite(e.id));
    }
    this.disarm(e.id);
    const cs = this.cs;
    // An end-of-level show hurried along sets its blasts off in a
    // rush: only one in 60 ms sounds and buzzes, or together they would be one loud crack.
    const loud = !this.hurried || this.time - this.blastAt >= 60;
    if (loud) this.blastAt = this.time;
    switch (e.effect) {
      case 'rocketH':
      case 'rocketV':
      case 'cross':
      case 'wideCross': {
        if (loud) this.audio.rocket();
        this.shake(cs * 0.12);
        if (loud) this.buzz(15);
        this.flash(at, 2.4, 0xfff1c1);
        void this.puff(this.tex.rays, at, { from: 1, to: 3.2, ms: 320, tint: 0xffd98a, alpha: 0.9, spin: 0.7, rot: Math.random() * 3 });
        const flights: { horizontal: boolean; sign: number; offset: number }[] = [];
        const offs = e.effect === 'wideCross' ? [-1, 0, 1] : [0];
        for (const offset of offs) {
          for (const sign of [-1, 1]) {
            if (e.effect !== 'rocketV') flights.push({ horizontal: true, sign, offset });
            if (e.effect !== 'rocketH') flights.push({ horizontal: false, sign, offset });
          }
        }
        const span = Math.max(this.board.w, this.board.h) + 1;
        // Three lanes abreast overlap, so each is lit less.
        const lit = e.effect === 'wideCross' ? 0.5 : 0.8;
        // A crowd of rockets (a cross, or several going off together) sheds half the sparks each.
        const crowd = this.rockets + flights.length > 2;
        this.rockets += flights.length;
        await Promise.all(flights.map((f) => this.flyRocket(e.at, f, span, lit, crowd)));
        this.rockets -= flights.length;
        return;
      }
      case 'bomb':
      case 'bigBomb': {
        const big = e.effect === 'bigBomb';
        if (loud) this.audio.bomb();
        this.shake(cs * (big ? 0.5 : 0.32));
        if (loud) this.buzz(big ? 60 : 35);
        // One warm bloom no wider than the blast, turning rays and a shockwave, then embers, chips and
        // smoke. Kept to these few layers so the board stays readable (and a phone stays smooth).
        const reach = big ? 3.8 : 2.8;
        void this.puff(this.tex.glow, at, { from: 1.5, to: reach * 2, ms: 400, tint: 0xffc887, alpha: 0.6, hold: 0.25 });
        void this.puff(this.tex.rays, at, { from: 1.5, to: reach * 2, ms: 440, tint: 0xfff1c1, alpha: 0.65, hold: 0.25, spin: 0.9, rot: Math.random() * 3 });
        this.ring(at, reach * cs, 0xffe2a0);
        this.particles.emit(this.tex.spark, at.x, at.y, { count: big ? 30 : 20, speed: cs * 9, life: 0.6, tint: 0xffb347, scale: (cs / 128) * 0.7, add: true, gravity: 0, drag: 0.8 });
        this.particles.emit(this.tex.glow, at.x, at.y, { count: big ? 26 : 18, speed: cs * 10, life: 0.75, tint: 0xffc24a, scale: (cs / 128) * 0.3, add: true, gravity: cs * 12, drag: 0.82, spin: 0 });
        this.particles.emit(this.tex.shard, at.x, at.y, { count: big ? 16 : 11, speed: cs * 10, life: 0.8, tint: 0xffd27a, scale: (cs / 64) * 0.32, endScale: (cs / 64) * 0.12, gravity: cs * 24, drag: 0.84 });
        // Smoke curls up once the light has gone.
        void this.tw.wait(200).then(() =>
          this.particles.emit(this.tex.glow, at.x, at.y, { count: big ? 9 : 6, speed: cs * 2, life: 0.8, tint: 0x4a3a9a, alpha: 0.3, scale: (cs / 128) * 1.1, endScale: (cs / 128) * 2.2, gravity: -cs * 1.5, spin: 0, radius: cs * reach * 0.5 }),
        );
        await this.tw.wait(UNIT * 3);
        return;
      }
      case 'propeller': {
        if (loud) this.audio.propeller();
        this.flash(at, 1.8, 0x9ffcf0);
        this.ring(at, cs * 0.9, 0x9ffcf0, 320);
        // They take off and fly on their own; the board carries on underneath until each one lands.
        (e.targets ?? []).forEach((t, i) => this.launchPropeller(e.at, t, i, e.keys?.[i] ?? `${e.id}:${i}`));
        await this.tw.wait(UNIT * 3);
        return;
      }
      case 'orb':
      case 'superOrb': {
        if (loud) this.audio.orb();
        this.flash(at, 3, 0xffffff);
        if (loud) this.buzz(25);
        if (e.effect === 'superOrb') {
          this.shake(cs * 0.6);
          const far = Math.max(this.board.w, this.board.h);
          this.ring(at, cs * far, 0xffffff);
          this.ring(at, cs * far * 0.8, 0xc9a8ff, 520, 90);
          void this.puff(this.tex.rays, at, { from: 2, to: far * 2.2, ms: 620, tint: 0xf0e4ff, hold: 0.4, spin: 1.2 });
          void this.puff(this.tex.glow, at, { from: 14, to: 16, ms: 300, tint: 0xe9dcff, alpha: 0.55 });
          await this.tw.wait(UNIT * 6);
          return;
        }
        const tint = e.color !== undefined && e.color >= 0 ? GEM_TINT[e.color] : 0xffffff;
        void this.puff(this.tex.rays, at, { from: 1, to: 3.6, ms: 460, tint: mix(tint, 0xffffff, 0.4), hold: 0.3, spin: 1.6 });
        this.ring(at, cs * 1.5, tint, 420);
        await Promise.all(e.cells.map((c, i) => this.beam(at, this.centre(c), (2 + i * 0.35) * UNIT, tint)));
        return;
      }
    }
  }

  /**
   * One rocket's flight along a lane. It keeps the pace the hits are timed to (a cell per UNIT, for
   * `span` cells), but everything it draws ends at the board's edge, the lane's last cell that way:
   * the rocket fades out as its nose gets there, its tail is drawn only up to the edge and shrinks
   * into it, and the light left on the lane stops there and is gone a quarter of a second later.
   * (Clipped by hand, not with a mask: a mask per rocket costs a draw-call break each.)
   */
  private async flyRocket(from: Pos, f: { horizontal: boolean; sign: number; offset: number }, span: number, lit = 0.8, crowd = false) {
    const cs = this.cs;
    const B = this.board;
    const { horizontal, sign, offset } = f;
    const cell = horizontal ? { x: from.x, y: from.y + offset } : { x: from.x + offset, y: from.y };
    // The lane's playable stretch, in cells along the flight; a lane off the board shows nothing.
    const along = horizontal ? cell.x : cell.y;
    const playable = (i: number) => (horizontal ? B.playable(i, cell.y) : B.playable(cell.x, i));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < (horizontal ? B.w : B.h); i++) {
      if (!playable(i)) continue;
      lo = Math.min(lo, i);
      hi = Math.max(hi, i);
    }
    if (hi < lo || along < lo || along > hi) return this.tw.wait(span * UNIT);
    const start = this.centre(cell);
    // How far the rocket's middle travels before it meets the edge.
    const reach = (sign > 0 ? hi + 0.5 - along : along + 0.5 - lo) * cs;
    const at = (d: number) => ({ x: start.x + (horizontal ? sign * d : 0), y: start.y + (horizontal ? 0 : sign * d) });

    const r = new Sprite(this.tex.rocket);
    r.anchor.set(0.5);
    r.rotation = horizontal ? (sign > 0 ? 0 : Math.PI) : sign > 0 ? Math.PI / 2 : -Math.PI / 2;
    r.scale.set((cs * 0.8) / r.texture.width);
    r.position.set(start.x, start.y);
    // A comet tail streams behind it (anchored at its bright head), and the lane it has crossed stays lit for a moment.
    const tail = new Sprite(this.tex.streak);
    tail.anchor.set(1, 0.5);
    tail.blendMode = 'add';
    tail.tint = 0xffc46b;
    tail.rotation = r.rotation;
    const glow = new Sprite(this.tex.glow);
    glow.anchor.set(0.5);
    glow.blendMode = 'add';
    glow.tint = 0xffe2a0;
    glow.rotation = r.rotation;
    glow.alpha = lit;
    this.fxLayer.addChild(glow, tail, r);
    const dist = span * cs;
    /** The lane's light dies away over this much flight (250 ms' worth) once the rocket is out. */
    const fade = (250 / UNIT) * cs;
    const dim = (k: number) => {
      glow.alpha = lit * (1 - k);
      glow.scale.y = ((cs * 0.62) / glow.texture.height) * (1 - k * 0.6);
    };
    const every = cs * (crowd ? 0.6 : 0.3);
    /** From the rocket's middle to its nose: it has faded out by the time the nose is at the edge. */
    const nose = cs * 0.4;
    let last = 0;
    let out = false;
    await this.tw.run(span * UNIT, (t) => {
      const d = dist * t;
      if (d < reach - nose) {
        const p = at(d);
        r.position.set(p.x, p.y);
        r.alpha = Math.min(1, (reach - nose - d) / nose);
        if (d - last > every) {
          last = d;
          this.particles.emit(this.tex.spark, p.x, p.y, { count: 2, speed: cs * 1.6, life: 0.4, tint: 0xffd36b, scale: (cs / 128) * 0.5, add: true, gravity: 0 });
          if (!crowd) this.particles.emit(this.tex.glow, p.x, p.y, { count: 1, speed: cs * 2.2, life: 0.5, tint: 0xff9a5c, scale: (cs / 128) * 0.24, add: true, gravity: cs * 9, spin: 0 });
        }
      } else if (!out) {
        // Gone under the frame: a small flare inside the edge, and sparks sprayed back into the board.
        out = true;
        r.visible = false;
        const e = at(reach - cs * 0.5);
        const back = horizontal ? (sign > 0 ? Math.PI : 0) : sign > 0 ? -Math.PI / 2 : Math.PI / 2;
        void this.puff(this.tex.glow, e, { from: 0.4, to: 0.95, ms: 200, tint: 0xffe2a0, alpha: 0.7 });
        this.particles.emit(this.tex.spark, e.x, e.y, { count: crowd ? 2 : 4, speed: cs * 2.6, life: 0.3, tint: 0xffe2a0, scale: (cs / 128) * 0.45, add: true, gravity: 0, angle: back, spread: 1.6, drag: 0.78 });
      }
      // The tail runs from behind the rocket up to its head, or up to the edge once the head is past it.
      const length = Math.min(d + cs * 0.6, cs * 3.4);
      const head = d + length * 0.14;
      const shown = Math.min(head, reach) - (head - length);
      tail.visible = shown > 1;
      if (tail.visible) {
        const h = at(Math.min(head, reach));
        tail.position.set(h.x, h.y);
        tail.scale.set(shown / tail.texture.width, (cs * 0.95) / tail.texture.height);
      }
      // The lit lane grows with the flight and stops with the board.
      const litTo = Math.min(d, reach);
      const mid = at(litTo / 2);
      glow.position.set(mid.x, mid.y);
      glow.scale.x = (litTo * 1.08) / glow.texture.width;
      dim(Math.min(1, Math.max(0, d - reach) / fade));
    }, { ease: ease.linear });
    r.destroy();
    tail.destroy();
    // Whatever light is left goes on its own time; the turn doesn't wait for it.
    const k0 = Math.min(1, Math.max(0, dist - reach) / fade);
    if (k0 >= 1) return glow.destroy();
    void this.tw.run(250 * (1 - k0), (t) => dim(k0 + (1 - k0) * t), { ease: ease.linear }).then(() => glow.destroy());
  }

  /** Propellers in the air, by the engine's landing key. */
  private flights = new Map<string, { dest: Pos; arrived: Promise<void>; land: (at: Pos) => Promise<void> }>();

  /**
   * Like the reference game (measured frame by frame): lift off spinning (PROPELLER.lift), then fly a
   * curve that swings out and turns down into the target, speeding up all the way (PROPELLER.fly), then
   * circle above it until the engine says it lands (the board may still be cascading below).
   */
  private launchPropeller(from: Pos, to: Pos, i: number, key: string) {
    const cs = this.cs;
    const a = this.centre(from);
    const p = new Sprite(this.tex.propeller);
    p.anchor.set(0.5);
    const base = (cs * 0.9) / p.texture.width;
    p.scale.set(base);
    p.position.set(a.x, a.y);
    this.fxLayer.addChild(p);
    const flight = { dest: to, arrived: Promise.resolve(), land: async (_at: Pos) => {} };
    // Where it circles while it waits to land: just above and beside its target.
    const perch = (q: Pos) => {
      const b = this.centre(q);
      return { x: b.x + cs * 0.12, y: b.y - cs * 0.15 };
    };
    // (The end-of-level show's are quicker; one launched in it keeps that pace to its landing.)
    const time = this.inShow ? SHOW_PROPELLER : PROPELLER;
    const rise = cs * (PROPELLER.rise + i * 0.15);
    const swing = cs * (PROPELLER.swing + i * 0.25);
    flight.arrived = (async () => {
      // Lift-off: up off the board, slowing.
      await this.tw.run(time.lift, (t) => {
        p.rotation = t * 9;
        p.scale.set(base * (1 + ease.outBack(t) * 0.4));
        p.y = a.y - ease.outQuad(t) * rise;
      }, { ease: ease.linear });
      const sy = a.y - rise;
      // The flight: a curve that sets off sideways (or up), level with the start or above the target,
      // and turns down into the target, speeding up all the way. It ends where the circling starts.
      const e = perch(flight.dest);
      const cy = Math.min(sy, e.y) - swing;
      const at = (k: number) => {
        const j = 1 - k;
        return { x: j * j * a.x + 2 * j * k * e.x + k * k * e.x, y: j * j * sy + 2 * j * k * cy + k * k * e.y };
      };
      // Distance along the curve, so the speed is the one asked for (a curve's own parameter isn't).
      const N = 32;
      const along = [0];
      for (let n = 1, q = at(0); n <= N; n++) {
        const r = at(n / N);
        along.push(along[n - 1] + Math.hypot(r.x - q.x, r.y - q.y));
        q = r;
      }
      let n = 1; // only ever moves on: the flight never goes back
      await this.tw.run(time.fly, (t) => {
        const d = (PROPELLER.drift * t + (1 - PROPELLER.drift) * t * t) * along[N];
        while (n < N && along[n] < d) n++;
        const f = along[n] > along[n - 1] ? (d - along[n - 1]) / (along[n] - along[n - 1]) : 1;
        const r = at((n - 1 + f) / N);
        p.position.set(r.x, r.y);
        p.rotation = 9 + t * 26;
        p.scale.set(base * (1.4 - t * 0.4));
        if (Math.random() < 0.7) this.particles.emit(this.tex.glint, p.x, p.y, { count: 1, speed: cs * 0.6, life: 0.42, tint: 0xa8fff2, scale: (cs / 64) * 0.4, add: true, gravity: 0, spin: 3, radius: cs * 0.2 });
        if (Math.random() < 0.5) this.particles.emit(this.tex.glow, p.x, p.y, { count: 1, speed: cs * 0.3, life: 0.4, tint: 0x4fe8d8, alpha: 0.6, scale: (cs / 128) * 0.7, add: true, gravity: 0, spin: 0 });
      }, { ease: ease.linear });
    })();
    // Circle over the target until the landing comes.
    let waiting = true;
    void flight.arrived.then(async () => {
      let k = 0;
      while (waiting) {
        const c = perch(flight.dest);
        await this.tw.run(120, (t) => {
          if (!waiting) return; // landing (or landed) while this turn of the circle was still playing
          const ang = (k + t) * 1.2;
          p.position.set(c.x + (Math.cos(ang) - 1) * cs * 0.12, c.y + Math.sin(ang) * cs * 0.08);
          p.rotation += 0.35;
        }, { ease: ease.linear });
        k++;
      }
    });
    flight.land = async (at: Pos) => {
      await flight.arrived;
      waiting = false;
      const b = this.centre(at);
      // Its target was cleared while it flew (the rules picked another): it hops over to the new one.
      if (!samePos(at, flight.dest)) {
        flight.dest = at;
        const x0 = p.x;
        const y0 = p.y;
        const e = perch(at);
        const ms = Math.min(time.hopMax, time.hop * (1 + Math.hypot(e.x - x0, e.y - y0) / cs / 4));
        await this.tw.run(ms, (t) => {
          p.position.set(x0 + (e.x - x0) * t, y0 + (e.y - y0) * t - Math.sin(t * Math.PI) * cs * 0.3);
          p.rotation += 0.35;
        }, { ease: ease.inOutQuad });
      }
      const y0 = p.y;
      const x0 = p.x;
      await this.tw.run(LAND_DIVE, (t) => {
        p.position.set(x0 + (b.x - x0) * t, y0 + (b.y - y0) * t);
        p.scale.set(base * (1 + t * 0.3));
      }, { ease: ease.inQuad });
      this.flash(b, 1.9, 0x9ffcf0);
      this.ring(b, cs * 0.95, 0xdffffa, 320);
      this.shards(b, 0x7ff3e1, 4);
      p.destroy();
    };
    this.flights.set(key, flight);
  }

  private async landPropeller(key: string, at: Pos) {
    const f = this.flights.get(key);
    this.flights.delete(key);
    if (f) await f.land(at);
  }

  private async beam(from: { x: number; y: number }, to: { x: number; y: number }, delay: number, tint: number) {
    await this.tw.wait(delay);
    const g = new Graphics();
    const steps = 6;
    const pts: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const j = i === 0 || i === steps ? 0 : (Math.random() - 0.5) * this.cs * 0.5;
      const nx = -(to.y - from.y);
      const ny = to.x - from.x;
      const len = Math.hypot(nx, ny) || 1;
      pts.push(from.x + (to.x - from.x) * t + (nx / len) * j, from.y + (to.y - from.y) * t + (ny / len) * j);
    }
    g.poly(pts, false).stroke({ width: this.cs * 0.34, color: tint, alpha: 0.28, join: 'round' });
    g.poly(pts, false).stroke({ width: this.cs * 0.16, color: tint, alpha: 0.85, join: 'round' });
    g.poly(pts, false).stroke({ width: this.cs * 0.06, color: 0xffffff, alpha: 1, join: 'round' });
    g.blendMode = 'add';
    this.fxLayer.addChild(g);
    // The bolt lands in a flare on its target.
    void this.puff(this.tex.glow, to, { from: 0.7, to: 2, ms: 260, tint });
    void this.puff(this.tex.glint, to, { from: 0.4, to: 1.3, ms: 240, spin: 1.2 });
    await this.tw.run(220, (t) => (g.alpha = 1 - t));
    g.destroy();
  }

  /** Crates from the other player (Race) thump down from above onto the gems they replace. */
  private async animGarbage(cells: Pos[], ids: number[]) {
    this.audio.crate(false);
    this.shake(this.cs * 0.2);
    this.buzz(30);
    await Promise.all(
      cells.map((at, i) => {
        const k = key(at, this.board.w);
        this.syncCrate(k, 1, at);
        const crate = this.crates.get(k)!;
        const end = this.centre(at);
        const gem = this.sprites.get(ids[i]);
        return this.tw.run(
          360,
          (t) => {
            crate.y = end.y - (1 - t) * this.cs * (at.y + 2);
            crate.alpha = Math.min(1, t * 3);
            if (t >= 1) {
              if (gem) this.removeSprite(ids[i]);
              this.particles.emit(this.tex.dot, end.x, end.y, { count: 6, speed: this.cs * 4, life: 0.4, tint: 0xb07a3f, scale: this.cs / 130, gravity: this.cs * 18 });
            }
          },
          { ease: ease.outBounce, delay: i * 60 },
        );
      }),
    );
  }

  private async animCrate(at: Pos, hp: number, delay: number) {
    if (delay) await this.tw.wait(delay * UNIT);
    const k = key(at, this.board.w);
    const s = this.crates.get(k);
    if (!s) return;
    const c = this.centre(at);
    this.audio.crate(hp === 0);
    // Splinters and sawdust; the last hit throws the planks themselves.
    const cs = this.cs;
    this.particles.emit(this.tex.dot, c.x, c.y, { count: hp === 0 ? 8 : 4, speed: cs * 5, life: 0.6, tint: 0xb07a3f, scale: cs / 130, gravity: cs * 20 });
    this.particles.emit(this.tex.plank, c.x, c.y, { count: hp === 0 ? 7 : 3, speed: cs * 5.5, life: 0.75, scale: (cs / 64) * 0.74, endScale: (cs / 64) * 0.4, gravity: cs * 26, drag: 0.86, spin: 16, radius: cs * 0.2 });
    this.particles.emit(this.tex.glow, c.x, c.y, { count: hp === 0 ? 5 : 2, speed: cs * 1.6, life: 0.55, tint: 0xe2c49a, alpha: 0.5, scale: (cs / 128) * 0.7, endScale: (cs / 128) * 1.5, gravity: -cs, spin: 0, radius: cs * 0.25 });
    if (hp === 0) {
      void this.puff(this.tex.glow, c, { from: 0.9, to: 1.9, ms: 240, tint: 0xffe2b0, alpha: 0.9 });
      this.ring(c, cs * 0.75, 0xffe9c4, 300);
      this.crates.delete(k);
      this.collect({ type: 'crate' }, c);
      void this.tw.run(160, (t) => {
        s.alpha = 1 - t;
        s.scale.set(this.crateScale(s) * (1 + t * 0.3));
      }).then(() => s.destroy());
      return;
    }
    s.texture = this.tex.crateCracked;
    void this.tw.run(180, (t) => (s.rotation = Math.sin(t * Math.PI * 4) * 0.12 * (1 - t)));
  }

  /**
   * An ember is put out: its light blinks cold, a ring and a head of steam come off it (pale and
   * blue-white, against all the orange), its last sparks are thrown up and fall, and it leaves for its
   * counter at once, as a crate does. Nothing here is waited for; the steam hangs about 0.8 s.
   */
  private async animEmberOut(at: Pos, delay: number) {
    if (delay) await this.tw.wait(delay * UNIT);
    const k = key(at, this.board.w);
    const s = this.crates.get(k);
    const c = this.centre(at);
    const cs = this.cs;
    const unit = cs / 128;
    // The hiss, and the coal giving way under it.
    this.audio.hiss();
    // The quench: a hard pale blink, a short warm afterglow dying under it, and a ring of vapour.
    void this.puff(this.tex.glow, c, { from: 1.0, to: 1.45, ms: 120, tint: 0xeaf4ff, alpha: 0.9 });
    void this.puff(this.tex.glow, c, { from: 1.5, to: 0.9, ms: 240, tint: 0xff7a2a, alpha: 0.55, layer: this.underLayer });
    this.ring(c, cs * 0.8, 0xdcebff, 300, 0, 0.75);
    // Steam: a quick jet straight up out of the coal, then slower clouds that swell as they rise and thin.
    const up = -Math.PI / 2;
    this.particles.emit(this.tex.glow, c.x, c.y - cs * 0.1, { count: 4, angle: up, spread: 0.7, speed: cs * 4.2, life: 0.42, tint: 0xf2f8ff, alpha: 0.7, scale: unit * 0.4, endScale: unit * 0.95, gravity: -cs * 2, drag: 0.9, spin: 0, radius: cs * 0.12, free: true });
    this.particles.emit(this.tex.glow, c.x, c.y, { count: 6, angle: up, spread: 1.5, speed: cs * 1.5, life: 0.8, tint: 0xdce8f8, alpha: 0.55, scale: unit * 0.7, endScale: unit * 1.9, gravity: -cs * 2.6, drag: 0.94, spin: 0, radius: cs * 0.28, free: true });
    // Its last sparks jump and fall back, going out; and grey ash drops from it.
    this.particles.emit(this.tex.dot, c.x, c.y, { count: 7, angle: up, spread: 2.6, speed: cs * 5, life: 0.5, tint: 0xffb44a, scale: cs / 170, endScale: cs / 520, add: true, gravity: cs * 20, drag: 0.9, radius: cs * 0.2 });
    this.particles.emit(this.tex.dot, c.x, c.y + cs * 0.1, { count: 4, speed: cs * 2.2, life: 0.5, tint: 0x4a3a44, scale: cs / 150, gravity: cs * 18, radius: cs * 0.3 });
    if (!s) return;
    this.crates.delete(k);
    this.collect({ type: 'ember' }, c);
    // The coal itself goes dark and is gone under the piece that flies off, before the steam has left the cell.
    void this.tw
      .run(150, (t) => {
        s.tint = mix(0xffffff, 0x4a5068, t);
        s.alpha = 1 - t;
      }, { ease: ease.linear })
      .then(() => s.destroy());
  }

  /**
   * An ember spreads, in three beats of 130, 130 and 140 ms (400 ms in all): it flares and a spark leaps
   * from it in a low arc to the gem beside it; the gem catches (it flashes, shudders and chars as
   * flames go up from it); and the new ember bursts out where the gem was, with a ring, sparks, a
   * small jolt of the board, and its counter going up.
   */
  private async animSpread(from: Pos, at: Pos, id: number) {
    // The level may be left while this plays: after each wait, stop if another board is up.
    const board = this.board;
    const a = this.centre(from);
    const b = this.centre(at);
    const cs = this.cs;
    const unit = cs / 128;
    const up = -Math.PI / 2;
    // 1. The flare, and the spark's leap.
    this.audio.spread(0);
    void this.puff(this.tex.glow, a, { from: 1.1, to: 2.0, ms: 220, tint: 0xff8a2a, alpha: 0.85 });
    const src = this.crates.get(key(from, this.board.w));
    if (src) {
      const size = this.crateScale(src);
      void this.tw.run(200, (t) => !src.destroyed && src.scale.set(size * (1 + 0.16 * Math.sin(t * Math.PI))), { ease: ease.linear });
    }
    const spark = new Sprite(this.tex.glint);
    spark.anchor.set(0.5);
    spark.blendMode = 'add';
    spark.tint = 0xffc45a;
    this.fxLayer.addChild(spark);
    const nx = (b.x - a.x) / cs;
    const ny = (b.y - a.y) / cs;
    await this.tw.run(130, (t) => {
      // A hop: it bows up (or sideways, on its way up or down) from the straight line between them.
      const bow = Math.sin(t * Math.PI) * cs * 0.34;
      spark.position.set(a.x + (b.x - a.x) * t + ny * bow, a.y + (b.y - a.y) * t - Math.abs(nx) * bow);
      spark.scale.set((cs * (0.55 + 0.35 * Math.sin(t * Math.PI))) / spark.texture.width);
      spark.rotation = t * 5;
      this.particles.emit(this.tex.glow, spark.x, spark.y, { count: 1, speed: cs * 0.3, life: 0.26, tint: 0xff6a1a, alpha: 0.8, scale: unit * 0.5, endScale: unit * 0.12, add: true, gravity: 0, spin: 0 });
    }, { ease: ease.inOutQuad });
    spark.destroy();
    if (this.board !== board) return;
    // 2. The gem catches.
    this.audio.spread(1);
    this.buzz(18);
    void this.puff(this.tex.glow, b, { from: 0.8, to: 1.7, ms: 200, tint: 0xff8a2a, alpha: 0.95 });
    void this.puff(this.tex.spark, b, { from: 0.4, to: 1.0, ms: 180, tint: 0xffb44a, spin: 0.8 });
    this.particles.emit(this.tex.glow, b.x, b.y + cs * 0.1, { count: 5, angle: up, spread: 0.9, speed: cs * 2.6, life: 0.36, tint: 0xff6a1a, alpha: 0.85, scale: unit * 0.55, endScale: unit * 0.15, add: true, gravity: -cs * 5, spin: 0, radius: cs * 0.28 });
    const gem = this.sprites.get(id);
    const gx = gem?.x ?? b.x;
    await this.tw.run(130, (t) => {
      if (!gem || gem.destroyed) return;
      gem.tint = t < 0.4 ? mix(0xffffff, 0xff8a3a, t / 0.4) : mix(0xff8a3a, 0x3a1612, (t - 0.4) / 0.6);
      gem.x = gx + Math.sin(t * Math.PI * 5) * cs * 0.045 * (1 - t);
      this.setScale(gem, 1 - 0.14 * t);
    }, { ease: ease.linear });
    if (this.board !== board) return;
    // 3. The new ember.
    this.removeSprite(id);
    const k = key(at, this.board.w);
    this.syncCrate(k, 1, at, true);
    const s = this.crates.get(k)!;
    const size = this.crateScale(s);
    s.scale.set(size * 0.6);
    this.audio.spread(2);
    this.hooks.goalGrew?.({ type: 'ember' });
    this.shake(cs * 0.09);
    this.ring(b, cs * 0.85, 0xff8a3a, 300);
    void this.puff(this.tex.glow, b, { from: 1.0, to: 2.2, ms: 320, tint: 0xff5a14, alpha: 0.8 });
    this.particles.emit(this.tex.dot, b.x, b.y, { count: 9, angle: up, spread: 3.4, speed: cs * 4.6, life: 0.5, tint: 0xffb44a, scale: cs / 160, endScale: cs / 520, add: true, gravity: cs * 12, drag: 0.9, radius: cs * 0.2 });
    this.particles.emit(this.tex.glow, b.x, b.y, { count: 2, angle: up, spread: 1, speed: cs * 1.2, life: 0.55, tint: 0x5a3a4a, alpha: 0.4, scale: unit * 0.6, endScale: unit * 1.5, gravity: -cs * 2, spin: 0, radius: cs * 0.2 });
    await this.tw.run(140, (t) => s.scale.set(size * (0.6 + 0.4 * t)), { ease: ease.outBack });
  }

  /**
   * A frozen gem's frost shatters: the shell jolts outward and is gone almost at once, its pieces fly
   * from the rim (not from the middle, where the gem still sits), and a cold breath is left behind.
   */
  private async animFrost(at: Pos, delay: number) {
    if (delay) await this.tw.wait(delay * UNIT);
    const k = key(at, this.board.w);
    const s = this.frosts.get(k);
    const c = this.centre(at);
    this.audio.ice();
    const cs = this.cs;
    const unit = cs / 64;
    // The crack: a hard white blink on the shell, then the cold bloom and its ring.
    void this.puff(this.tex.glow, c, { from: 1.0, to: 1.3, ms: 110, alpha: 0.85 });
    void this.puff(this.tex.glow, c, { from: 0.8, to: 1.8, ms: 260, tint: 0xbfe6ff, alpha: 0.7 });
    this.ring(c, cs * 0.78, 0xe6f8ff, 260);
    // Six chunks of the shell (fx-frost is coloured already, so untinted), each thrown outward from
    // its own place on the rim, tumbling and falling; the top ones lob up before they drop.
    const turn = Math.random() * Math.PI * 2;
    for (let i = 0; i < 6; i++) {
      const a = turn + (i / 6) * Math.PI * 2;
      const x = c.x + Math.cos(a) * cs * 0.3;
      const y = c.y + Math.sin(a) * cs * 0.3;
      this.particles.emit(this.tex.frostFx, x, y, { count: 1, angle: a - 0.25 * Math.cos(a), spread: 0.7, speed: cs * 5.6, life: 0.62, scale: unit * (i % 2 ? 0.44 : 0.64), endScale: unit * 0.22, gravity: cs * 30, drag: 0.84, spin: 18 });
    }
    // Ice dust and a few glints off the break.
    this.particles.emit(this.tex.dot, c.x, c.y, { count: 5, speed: cs * 5, life: 0.45, tint: 0xeaf8ff, scale: cs / 150, gravity: cs * 16, radius: cs * 0.3 });
    this.particles.emit(this.tex.glint, c.x, c.y, { count: 3, speed: cs * 3.4, life: 0.5, tint: 0xe6f8ff, scale: unit * 0.5, add: true, gravity: 0, spin: 4, radius: cs * 0.25 });
    // The cold it leaves: two pale wisps that rise and thin out.
    this.particles.emit(this.tex.glow, c.x, c.y, { count: 2, speed: cs * 1.2, life: 0.6, tint: 0xcfeeff, alpha: 0.4, scale: (cs / 128) * 0.7, endScale: (cs / 128) * 1.5, gravity: -cs * 1.2, spin: 0, radius: cs * 0.25 });
    if (!s) return;
    this.frosts.delete(k);
    this.collect({ type: 'frost' }, c);
    // The shell itself springs a little wide and is gone before its pieces have left the cell.
    const size = cs / s.texture.width;
    void this.tw
      .run(130, (t) => {
        s.scale.set(size * (1 + 0.2 * t));
        s.alpha = t < 0.3 ? 1 : 1 - (t - 0.3) / 0.7;
      }, { ease: ease.outCubic })
      .then(() => s.destroy());
  }

  /**
   * A moon reached the bottom: moonlight wells up under it (a silver bloom, slow rays, a silver ripple
   * and a wider gold one), it swells for a beat, and leaves for its goal counter with motes of light
   * rising where it was.
   */
  private async animMoon(id: number, at: Pos) {
    const s = this.sprites.get(id);
    const c = this.centre(at);
    const cs = this.cs;
    this.audio.star(2);
    void this.puff(this.tex.glow, c, { from: 1, to: 2.7, ms: 560, tint: 0xbcd2ff, alpha: 0.8, hold: 0.3 });
    void this.puff(this.tex.rays, c, { from: 1, to: 2.3, ms: 640, tint: 0xeef3ff, alpha: 0.42, hold: 0.3, spin: 0.6 });
    this.ring(c, cs * 0.78, 0xeaf1ff, 360);
    this.ring(c, cs * 1.3, 0xffdf8a, 540, 120, 0.75);
    if (s) {
      // It swells with its own light, on top of its neighbours, before it goes.
      this.fxLayer.addChild(s);
      const k = s.scale.x;
      await this.tw.run(190, (t) => s.scale.set(k * (1 + 0.2 * Math.sin(t * Math.PI))), { ease: ease.outQuad });
      if (s.destroyed || this.sprites.get(id) !== s) return; // the board was dropped meanwhile
    }
    // Motes drift up out of the glow: silver, and a few of the cradle's gold.
    this.particles.emit(this.tex.glint, c.x, c.y, { count: 6, speed: cs * 1.5, life: 0.75, tint: 0xf1f6ff, scale: (cs / 64) * 0.42, add: true, gravity: -cs * 5, spin: 3, radius: cs * 0.34 });
    this.particles.emit(this.tex.glint, c.x, c.y, { count: 3, speed: cs * 1.2, life: 0.9, tint: 0xffe08a, scale: (cs / 64) * 0.34, add: true, gravity: -cs * 4, spin: 3, radius: cs * 0.3 });
    void this.puff(this.tex.glow, c, { from: 0.9, to: 1.5, ms: 240, alpha: 0.85 });
    if (!s) return;
    this.sprites.delete(id);
    this.kinds.delete(id);
    if (this.collect({ type: 'moon' }, c)) s.destroy();
    else await this.tw.run(220, (t) => (s.alpha = 1 - t)).then(() => s.destroy());
  }

  /**
   * A sun tile is lit by a blast, for good: the carving blinks white-hot and is gold when the blink
   * clears, the tile jumps a little out of the floor and settles, rays turn out of it behind a gold
   * ring and a wider pale one, motes of light rise, and one sun leaves for its counter. Nothing here
   * is waited for (a rocket lights a row of them a beat apart); it is over in about half a second,
   * and the tile's light stays on.
   */
  private async animSun(at: Pos, delay: number) {
    if (delay) await this.tw.wait(delay * UNIT);
    const k = key(at, this.board.w);
    const s = this.suns.get(k);
    const c = this.centre(at);
    const cs = this.cs;
    const unit = cs / 64;
    this.audio.sun();
    // The blink, and the warm bloom it leaves under the gems.
    void this.puff(this.tex.glow, c, { from: 0.9, to: 1.5, ms: 130, tint: 0xfffbe0, alpha: 0.95 });
    void this.puff(this.tex.glow, c, { from: 1.0, to: 2.6, ms: 460, tint: 0xffb02e, alpha: 0.8, hold: 0.2, layer: this.underLayer });
    // First light: long rays that open out and turn a little as they fade, a gold ring close in and a pale one after it.
    const turn = Math.random() * Math.PI;
    void this.puff(this.tex.rays, c, { from: 0.7, to: 2.5, ms: 480, tint: 0xffe08a, alpha: 0.75, hold: 0.25, rot: turn, spin: 0.5 });
    void this.puff(this.tex.spark, c, { from: 0.5, to: 1.3, ms: 240, tint: 0xfff6c8, spin: -0.7 });
    this.ring(c, cs * 0.82, 0xffd24a, 320);
    this.ring(c, cs * 1.3, 0xfff3c4, 480, 90, 0.55);
    // Motes drift up out of it, and a few bright chips are thrown from the rim.
    this.particles.emit(this.tex.glint, c.x, c.y, { count: 5, speed: cs * 1.6, life: 0.7, tint: 0xffe9a0, scale: unit * 0.4, add: true, gravity: -cs * 5, spin: 3, radius: cs * 0.36 });
    this.particles.emit(this.tex.dot, c.x, c.y, { count: 6, speed: cs * 4.4, life: 0.42, tint: 0xffd24a, scale: cs / 170, endScale: cs / 520, add: true, gravity: cs * 6, drag: 0.9, radius: cs * 0.3 });
    if (!s || s.texture === this.tex.sun) return;
    s.texture = this.tex.sun;
    this.sunLight(k, at, true);
    this.collect({ type: 'sun' }, c, 90);
    // The tile itself turns gold under the blink, jumps out of the floor, dips a little under it and is still.
    const size = this.sunScale(s);
    void this.tw.run(300, (t) => {
      if (s.destroyed) return;
      s.scale.set(size * (1 + 0.16 * Math.sin(Math.min(1, t * 1.6) * Math.PI) - 0.05 * Math.sin(Math.max(0, t * 1.6 - 1) / 0.6 * Math.PI)));
    }, { ease: ease.linear });
  }

  /**
   * A bare meadow tile comes into bloom, as the match over it clears: a breath of morning light under
   * it, the turf turns green and springs out of the floor with its flowers open, a soft pink ring and
   * a green one go out, and petals are thrown up to turn and drift down while one flower leaves for
   * its counter. The tiles of one match open a beat apart (55 ms, in the order the rules name them), so
   * a row of them unrolls instead of switching on. Nothing here is waited for by the caller.
   */
  private async animBloom(at: Pos) {
    const k = key(at, this.board.w);
    const c = this.centre(at);
    const cs = this.cs;
    const unit = cs / 64;
    // A few tiles bloom in the same instant (one match): each waits its turn, 55 ms after the last.
    const now = this.time;
    const start = Math.min(Math.max(now, this.bloomNext), now + 330);
    this.bloomNext = start + 55;
    if (start > now) await this.tw.wait(start - now);
    const s = this.blooms.get(k);
    this.audio.bloom();
    // Light wells up under the tile, pale then green, and two soft rings leave it.
    void this.puff(this.tex.glow, c, { from: 0.8, to: 1.5, ms: 150, tint: 0xfcffd8, alpha: 0.85 });
    void this.puff(this.tex.glow, c, { from: 1.0, to: 2.3, ms: 480, tint: 0x8fe04a, alpha: 0.6, hold: 0.2, layer: this.underLayer });
    this.ring(c, cs * 0.8, 0xffb8d8, 340);
    this.ring(c, cs * 1.2, 0xd8ff9a, 500, 80, 0.5);
    // Petals: thrown up and out, turning, and let down slowly; pink, white and a little gold among them.
    const petals = (tint: number, count: number, speed: number) =>
      this.particles.emit(this.tex.petal, c.x, c.y, { count, speed: cs * speed, life: 0.95, tint, scale: unit * 0.3, endScale: unit * 0.16, gravity: cs * 3.2, drag: 0.9, spin: 5, radius: cs * 0.3 });
    petals(0xff9cc8, 4, 3.4);
    petals(0xffffff, 3, 2.8);
    petals(0xffe27a, 2, 2.2);
    this.particles.emit(this.tex.glint, c.x, c.y, { count: 4, speed: cs * 1.5, life: 0.7, tint: 0xf4ffc0, scale: unit * 0.36, add: true, gravity: -cs * 4, spin: 3, radius: cs * 0.36 });
    if (!s || s.destroyed || s.texture === this.tex.bloom) return;
    s.texture = this.tex.bloom;
    this.floorLight(this.bloomGlows, k, at, true, BLOOM_LIGHT);
    this.collect({ type: 'bloom' }, c, 110);
    // The tile opens: up out of the floor with a small turn, a dip under its size, and still.
    const size = this.sunScale(s);
    const turn = (Math.random() < 0.5 ? -1 : 1) * 0.1;
    void this.tw.run(360, (t) => {
      if (s.destroyed) return;
      const up = Math.sin(Math.min(1, t * 1.5) * Math.PI);
      const settle = Math.sin((Math.max(0, t * 1.5 - 1) / 0.5) * Math.PI);
      s.scale.set(size * (0.82 + 0.18 * Math.min(1, t * 4) + 0.2 * up - 0.05 * settle));
      s.rotation = turn * (1 - Math.min(1, t * 1.5)) ** 2;
    }, { ease: ease.linear });
  }

  private async animIce(at: Pos, layers: number, delay: number) {
    if (delay) await this.tw.wait(delay * UNIT);
    const k = key(at, this.board.w);
    const s = this.ices.get(k);
    const c = this.centre(at);
    this.audio.ice();
    this.particles.emit(this.tex.dot, c.x, c.y, { count: 4, speed: this.cs * 4.5, life: 0.5, tint: 0xcff4ff, scale: this.cs / 140, gravity: this.cs * 14 });
    this.shards(c, 0xbfeeff, layers === 0 ? 6 : 3, 0.85);
    void this.puff(this.tex.glow, c, { from: 0.8, to: 1.7, ms: 220, tint: 0xdff6ff, alpha: layers === 0 ? 0.9 : 0.5 });
    if (layers === 0) this.ring(c, this.cs * 0.72, 0xdff6ff, 300);
    if (!s) return;
    if (layers === 0) {
      this.ices.delete(k);
      this.collect({ type: 'ice' }, c);
      void this.tw.run(180, (t) => (s.alpha = 1 - t)).then(() => s.destroy());
    } else {
      s.alpha = 0.7;
      s.tint = 0xffffff;
    }
  }

  /**
   * Falling, timed like real gravity: each piece starts from rest and speeds up, the lowest piece in a
   * column goes first and the ones above follow a beat later, and new pieces queue above the board.
   */
  private async animFall(e: Extract<GameEvent, { type: 'fall' }>) {
    // Each piece's route as distinct cells; spawned pieces start stacked above the board in order.
    const spawnedIn = new Map<number, number>();
    const routes = [...e.paths]
      .sort((a, b) => a.start - b.start)
      .map((p) => {
        const cells: Pos[] = [];
        for (const c of p.path) if (!cells.length || !samePos(cells[cells.length - 1], c)) cells.push(c);
        if (p.spawned) {
          const n = spawnedIn.get(cells[0].x) ?? 0;
          spawnedIn.set(cells[0].x, n + 1);
          for (let k = 1; k <= n; k++) cells.unshift({ x: cells[0].x, y: cells[0].y - 1 });
        }
        return { p, cells };
      });
    // Lowest first in each column, then upwards: that order sets each piece's start delay.
    const byColumn = new Map<number, typeof routes>();
    for (const r of routes) {
      const col = byColumn.get(r.cells[0].x) ?? [];
      col.push(r);
      byColumn.set(r.cells[0].x, col);
    }
    const items: { s: Sprite; cells: Pos[]; delay: number; dur: number }[] = [];
    for (const col of byColumn.values()) {
      col.sort((a, b) => b.cells[0].y - a.cells[0].y);
      col.forEach((r, rank) => {
        let s = this.sprites.get(r.p.id);
        if (!s && r.p.spawned) s = this.addPiece(r.p.spawned, r.cells[0]);
        if (!s) return;
        const c = this.centre(r.cells[0]);
        s.position.set(c.x, c.y);
        // Time to fall d cells from rest: d = g t^2 / 2.
        const dur = Math.sqrt((2 * (r.cells.length - 1)) / GRAVITY) * 1000;
        items.push({ s, cells: r.cells, delay: rank * FALL_STAGGER, dur });
      });
    }
    const total = Math.max(0, ...items.map((i) => i.delay + i.dur));
    const landed = new Set<Sprite>();
    await this.tw.run(total, (u) => {
      const now = u * total;
      for (const it of items) {
        const t = Math.max(0, Math.min(it.dur, now - it.delay)) / 1000;
        const d = Math.min(it.cells.length - 1, (GRAVITY * t * t) / 2);
        const i0 = Math.floor(d);
        const i1 = Math.min(it.cells.length - 1, i0 + 1);
        const a = this.centre(it.cells[i0]);
        const b = this.centre(it.cells[i1]);
        it.s.position.set(a.x + (b.x - a.x) * (d - i0), a.y + (b.y - a.y) * (d - i0));
        if (now >= it.delay + it.dur && !landed.has(it.s)) {
          landed.add(it.s);
          this.squash(it.s);
        }
      }
    }, { ease: ease.linear });
    for (const it of items) if (!landed.has(it.s)) this.squash(it.s);
  }

  /** A little landing bounce, played without holding anything up. */
  private squash(s: Sprite) {
    void this.tw.run(140, (t) => {
      const k = Math.sin(t * Math.PI) * 0.12;
      this.setScale(s, 1 + k * 0.6, 1 - k);
    });
  }

  /**
   * No moves left. A sign says so over a dimmed board while the gems shiver in place; then they lift
   * off and whirl around the sign as a wheel, which tightens and flings each one to its new cell,
   * nearest first. One timeline drives every part, so they stay in step (SHUFFLE holds the beats).
   */
  private async animShuffle(moves: { id: number; to: Pos }[]) {
    const T = SHUFFLE;
    const cs = this.cs;
    const W = this.board.w * cs;
    const H = this.board.h * cs;
    const mid = { x: W / 2, y: H / 2 };
    const TAU = Math.PI * 2;
    const clamp = (v: number) => Math.max(0, Math.min(1, v));

    const gems = moves.flatMap(({ id, to }) => {
      const s = this.sprites.get(id);
      if (!s) return [];
      const end = this.centre(to);
      const r0 = Math.hypot(s.x - mid.x, s.y - mid.y);
      return [{
        s,
        end,
        // Where it starts, as a bearing and distance from the middle of the board.
        a0: Math.atan2(s.y - mid.y, s.x - mid.x),
        r0,
        // Its place on the wheel.
        radius: 0,
        slot: 0,
        shiverAt: (r0 / cs) * 12,
        liftAt: 0,
        launchAt: T.burst + (Math.hypot(end.x - mid.x, end.y - mid.y) / cs) * T.stagger + Math.random() * 30,
        tint: GEM_TINT[this.tex.gems.indexOf(s.texture)] ?? 0xffffff,
        /** Set at launch: where it left the wheel, and the bend of its flight. */
        from: null as { x: number; y: number; cx: number; cy: number; k: number; rot: number } | null,
        landed: false,
      }];
    });

    // The wheel is one ring, or two when one would be too crowded. The gems nearest the middle take
    // the inner ring, and each takes the slot closest to its own bearing, so none cross on the way in.
    const R = Math.min(W, H) * 0.44;
    const radii = gems.length > 30 ? [R * 0.76, R] : [R * 0.9];
    const inner = radii.length > 1 ? Math.round((gems.length * radii[0]) / (radii[0] + radii[1])) : gems.length;
    const byDistance = [...gems].sort((a, b) => a.r0 - b.r0);
    [byDistance.slice(0, inner), byDistance.slice(inner)].forEach((group, ring) => {
      group.sort((a, b) => a.a0 - b.a0);
      group.forEach((g, k) => {
        const slot = -Math.PI + ((k + 0.5) / group.length) * TAU;
        g.radius = radii[ring];
        g.slot = slot + Math.round((g.a0 - slot) / TAU) * TAU;
        g.liftAt = T.gather + ((g.a0 + Math.PI) / TAU) * T.sweep; // lifting off sweeps once round the board
      });
    });

    /** How far the wheel has turned: it speeds up all the way to the burst, then keeps that pace. */
    const spin = (now: number) => {
      const x = (now - T.gather) / (T.burst - T.gather);
      return T.turns * TAU * (x <= 0 ? 0 : x < 1 ? x ** 1.5 : 1 + 1.5 * (x - 1));
    };
    const tightness = (now: number) => ease.inQuad(clamp((now - T.tighten) / (T.burst - T.tighten)));
    const onWheel = (g: (typeof gems)[number], now: number) => {
      const e = ease.inOutQuad(clamp((now - g.liftAt) / T.lift));
      const tight = tightness(now);
      const ang = g.a0 + (g.slot + spin(now) - g.a0) * e;
      const rad = g.r0 + (g.radius * (1 - 0.16 * tight) - g.r0) * e;
      return {
        x: mid.x + Math.cos(ang) * rad,
        y: mid.y + Math.sin(ang) * rad,
        ang,
        k: (1 + (T.size - 1) * e + 0.22 * Math.sin(Math.PI * e)) * (1 - 0.12 * tight),
        rot: spin(now) * 2 * e,
      };
    };

    // Under the gems once they lift: the board goes dark, and rays of light turn in the middle.
    const dim = new Graphics();
    this.board.forEachCell((c, x, y) => {
      if (!c.hole) dim.rect(x * cs, y * cs, cs, cs);
    });
    dim.fill(0x0b0a2a);
    dim.alpha = 0;
    const rayLength = radii[0] * 1.05;
    const fade = new FillGradient({
      type: 'radial',
      center: { x: 0, y: 0 },
      innerRadius: 0,
      outerCenter: { x: 0, y: 0 },
      outerRadius: rayLength,
      textureSpace: 'global',
      colorStops: [
        { offset: 0, color: 'rgba(255, 226, 120, 1)' },
        { offset: 0.55, color: 'rgba(255, 180, 50, 0.55)' },
        { offset: 1, color: 'rgba(255, 150, 30, 0)' },
      ],
    });
    const glow = new Graphics();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      const half = i % 2 ? 0.1 : 0.15;
      glow.moveTo(0, 0).lineTo(Math.cos(a - half) * rayLength, Math.sin(a - half) * rayLength).lineTo(Math.cos(a + half) * rayLength, Math.sin(a + half) * rayLength).closePath();
    }
    glow.fill(fade);
    glow.blendMode = 'add';
    glow.position.set(mid.x, mid.y);
    glow.alpha = 0;
    this.fxLayer.addChild(dim, glow);
    const { box, fit } = this.sign('No moves!', 'Shuffling the board');

    let burst = false;
    let sparkAt = T.gather + 150;
    const total = Math.max(T.burst, ...gems.map((g) => g.launchAt)) + T.fly + T.settle;
    this.audio.shuffle(T.gather / 1000, T.burst / 1000);
    await this.tw.run(total, (u) => {
      const now = u * total;
      const tight = tightness(now);
      const gone = clamp((now - T.burst) / 170); // the sign and the rays leave with the burst
      dim.alpha = 0.62 * clamp(now / 220) * (1 - clamp((now - T.burst) / 280));
      glow.alpha = (0.6 * clamp((now - T.gather) / 400) + 0.4 * tight) * (1 - gone);
      glow.rotation = spin(now) * 0.5;
      glow.scale.set(0.85 + 0.3 * tight);
      box.scale.set(fit * ease.outBack(clamp(now / 300)) * (1 + 0.03 * Math.sin(now / 95)) * (1 - 0.1 * tight) * (1 + 0.28 * ease.outCubic(gone)));
      box.alpha = 1 - gone;

      for (const g of gems) {
        const s = g.s;
        if (now < g.liftAt) {
          // Stuck: a shiver that ripples out from the middle.
          const q = clamp((now - g.shiverAt) / 300);
          s.rotation = Math.sin(q * TAU * 2) * 0.16 * (1 - q);
          this.setScale(s, 1 - 0.07 * Math.sin(q * Math.PI));
        } else if (now < g.launchAt) {
          if (s.parent !== this.fxLayer) this.fxLayer.addChild(s); // out of the board's mask, above the dark
          const w = onWheel(g, now);
          s.position.set(w.x, w.y);
          s.rotation = w.rot;
          this.setScale(s, w.k);
        } else if (now < g.launchAt + T.fly) {
          if (!g.from) {
            // Thrown off along the wheel's turn, so the flight bends that way.
            const w = onWheel(g, g.launchAt);
            g.from = {
              x: w.x,
              y: w.y,
              cx: (w.x + g.end.x) / 2 - Math.sin(w.ang) * cs * T.fling,
              cy: (w.y + g.end.y) / 2 + Math.cos(w.ang) * cs * T.fling,
              k: w.k,
              rot: w.rot - Math.round(w.rot / TAU) * TAU,
            };
          }
          const f = g.from;
          const q = (now - g.launchAt) / T.fly;
          const p = 1 - (1 - q) ** 1.7;
          const m = 1 - p;
          s.position.set(m * m * f.x + 2 * m * p * f.cx + p * p * g.end.x, m * m * f.y + 2 * m * p * f.cy + p * p * g.end.y);
          s.rotation = f.rot * m;
          this.setScale(s, f.k + (1 - f.k) * p + 0.16 * Math.sin(Math.PI * q));
        } else {
          if (!g.landed) {
            g.landed = true;
            this.pieceLayer.addChild(s);
            this.particles.emit(this.tex.spark, g.end.x, g.end.y, { count: 2, speed: cs * 2.5, life: 0.3, tint: g.tint, scale: (cs / 128) * 0.3, add: true, gravity: 0 });
          }
          s.position.set(g.end.x, g.end.y);
          s.rotation = 0;
          // Landing: squash wide, stretch tall, settle.
          const q = clamp((now - g.launchAt - T.fly) / T.settle);
          const b = Math.sin(q * TAU) * (1 - q) * 0.18;
          this.setScale(s, 1 + b, 1 - b);
        }
      }

      // Sparks shed by the turning wheel.
      if (now < T.burst) {
        sparkAt = Math.max(sparkAt, now - 100);
        for (; sparkAt < now; sparkAt += 12) {
          const g = gems[Math.floor(Math.random() * gems.length)];
          if (g && g.s.parent === this.fxLayer) this.particles.emit(this.tex.spark, g.s.x, g.s.y, { count: 1, speed: cs * 0.8, life: 0.4, tint: g.tint, scale: (cs / 128) * 0.34, add: true, gravity: 0 });
        }
      } else if (!burst) {
        burst = true;
        this.flash(mid, 7, 0xffffff);
        this.ring(mid, R * 1.5, 0xfff1a8);
        this.particles.emit(this.tex.spark, mid.x, mid.y, { count: 28, speed: cs * 9, life: 0.6, scale: (cs / 128) * 0.6, add: true, gravity: 0, drag: 0.8 });
        this.shake(cs * 0.18);
        this.buzz(20);
      }
    }, { ease: ease.linear });

    dim.destroy();
    glow.destroy();
    fade.destroy();
    box.destroy({ children: true });
    // Every gem is in its cell now (the timeline's last step lands them all); sync() after play() confirms it.
  }

  /**
   * A gold-rimmed plaque in the middle of the board with a headline and a smaller line under it.
   * Starts at scale 0; `fit` is the scale at which it sits comfortably inside the board.
   */
  private sign(title: string, sub: string) {
    const cs = this.cs;
    const stroke = (width: number) => ({ color: 0x2a0f5c, width, join: 'round' as const });
    const head = new Text({
      text: title,
      style: {
        fontFamily: FONT,
        fontSize: Math.round(cs * 0.9),
        fill: 0xffe26b,
        stroke: stroke(Math.max(4, cs * 0.15)),
        dropShadow: { color: 0x000000, alpha: 0.4, blur: 2, distance: 3, angle: Math.PI / 2 },
      },
    });
    const line = new Text({
      text: sub,
      style: { fontFamily: FONT, fontSize: Math.round(cs * 0.46), fill: 0xeaf6ff, stroke: stroke(Math.max(3, cs * 0.1)) },
    });
    head.anchor.set(0.5);
    line.anchor.set(0.5);
    const w = Math.max(head.width, line.width) + cs * 0.7;
    const h = head.height + line.height + cs * 0.2;
    head.y = -h / 2 + cs * 0.14 + head.height / 2;
    line.y = h / 2 - cs * 0.16 - line.height / 2;
    const r = h * 0.28;
    const plate = new Graphics();
    const layer = (grow: number, dy: number, color: number, alpha = 1) =>
      plate.roundRect(-w / 2 - grow, -h / 2 - grow + dy, w + grow * 2, h + grow * 2, r + grow).fill({ color, alpha });
    const rim = cs * 0.14;
    layer(rim, rim * 0.8, 0x0a0624, 0.45); // shadow
    layer(rim, 0, 0xf3c969); // gold rim, like the board's frame
    layer(rim / 2, 0, 0x8a5a1c);
    layer(0, 0, 0x2b1c85);
    plate.roundRect(-w / 2, -h / 2, w, h * 0.58, r).fill(0x4433b3); // lighter upper half, then a gloss
    plate.roundRect(-w / 2 + rim * 0.8, -h / 2 + rim * 0.6, w - rim * 1.6, h * 0.26, r * 0.7).fill({ color: 0xffffff, alpha: 0.12 });
    const box = new Container();
    box.addChild(plate, head, line);
    box.position.set((this.board.w * cs) / 2, (this.board.h * cs) / 2);
    box.scale.set(0);
    this.textLayer.addChild(box);
    return { box, fit: Math.min(1, (this.board.w * cs * 0.68) / (w + rim * 2)) };
  }

  /**
   * The points a phase made, thrown up over its match: the number punches in past its size and
   * settles, holds for a beat, then rises and fades (about 0.7 s in all, so it is gone as the board
   * settles). Bigger scores and later cascades are written larger and in a deeper gold. It is HTML
   * lettering in a page layer above the flying goal pieces, kept inside the board; no more than two
   * are up at once (a third hurries the oldest out). Nothing waits for it.
   */
  private scorePop(amount: number, at: Pos, cascade: number) {
    const cs = this.cs;
    const c = this.centre(at);
    // 0 for a plain match of three, 1 from about seven times that.
    const weight = Math.min(1, Math.log2(amount / 60 + 1) / 3);
    // With a banner up the number is written smaller, and above or below the words.
    const shy = this.time < this.words.until;
    const size = Math.round(cs * Math.min(0.98, 0.6 + 0.32 * weight + 0.06 * Math.min(3, cascade - 1)) * (shy ? 0.7 : 1));
    const tier = Math.min(3, cascade);
    const color = tier === 3 ? 0xffc24a : tier === 2 ? 0xffe26b : 0xfff0b0;
    const el = document.createElement('div');
    el.className = `score-pop tier${tier}`;
    el.style.fontSize = `${size}px`;
    el.style.opacity = '0';
    for (const part of ['ink', 'face']) {
      const span = document.createElement('span');
      span.className = part;
      span.textContent = `+${amount}`;
      el.appendChild(span);
    }
    pageLayer('pop-layer').appendChild(el);
    // Where the board is on the page; the number stays inside it all the way up.
    const g = this.root.toGlobal(c);
    const o = this.root.toGlobal({ x: 0, y: 0 });
    const half = el.offsetWidth / 2;
    const W = this.board.w * cs;
    const x = Math.max(Math.min(g.x, o.x + W - half), Math.min(o.x + half, o.x + W / 2));
    const rise = cs * 0.6;
    let y0 = Math.max(g.y, o.y + rise + size * 0.5);
    if (shy) {
      const mid = o.y + (this.board.h * cs) / 2;
      const clear = this.words.half + size * 0.6;
      if (y0 > mid - clear && y0 < mid + clear + rise) y0 = y0 < mid ? mid - clear : mid + clear + rise;
    }
    const tilt = (Math.random() - 0.5) * 0.16;
    const pop = { el, cut: false };
    while (this.pops.length >= 2) this.pops.shift()!.cut = true;
    this.pops.push(pop);
    const T = { wait: 120, in: 180, hold: 420, out: 280, hurry: 120 };
    const total = T.wait + T.hold + T.out;
    let started = false;
    let cutAt = -1;
    void this.tw.run(total, (u) => {
      // Cut before it showed: nothing more is drawn for it, on the page or the canvas.
      if (pop.cut && !started) return;
      const ms = u * total - T.wait; // it lands as the gems burst
      if (ms < 0) return;
      if (!started) {
        started = true;
        const l = { x: c.x + x - g.x, y: c.y + y0 - g.y };
        void this.puff(this.tex.glow, l, { from: 0.8, to: 1.6 + weight, ms: 320, tint: color, alpha: 0.55 });
        this.particles.emit(this.tex.glint, l.x, l.y, { count: 3 + Math.round(weight * 4), speed: cs * 3, life: 0.45, tint: mix(color, 0xffffff, 0.5), scale: (cs / 64) * 0.4, add: true, gravity: 0, spin: 4, radius: cs * 0.3 });
      }
      const held = Math.min(1, ms / T.hold);
      const out = Math.max(0, (ms - T.hold) / T.out);
      let alpha = 1 - out * out;
      if (pop.cut) {
        if (cutAt < 0) cutAt = ms;
        alpha *= Math.max(0, 1 - (ms - cutAt) / T.hurry);
      }
      const y = y0 - cs * 0.1 * held - (rise - cs * 0.1) * out * out;
      const k = 0.3 + 0.7 * punch(Math.min(1, ms / T.in));
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) rotate(${(tilt * (1 - held)).toFixed(3)}rad) scale(${k.toFixed(3)})`;
      el.style.opacity = alpha.toFixed(3);
    }, { ease: ease.linear }).then(() => {
      el.remove();
      const i = this.pops.indexOf(pop);
      if (i >= 0) this.pops.splice(i, 1);
    });
  }

  // --- flourishes -------------------------------------------------------------------------------

  /**
   * A sprite that plays once and removes itself: it grows from `from` to `to` (both in cells across)
   * and fades out after holding full strength for the `hold` part of its time. Additive unless told not.
   */
  private puff(
    tex: Texture,
    at: { x: number; y: number },
    o: { from: number; to: number; ms: number; tint?: number; alpha?: number; hold?: number; rot?: number; spin?: number; delay?: number; add?: boolean; ease?: Ease; layer?: Container },
  ) {
    // A blast makes dozens of these at once, so spent ones are kept and used again.
    const s = this.puffPool.pop() ?? new Sprite({ anchor: 0.5 });
    s.texture = tex;
    s.blendMode = o.add === false ? 'normal' : 'add';
    s.tint = o.tint ?? 0xffffff;
    s.position.set(at.x, at.y);
    s.rotation = o.rot ?? 0;
    s.visible = false;
    (o.layer ?? this.fxLayer).addChild(s);
    const unit = this.cs / tex.width;
    const grow = o.ease ?? ease.outCubic;
    const hold = o.hold ?? 0;
    return this.tw.run(o.ms, (t) => {
      s.visible = true;
      s.scale.set(unit * (o.from + (o.to - o.from) * grow(t)));
      s.alpha = (o.alpha ?? 1) * (t < hold ? 1 : 1 - (t - hold) / (1 - hold));
      if (o.spin) s.rotation = (o.rot ?? 0) + o.spin * t;
    }, { ease: ease.linear, delay: o.delay }).then(() => {
      s.removeFromParent();
      if (this.puffPool.length < PUFF_POOL) this.puffPool.push(s);
      else s.destroy();
    });
  }

  /** A burst of light: a soft bloom with a star at its heart. `size` is in cells. */
  private flash(at: { x: number; y: number }, size: number, tint: number) {
    void this.puff(this.tex.glow, at, { from: size * 0.45, to: size * 1.25, ms: 280, tint });
    void this.puff(this.tex.spark, at, { from: size * 0.35, to: size * 0.95, ms: 260, tint, spin: 1 });
  }

  /** A shockwave ring that grows to `radius` pixels. */
  private ring(at: { x: number; y: number }, radius: number, color: number, ms = 380, delay = 0, alpha = 1) {
    // The texture's bright band sits at 0.44 of its width from the middle.
    void this.puff(this.tex.ring, at, { from: 0.3, to: radius / this.cs / 0.44, ms, tint: color, hold: 0.2, delay, alpha });
  }

  /** Chips of gem thrown out and falling, with a few glints among them. */
  private shards(at: { x: number; y: number }, tint: number, count: number, power = 1) {
    const cs = this.cs;
    this.particles.emit(this.tex.shard, at.x, at.y, { count, speed: cs * 5.5 * power, life: 0.6, tint, scale: (cs / 64) * 0.4, endScale: (cs / 64) * 0.14, gravity: cs * 24, drag: 0.86, radius: cs * 0.15 });
    this.particles.emit(this.tex.glint, at.x, at.y, { count: Math.ceil(count * 0.7), speed: cs * 3.6 * power, life: 0.48, tint: mix(tint, 0xffffff, 0.6), scale: (cs / 64) * 0.46, add: true, gravity: 0, spin: 4 });
  }

  /** What a cleared piece leaves: a white pop, a bloom and a ring in its colour, and flying chips. */
  private pop(at: { x: number; y: number }, tint: number) {
    // In a blast each piece gets a lighter pop: the blast is the show, and a phone stays smooth. Past
    // a handful at once the blooms shrink to their own cell and dim, or together they'd white out the board.
    const load = ++this.popLoad;
    const crowd = load > 6;
    const many = load > 20;
    void this.puff(this.tex.glow, at, { from: 0.7, to: crowd ? 1.5 : 2.1, ms: 300, tint, alpha: crowd ? 0.45 : 0.85 });
    if (!crowd) void this.puff(this.tex.glow, at, { from: 0.9, to: 1.35, ms: 130, alpha: 0.9 });
    if (!many) this.ring(at, this.cs * 0.66, mix(tint, 0xffffff, 0.3), 280, 0, crowd ? 0.35 : 0.5);
    this.shards(at, tint, many || this.rockets > 2 ? 2 : 4);
  }

  /** A gradient for big lettering: pale at the top, the colour itself, then a deeper shade (golds deepen to orange). */
  private textFill(color: number) {
    let f = this.textFills.get(color);
    if (!f) {
      const [r, g, b] = [color >> 16, (color >> 8) & 255, color & 255];
      const deep = r > 200 && r >= g && g > b ? mix(color, 0xff7a00, 0.6) : mix(color, 0x06402a, 0.38);
      f = new FillGradient({
        type: 'linear',
        start: { x: 0, y: 0 },
        end: { x: 0, y: 1 },
        textureSpace: 'local',
        colorStops: [
          { offset: 0.15, color: mix(color, 0xffffff, 0.7) },
          { offset: 0.5, color },
          { offset: 0.9, color: deep },
        ],
      });
      this.textFills.set(color, f);
    }
    return f;
  }

  /** Big centred text that pops in and out, e.g. "Amazing!"; resolves once it's gone (or the board is dropped). */
  banner(text: string, color = 0xffe26b, size = 0.9) {
    return this.tw.until(this.showBanner(text, color, size));
  }

  private async showBanner(text: string, color: number, size: number) {
    const W = this.board.w * this.cs;
    const H = this.board.h * this.cs;
    // The words have the board to themselves: popups already up hurry out, and new ones keep clear (see scorePop).
    for (const p of this.pops) p.cut = true;
    this.words = { until: this.time + 1140, half: this.cs * size * 0.8 };
    // Light turns behind the words, and glints scatter from them.
    const mid = { x: W / 2, y: H / 2 };
    const across = Math.min(this.board.w, text.length * size * 0.62);
    void this.puff(this.tex.glow, mid, { from: across * 0.8, to: across * 1.5, ms: 1140, tint: mix(color, 0x5a2ad0, 0.35), alpha: 0.55, hold: 0.75, layer: this.textLayer });
    void this.puff(this.tex.rays, mid, { from: across * 0.7, to: across * 1.35, ms: 1140, tint: color, alpha: 0.6, hold: 0.75, spin: 1.3, layer: this.textLayer });
    this.particles.emit(this.tex.glint, mid.x, mid.y, { count: 16, speed: this.cs * 6, life: 0.8, tint: mix(color, 0xffffff, 0.5), scale: (this.cs / 64) * 0.5, add: true, gravity: this.cs * 3, drag: 0.85, spin: 4, radius: this.cs * 1.5 });
    const t = new Text({
      text,
      style: {
        fontFamily: FONT,
        fontSize: Math.round(this.cs * size),
        fill: this.textFill(color),
        stroke: { color: 0x2a0f5c, width: Math.max(4, this.cs * 0.16), join: 'round' },
        dropShadow: { color: 0x000000, alpha: 0.45, blur: 6, distance: 4, angle: Math.PI / 2 },
        align: 'center',
      },
    });
    t.anchor.set(0.5);
    t.position.set(W / 2, H / 2);
    t.scale.set(0);
    this.textLayer.addChild(t);
    await this.tw.run(320, (k) => t.scale.set(k), { ease: ease.outBack });
    await this.tw.wait(600);
    await this.tw.run(220, (k) => {
      t.scale.set(1 + k * 0.3);
      t.alpha = 1 - k;
    });
    t.destroy();
  }

  private cheer(cascade: number) {
    const words = ['Great!', 'Amazing!', 'Spectacular!', 'Unbelievable!'];
    this.audio.cheer(Math.min(3, cascade - 2));
    return this.showBanner(words[Math.min(words.length - 1, cascade - 3)], 0xffe26b, 1);
  }

  /**
   * Sends a cleared goal piece to its counter in the HUD: it lifts off with a swell, waits its turn
   * (pieces cleared together leave a beat apart), then swoops over, speeding up and shrinking to the
   * counter's icon, and the counter counts it as it lands. `wait` holds the whole thing back (ms).
   * Returns false, doing nothing, when the piece isn't a goal (or the goal is already met).
   */
  private collect(k: GoalKind, from: { x: number; y: number }, wait = 0): boolean {
    const target = this.hooks.collectTarget(k);
    if (!target) return false;
    const cs = this.cs;
    const el = this.flyPool.pop() ?? document.createElement('img');
    el.alt = '';
    const src = `art/${k.type === 'gem' ? `tile-${COLOR_NAMES[k.color]}` : k.type}.svg`;
    if (el.getAttribute('src') !== src) el.src = src;
    // As big as the piece on the board, and drawn from its middle.
    const size = cs * 0.9;
    el.style.width = el.style.height = `${size}px`;
    el.style.margin = `${-size / 2}px 0 0 ${-size / 2}px`;
    el.style.visibility = wait ? 'hidden' : 'visible';
    const g = this.root.toGlobal(from);
    const place = (x: number, y: number, scale: number, turn = 0) => (el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turn.toFixed(3)}rad) scale(${scale.toFixed(3)})`);
    place(g.x, g.y, 1);
    pageLayer('fly-layer').appendChild(el);
    this.flyers.add(el);

    // Its place in the queue: 45 ms behind the one before, but never held more than a third of a second.
    const now = this.time + wait;
    const leave = Math.min(Math.max(now, this.flyNext), now + 320);
    this.flyNext = leave + 45;
    const hover = leave - now;
    const lift = cs * 0.14;
    const end = (target.size ?? cs * 0.6) / size;
    const y0 = g.y - lift;
    const dx = target.x - g.x;
    const dy = target.y - y0;
    const far = Math.hypot(dx, dy) || 1;
    // The flight bows out to one side of the straight line, more for a longer trip; to the other side
    // if this one would take it within a tile of the screen's edge. Then it is held a tile inside anyway
    // (a curve never leaves the span of its three points, so the piece stays on the page).
    const edge = cs * 1.1;
    const inside = (x: number) => x >= edge && x <= window.innerWidth - edge;
    let side = (dx >= 0 ? -1 : 1) * (0.5 + Math.random() * 0.5);
    const bowed = (toSide: number) => g.x + dx * 0.35 - (dy / far) * Math.min(90, far * 0.28) * toSide;
    if (!inside(bowed(side)) && inside(bowed(-side))) side = -side;
    const bow = Math.min(90, far * 0.28) * side;
    const ctrl = {
      x: Math.max(Math.min(edge, window.innerWidth / 2), Math.min(window.innerWidth - edge, bowed(side))),
      y: Math.max(size * 0.7, y0 + dy * 0.35 + (dx / far) * bow),
    };
    const tint = k.type === 'gem' ? mix(GEM_TINT[k.color], 0xffffff, 0.5) : 0xffffff;
    void (async () => {
      if (wait) await this.tw.wait(wait);
      el.style.visibility = 'visible';
      await this.tw.run(130, (t) => place(g.x, g.y - lift * t, 1 + 0.24 * t), { ease: ease.outBack });
      if (hover > 0) await this.tw.wait(hover);
      let trail = 0.12;
      await this.tw.run(Math.min(560, 330 + far * 0.45), (t) => {
        const u = 1 - t;
        const x = u * u * g.x + 2 * u * t * ctrl.x + t * t * target.x;
        const y = u * u * y0 + 2 * u * t * ctrl.y + t * t * target.y;
        place(x, y, 1.24 + (end - 1.24) * t * t, Math.sin(t * Math.PI) * 0.4 * side);
        if (t > trail && t < 0.85) {
          // Glints fall away behind it (drawn in the board's own layer, so placed in its space).
          trail = t + 0.12;
          const l = this.root.toLocal({ x, y });
          this.particles.emit(this.tex.glint, l.x, l.y, { count: 1, speed: cs * 0.4, life: 0.4, tint, scale: (cs / 64) * 0.36, add: true, gravity: 0, spin: 3, free: true });
        }
      }, { ease: swoop });
      this.landed(el);
      this.hooks.collected(k);
    })();
    return true;
  }

  /** A flying piece that has arrived (or was dropped with its board) leaves the page, for the next one to use. */
  private landed(el: HTMLImageElement) {
    el.remove();
    this.flyers.delete(el);
    if (this.flyPool.length < FLY_POOL) this.flyPool.push(el);
  }

  private removeSprite(id: number) {
    const s = this.sprites.get(id);
    if (!s) return;
    s.destroy();
    this.sprites.delete(id);
    this.kinds.delete(id);
  }

}

const activations = (ph: Phase) => ph.events.filter((e) => e.type === 'activate').length;

/**
 * The pace of each phase of an end-of-level show after its first blast (see BONUS): `settle` where
 * power-ups form, go off or land, and for the other phases the pace that brings the lot to about
 * BONUS.rest ms, between `settle` and `rush`. The lengths are a move's, roughly, in ms.
 */
function showPaces(phases: Phase[]): number[] {
  const has = (ph: Phase, ...types: GameEvent['type'][]) => ph.events.some((e) => types.includes(e.type));
  const first = phases.findIndex((ph) => has(ph, 'activate'));
  let seen = 0;
  let plain = 0;
  const watched = phases.map((ph, i) => {
    if (i <= first) return true;
    const acts = activations(ph);
    if (ph.round) seen += AGAIN.hold + AGAIN.swell + Math.min(AGAIN.chainSpan, (acts - 1) * AGAIN.chain) + 450;
    else if (acts || has(ph, 'land')) seen += 400;
    else if (has(ph, 'create', 'transform')) seen += 220;
    else {
      plain += has(ph, 'fall') ? 380 : 220;
      return false;
    }
    return true;
  });
  const quick = Math.max(BONUS.settle, Math.min(BONUS.rush, plain / Math.max(1, BONUS.rest - seen / BONUS.settle)));
  return watched.map((w) => (w ? BONUS.settle : quick));
}

/**
 * A layer of the page over everything but the cards, for board things that must show above the HUD
 * (which is HTML over the canvas): 'fly-layer' for pieces flying to their counters, 'pop-layer' above
 * it for score popups. One of each for the whole page, made when first needed; style.css places them.
 */
function pageLayer(name: 'fly-layer' | 'pop-layer'): HTMLElement {
  let el = document.querySelector<HTMLElement>(`body > .${name}`);
  if (!el) {
    el = document.createElement('div');
    el.className = name;
    document.body.appendChild(el);
  }
  return el;
}

/** Destroys a flourish and all in it; a star's ribbon has a shape of its own, which destroying the mesh doesn't free. */
function destroyFx(c: Container) {
  const shape = c instanceof MeshRope ? c.geometry : null;
  c.destroy({ children: true });
  shape?.destroy();
}

/** A rectangle with its own radius per corner (top-left, top-right, bottom-right, bottom-left). */
function cornerRect(g: Graphics, x: number, y: number, w: number, h: number, [tl, tr, br, bl]: number[]) {
  g.moveTo(x + tl, y);
  g.lineTo(x + w - tr, y);
  if (tr) g.arcTo(x + w, y, x + w, y + tr, tr);
  g.lineTo(x + w, y + h - br);
  if (br) g.arcTo(x + w, y + h, x + w - br, y + h, br);
  g.lineTo(x + bl, y + h);
  if (bl) g.arcTo(x, y + h, x, y + h - bl, bl);
  g.lineTo(x, y + tl);
  if (tl) g.arcTo(x, y, x + tl, y, tl);
  g.closePath();
}

/** Starts gently and arrives at speed, like something drawn in. */
function swoop(t: number) {
  return t * t * (2 - t);
}

/** Overshoots well past 1 (to about 1.3) and settles: for things that punch in. */
function punch(t: number) {
  const c = 3.4;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
}

/** The player's reduced-motion setting: moving signs hold still. */
const calmMotion = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * One moon's push sign (BoardView.setMoonPush): the pool of moonlight, the chevrons, and the moon it is
 * dipping now with the height it rests at (by its sprite, not its cell: a move is in the board before
 * the view is told it is busy).
 */
type PushCue = { pool: Sprite; arrow: Graphics; dip: { s: Sprite; y: number } | null };

/** The sign's lights go off and its moon sits in its cell again. */
function pushRelease(c: PushCue) {
  c.pool.visible = c.arrow.visible = false;
  if (c.dip && !c.dip.s.destroyed) c.dip.s.y = c.dip.y;
  c.dip = null;
}

/** One swell of a heartbeat over x in 0..1 (0 outside it). */
const swell = (x: number) => (x > 0 && x < 1 ? Math.sin(x * Math.PI) ** 2 : 0);

/** Blends two colours: t = 0 gives a, t = 1 gives b. */
function mix(a: number, b: number, t: number) {
  const ch = (shift: number) => Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * t) << shift;
  return ch(16) | ch(8) | ch(0);
}
