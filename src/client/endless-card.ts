import { ENDLESS_ID, STAGES, stageAt } from '../logic/endless';
import type { EndlessRow } from '../net/protocol';
import { medal, ordinal, rowFace } from './daily-card';
import { art, esc } from './dom';
import type { Friends } from './friends';
import type { SaveData } from './save';
import { ONLINE } from './server';
import { winTitle } from './versus';

/** What the endless card needs from the app. */
export interface EndlessCardCtx {
  friends: Friends;
  save: SaveData;
  modal(html: string, actions: Record<string, () => unknown>): void;
  /** Starts a run. */
  play(): void;
}

/** This phone's best run, kept on the phone (the server's count, once it has one, if higher). */
export function endlessBest(save: SaveData, friends: Friends): number {
  const mine = friends.endless?.rows.find((r) => r.id === save.me.id)?.score ?? 0;
  return Math.max(save.best[ENDLESS_ID] ?? 0, mine);
}

/**
 * A stage's gem (0-based `stage`): a six-sided stone in the stage's own colour (style.css `.st1` to
 * `.st5`, the aurora's colours as the run climbs), gold-rimmed, its number on it. On the HUD, the
 * cards' ladders and the stage-up.
 */
export function stageGem(stage: number, cls = '') {
  const n = stage + 1;
  return `<svg class="stage-gem st${n}${cls ? ` ${cls}` : ''}" viewBox="0 0 48 52" role="img" aria-label="Stage ${n}"><path class="side" d="M24 6L42.200 16.500V37.500L24 48L5.800 37.500V16.500Z"/><path class="rim" d="M24 3L42.200 13.500V34.500L24 45L5.800 34.500V13.500Z"/><path class="stone" d="M24 8.500L37.400 16.250V31.750L24 39.500L10.600 31.750V16.250Z"/><path class="lit" d="M24 8.500L37.400 16.250L24 24L10.600 16.250Z"/><path class="shade" d="M37.400 16.250V31.750L24 39.500V24Z"/><path class="glint" d="M9 14.600L22.500 6.800"/><text x="24" y="32.200" text-anchor="middle">${n}</text></svg>`;
}

/** 15,000 as "15k", for a ladder's rungs. */
const short = (n: number) => (n % 1000 === 0 ? `${n / 1000}k` : n.toLocaleString());

/**
 * The stages as a ladder: a gem a stage with the score it begins at, lit as far as `score` has climbed,
 * and the way to the next one filled as far as the score is along it. With no score, only the start is lit.
 */
export function ladder(score: number) {
  const at = stageAt(score);
  const next = STAGES[at + 1];
  const along = next ? (score - STAGES[at].from) / (next.from - STAGES[at].from) : 0;
  return `<div class="endless-ladder" aria-hidden="true">${STAGES.map(
    (s, i) => `<span class="endless-step st${i + 1}${i <= at ? ' on' : ''}"${i === at ? ` style="--along:${(along * 100).toFixed(1)}%"` : ''}>${stageGem(i)}<small>${i ? short(s.from) : 'Start'}</small></span>`,
  ).join('')}</div>`;
}

/** What a stage makes harder than the one before it, in a few words each (from STAGES, so it stays true when they are tuned). */
export function stageNews(stage: number): string[] {
  const now = STAGES[stage];
  const was = STAGES[stage - 1];
  if (!was) return [];
  const news: string[] = [];
  if (now.colors > was.colors) news.push(now.colors === 6 ? 'A sixth colour joins' : 'A new colour joins');
  if (now.crates > was.crates) news.push(was.crates ? 'More crates rise' : 'Crates rise from the floor');
  if (now.deep > was.deep) news.push('Cascades must run longer');
  if (now.power < was.power || now.combo < was.combo || now.cascade < was.cascade) news.push('Moves are harder to earn');
  return news;
}

/**
 * Endless (src/logic/endless.ts): one board until the moves run out, moves earned back, the stages
 * climbing; each player's best run against the friends who played. Played bare, the run checked by
 * the server from its seed. Its look is the "Endless" section of style.css: the game's one night
 * without end, so its cards wear an aurora where Daily's wear a dawn, the stages are gems in the
 * aurora's colours, and the standings are the daily board's well and medals.
 */
export class EndlessCard {
  constructor(private ctx: EndlessCardCtx) {}

