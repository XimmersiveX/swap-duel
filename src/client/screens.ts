import type { GoalKind } from '../logic/game';
import { fmtClock, timeLeft, type Match, type Mode } from '../logic/modes';
import type { RaceMatch } from '../logic/race';
import type { ScrambleMatch } from '../logic/scramble';
import type { TurnsMatch } from '../logic/versus';
import type { Seat } from '../net/protocol';
import { $, goalChip } from './dom';
import type { VersusCtx } from './versus';

/** What a mode's screen may ask of the two-player session that owns it. */
export interface ScreenHost {
  readonly ctx: VersusCtx;
  readonly you: 0 | 1;
  readonly them: 0 | 1;
  /** The match as it is now (it is replaced on a resync, so read it each time). */
  readonly match: Match;
  seat(p: 0 | 1): Seat | null;
  name(p: 0 | 1): string;
  /** Ms since the server's 'go' step, or null before it. */
  sinceGo(): number | null;
  /** Steps still to be played back on a lane (0: this player's board, 1: the small board). */
  playing(lane: 0 | 1): number;
}

/**
 * One mode's part of the two-player screen: its HUD, where its board(s) go, and its line on the
 * result card. Everything else (the connection, the step queues, which board a step plays on, the
 * menus) is the session's, in versus.ts. The session hides the small board; a screen that uses it
 * shows it in `layout`.
 */
export interface ModeScreen {
  /** Shows this mode's HUD (the stage is already showing). */
  enter(): void;
  /** Fits the board(s) into the screen: fresh when a match starts, otherwise a resize. */
  layout(fresh: boolean): void;
  render(): void;
  /** Player p's figure on the result card. */
  resultLine(p: 0 | 1): string;
  /** The screen goes away: stop its timers and hide its HUD. */
  leave(): void;
  /** A move has finished playing back on `lane`. */
  played?(lane: 0 | 1): void;
  /** It just became this player's go (or stopped being it). */
  prompted?(mine: boolean): void;
  /** Why the match ended, for the result card. */
  why?(): string;
  /** For the board: where a cleared gem flies to, if this mode counts it. */
  collectTarget?(k: GoalKind): { x: number; y: number; size: number } | null;
  /** For the board: a gem has landed where collectTarget said. */
  collected?(k: GoalKind): void;
}

/** Each mode's screen, and the id of its HUD element. */
export const SCREENS: Record<Mode, { id: string; make: (h: ScreenHost) => ModeScreen }> = {
  turns: { id: 'vs', make: (h) => new TurnsScreen(h) },
  race: { id: 'race', make: (h) => new RaceScreen(h) },
  scramble: { id: 'vs', make: (h) => new ScrambleScreen(h) },
};

const PAD = 10;


/** Shows one mode's HUD and hides the others'. */
function showOnly(id: string) {
  for (const s of Object.values(SCREENS)) $(s.id).classList.toggle('hidden', s.id !== id);
}

/** Take Turns: one shared board, both players' cards with scores and moves left. */
class TurnsScreen implements ModeScreen {
  private shownScores: [number, number] = [0, 0];
  private counting = new Map<Element, number>();

  constructor(protected h: ScreenHost) {}

  private get m() {
    return this.h.match as TurnsMatch;
  }

  enter() {
    showOnly('vs');
  }

  /** Whether p's card is lit (whose go it is). */
  protected active(p: 0 | 1) {
    return !this.m.over && this.m.turn === p;
  }

  /** The small line on p's card. */
  protected note(p: 0 | 1) {
    return `${this.m.movesLeft[p]} moves`;
  }

  /** The line between the cards, and whether it is about this player. */
  protected line(): [string, boolean] {
    const { h, m } = this;
    if (m.over) return ['Game over', false];
    return m.turn === h.you ? ['Your turn!', true] : [`${h.name(h.them)}'s turn`, false];
  }

  layout(fresh: boolean) {
    const { view } = this.h.ctx;
    const top = $('vs-them').getBoundingClientRect();
    const bottom = $('vs-turn').getBoundingClientRect();
    const a = { x: PAD, y: top.bottom + PAD, w: window.innerWidth - PAD * 2, h: bottom.top - top.bottom - PAD * 2 };
    if (fresh) view.show(this.h.match.board(this.h.you), a);
    else view.layout(a);
  }

  render() {
    const { h } = this;
    const card = (id: string, p: 0 | 1, label: string) => {
      const el = $(id);
      const seat = h.seat(p);
      el.classList.toggle('active', this.active(p));
      el.classList.toggle('away', !!seat && !seat.connected);
      el.querySelector('.vs-name')!.textContent = label;
      el.querySelector('.vs-moves')!.textContent = this.note(p);
      el.querySelector('.vs-status')!.textContent = seat && !seat.connected ? 'reconnecting…' : '';
      this.countScore(el.querySelector('.vs-score')!, p, h.match.scores[p]);
    };
    card('vs-you', h.you, `${h.name(h.you)} (you)`);
    card('vs-them', h.them, h.name(h.them));
    this.renderLine();
  }

  protected renderLine() {
    const [text, mine] = this.line();
    const turn = $('vs-turn');
    turn.textContent = text;
    turn.classList.toggle('mine', mine);
  }

  prompted(mine: boolean) {
    if (mine) this.h.ctx.sfx.click();
  }

  resultLine(p: 0 | 1) {
    return this.h.match.scores[p].toLocaleString();
  }

  leave() {
    this.counting.forEach((f) => cancelAnimationFrame(f));
    $('vs').classList.add('hidden');
  }

  /** Scores count up rather than jump; a new count replaces one still running. */
  private countScore(el: Element, p: 0 | 1, to: number) {
    const from = this.shownScores[p];
    this.shownScores[p] = to;
    cancelAnimationFrame(this.counting.get(el) ?? 0);
    if (from === to) {
      el.textContent = to.toLocaleString();
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 600);
      el.textContent = Math.round(from + (to - from) * t).toLocaleString();
      if (t < 1) this.counting.set(el, requestAnimationFrame(step));
    };
    this.counting.set(el, requestAnimationFrame(step));
  }
}

/** Race: a board each, the other player's small at the top, goal counters, crates, a clock. */
class RaceScreen implements ModeScreen {
  /**
   * This player's goal counters as shown. They trail the match (which counts a gem the moment the
   * move is made) until the gems flying to them land; `flying` is how many are on the way.
   */
  private shown: number[] = [];
  private flying: number[] = [];
  /** The goal counters' elements, built in enter. */
  private goals: HTMLElement[] = [];
  private settle = 0;
  private timer = 0;

  constructor(private h: ScreenHost) {}

  private get m() {
    return this.h.match as RaceMatch;
  }

  enter() {
    showOnly('race');
    const m = this.m;
    const box = $('race-goals');
    box.innerHTML = m.config.goals.map((g) => goalChip({ type: 'gem', color: g.color }, '')).join('');
    this.goals = [...box.querySelectorAll<HTMLElement>('.goal')];
    this.shown = [...m.left[this.h.you]];
    this.flying = m.config.goals.map(() => 0);
    this.timer = window.setInterval(() => this.tickClock(), 250);
    this.tickClock();
  }

  layout(fresh: boolean) {
    const { view, themView } = this.h.ctx;
    const mine = $('race-me-area').getBoundingClientRect();
    const theirs = $('race-them-area').getBoundingClientRect();
    const a = { x: PAD, y: mine.top, w: window.innerWidth - PAD * 2, h: mine.height };
    const b = { x: theirs.left, y: theirs.top, w: theirs.width, h: theirs.height };
    themView.root.visible = true;
    if (fresh) {
      view.show(this.m.boards[this.h.you], a);
      themView.show(this.m.boards[this.h.them], b);
    } else {
      view.layout(a);
      themView.layout(b);
    }
  }

  /** Nothing of ours playing or in the air: the counters can show the match's own numbers. */
  private still() {
    return this.h.playing(0) === 0 && this.flying.every((n) => n === 0);
  }