  /** The standings card: this player's best and how far up the stages it got, the friends who played, and Play. */
  show(done: () => void) {
    const best = endlessBest(this.ctx.save, this.ctx.friends);
    const rows = ONLINE ? this.rows() : [];
    const emblem = `<span class="endless-emblem"><img src="${art('endless')}" alt=""></span>`;
    this.ctx.modal(
      `
      <h2 class="outline">Endless</h2>
      <div class="endless-head">${emblem}${
        best
          ? `<span class="endless-best"><span class="label">Your best</span><b class="outline${best >= 1e6 ? ' long' : ''}">${best.toLocaleString()}</b></span>`
          : `<span class="endless-best"><span class="label">No run yet</span><b class="outline ask">How far can you go?</b></span>`
      }</div>
      ${
        // The rules, for a first run: three small pictures. After it, a line is enough.
        best
          ? ''
          : `<div class="endless-how">
        <span><i class="how-moves">20</i>moves to start</span>
        <span><i class="how-plus">+1</i>for power-ups, combos, long cascades</span>
        <span><i class="how-crate"><img src="${art('crate')}" alt=""></i>crates rise, stage by stage</span>
      </div>`
      }
      ${ladder(best)}
      ${best ? '<div class="endless-hint">Power-ups, combos and long cascades earn moves back.</div>' : ''}
      ${
        // With no game server there are no friends' runs to show.
        ONLINE
          ? `<div class="well daily-rows endless-rows">${
              rows.length ? rows.map((r, i) => this.row(r, i)).join('') : `<div class="daily-empty">${medal(1)}<span>No friend has a run yet.<b>Set the bar!</b></span></div>`
            }</div>`
          : ''
      }
      <div class="row"><button class="btn" data-act="play">Play</button><button class="btn btn-ghost" data-act="back">Back</button></div>`,
      { play: () => this.ctx.play(), back: done },
    );
  }

  /**
   * The card after a run: its score beside the gem of the stage it reached, the ladder with how far
   * along it ended, the best (or by how much this beat it), and the place among friends with the
   * friend to catch next.
   */
  result(score: number, stage: number, wasBest: number, done: () => void) {
    const me = this.ctx.save.me.id;
    const best = Math.max(score, wasBest);
    const others = this.rows().filter((r) => r.id !== me);
    const ahead = others.filter((r) => r.score > best);
    const place = 1 + ahead.length;
    const fresh = score > wasBest;
    const title = fresh ? 'New best!' : 'Out of moves';
    const next = STAGES[stage + 1];
    const chase = ahead[ahead.length - 1];
    this.ctx.modal(
      `
      ${fresh ? winTitle(title) : `<h2 class="outline">${title}</h2>`}
      <div class="endless-run${fresh ? ' fresh' : ''}">
        <span class="endless-reached">${stageGem(stage, 'big')}</span>
        <span class="endless-best"><span class="label">This run</span><b class="outline${score >= 1e6 ? ' long' : ''}">${score.toLocaleString()}</b></span>
      </div>
      ${ladder(score)}
      <div class="endless-hint">${next ? `<b>${Math.max(1, next.from - score).toLocaleString()}</b> more for Stage ${stage + 2}` : 'The top stage!'}</div>
      ${fresh ? (wasBest ? `<div class="endless-note gold"><span>Your best by <b>${(score - wasBest).toLocaleString()}</b></span></div>` : '') : `<div class="endless-note"><span>Your best <b>${best.toLocaleString()}</b></span></div>`}
      ${
        others.length
          ? `<div class="endless-place">${medal(place, place > 3 ? ordinal(place) : String(place))}<span class="endless-chase">${
              chase ? `<b>${(chase.score - best + 1).toLocaleString()}</b> to pass <em>${esc(chase.name)}</em>` : `<img src="${art('crown')}" alt="">You lead your friends!`
            }</span></div>`
          : ''
      }
      <div class="row"><button class="btn btn-ghost" data-act="again">Play again</button><button class="btn" data-act="ok">OK</button></div>`,
      { ok: done, again: () => this.ctx.play() },
    );
  }

  /** This player and the friends who played, best first (this phone's own best as it knows it). */
  private rows(): EndlessRow[] {
    const { save, friends } = this.ctx;
    const me = save.me.id;
    const rows = (friends.endless?.rows ?? []).filter((r) => r.id !== me);
    const best = endlessBest(save, friends);
    if (best) rows.push({ id: me, name: save.name, score: best });
    return rows.sort((a, b) => b.score - a.score);
  }

  /** A row of the standings: the daily board's (medal, face, name, score), with the stage the run reached under its score. */
  private row(r: EndlessRow, i: number) {
    const mine = r.id === this.ctx.save.me.id;
    const face = rowFace(this.ctx.save, this.ctx.friends, r);
    const stage = stageAt(r.score) + 1;
    return `<div class="daily-row${i === 0 ? ' first' : ''}${mine ? ' mine' : ''}">${medal(i + 1)}${face}<b class="daily-name">${mine ? 'You' : esc(r.name)}</b><span class="daily-score-of">${r.score.toLocaleString()}<small class="st${stage}">Stage ${stage}</small></span></div>`;
  }
}