  render() {
    const { h, m } = this;
    const them = h.seat(h.them);
    $('race-them-name').textContent = h.name(h.them) + (them && !them.connected ? ' (reconnecting…)' : '');
    $('race-you-name').textContent = `${h.name(h.you)} (you)`;
    $('race-them-bar').style.width = `${Math.round(m.progress(h.them) * 100)}%`;
    $('race-you-bar').style.width = `${Math.round(m.progress(h.you) * 100)}%`;
    if (this.still()) this.shown = [...m.left[h.you]];
    this.goals.forEach((_, i) => this.renderGoal(i));
    const incoming = m.incoming(h.you);
    const inc = $('race-incoming');
    inc.classList.toggle('hidden', incoming === 0);
    inc.textContent = `${incoming} crate${incoming === 1 ? '' : 's'} incoming!`;
  }

  private renderGoal(i: number, pulse = false) {
    const el = this.goals[i];
    if (!el) return;
    const n = Math.max(this.m.left[this.h.you][i], this.shown[i] ?? 0);
    el.classList.toggle('done', n === 0);
    el.querySelector('.n')!.textContent = n === 0 ? '✓' : String(n);
    if (pulse) {
      el.classList.remove('pulse');
      void el.offsetWidth;
      el.classList.add('pulse');
    }
  }

  /**
   * A turn of ours has played: once its last gems have landed (see collected) the counters show the
   * match's numbers again. The timer is only for a flight that never reports back, and leaves the
   * count of flights alone while another turn of ours is playing.
   */
  played(lane: 0 | 1) {
    if (lane !== 0) return;
    clearTimeout(this.settle);
    this.settle = window.setTimeout(() => {
      if (this.h.playing(0) > 0) return;
      this.flying = this.flying.map(() => 0);
      this.render();
    }, 1600);
    if (this.still()) clearTimeout(this.settle);
  }

  resultLine(p: 0 | 1) {
    return `${Math.round(this.m.progress(p) * 100)}%`;
  }

  why() {
    return this.m.log[this.m.log.length - 1]?.t === 'end' ? "Time's up!" : 'Goals collected first!';
  }

  private goal(k: GoalKind) {
    return k.type === 'gem' ? this.m.config.goals.findIndex((g) => g.color === k.color) : -1;
  }

  collectTarget(k: GoalKind) {
    const i = this.goal(k);
    const img = this.goals[i]?.querySelector('img');
    if (!img || (this.shown[i] ?? 0) - (this.flying[i] ?? 0) <= this.m.left[this.h.you][i]) return null;
    this.flying[i]++;
    const r = img.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width };
  }

  collected(k: GoalKind) {
    const i = this.goal(k);
    if (i < 0) return;
    this.flying[i] = Math.max(0, (this.flying[i] ?? 0) - 1);
    this.shown[i] = Math.max(this.m.left[this.h.you][i], (this.shown[i] ?? 0) - 1);
    this.renderGoal(i, true);
    // The last one in, with no turn of ours still playing: back to the match's own numbers.
    if (this.still()) {
      clearTimeout(this.settle);
      this.render();
    }
  }

  private tickClock() {
    const m = this.m;
    const ms = timeLeft(m.clock, this.h.sinceGo());
    const el = $('race-timer');
    el.textContent = fmtClock(ms);
    el.classList.toggle('low', ms <= 20000 && !m.over);
    if (m.over) clearInterval(this.timer);
  }

  leave() {
    clearInterval(this.timer);
    clearTimeout(this.settle);
    $('race').classList.add('hidden');
  }
}

/**
 * Scramble: Take Turns' cards around the one shared board, both lit while the clock runs, and the
 * clock where Take Turns says whose turn it is.
 */
class ScrambleScreen extends TurnsScreen {
  private timer = 0;

  private get sm() {
    return this.h.match as ScrambleMatch;
  }

  enter() {
    super.enter();
    this.timer = window.setInterval(() => this.renderLine(), 250);
  }

  protected active() {
    return this.sm.canMove(this.h.you, this.h.sinceGo());
  }

  protected note() {
    return '';
  }

  protected line(): [string, boolean] {
    const m = this.sm;
    if (m.over) return ["Time's up!", false];
    // Lit like "Your turn!": in Scramble it is always your go.
    return [fmtClock(timeLeft(m.clock, this.h.sinceGo())), this.active()];
  }

  prompted() {}

  why() {
    return "Time's up!";
  }

  leave() {
    clearInterval(this.timer);
    super.leave();
  }
}
