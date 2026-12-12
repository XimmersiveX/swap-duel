import { beats, type RunResult } from '../logic/challenge';
import { faceOf, leftText, scoreOf } from './challenge-cards';
import { DAILY_TRIES, dayAt } from '../logic/daily';
import type { DailyRow, DailyView } from '../net/protocol';
import { art, esc } from './dom';
import { faceSvg } from './face';
import type { Friends } from './friends';
import type { SaveData } from './save';
import { NOT_CONNECTED, winTitle } from './versus';

/** What the daily card needs from the app. */
export interface DailyCardCtx {
  friends: Friends;
  save: SaveData;
  modal(html: string, actions: Record<string, () => unknown>): void;
  toast(text: string): void;
  /** Plays the day's board (`d` as it stood when the try began). */
  play(d: DailyView): void;
}

const dateParts = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });

/** "Dec 10" for '2026-12-10' (the day is Chicago's; shown as a date, not converted). */
const dateOf = (day: string) => dateParts(day, { month: 'short', day: 'numeric' });

/** The day as a leaf off a tear-off calendar: the month on its head, the number on the page. */
export const leaf = (day: string) =>
  `<span class="daily-leaf" role="img" aria-label="${esc(dateOf(day))}"><span><i>${esc(dateParts(day, { month: 'short' }))}</i><b>${esc(dateParts(day, { day: 'numeric' }))}</b></span></span>`;

/** 1st, 2nd, 3rd, 4th ... 11th ... 21st. */
export const ordinal = (n: number) => `${n}${(n % 100 >= 11 && n % 100 <= 13) || n % 10 > 3 || n % 10 === 0 ? 'th' : ['st', 'nd', 'rd'][(n % 10) - 1]}`;

/** A place's medal: gold, silver, bronze, then a plain stud. */
export const medal = (place: number, text = String(place), cls = '') => `<b class="daily-medal${place <= 3 ? ` place-${place}` : ''}${cls}">${text}</b>`;

/** A standings row's face: this player's own, a friend's as this phone has it, or their initial. */
export const rowFace = (save: SaveData, friends: Friends, r: { id: string; name: string }) =>
  (r.id === save.me.id ? faceSvg(save.face, 'face face-small') : faceOf(friends, r.id)) || `<span class="face daily-noface">${esc(Array.from(r.name)[0] ?? '?')}</span>`;

const triesLeft = (n: number) => leftText(n, 'No tries left today');

/** The day's tries as a line of small suns, lit while left. */
export const pips = (left: number) => `<span class="daily-pips" aria-hidden="true">${Array.from({ length: DAILY_TRIES }, (_, i) => `<i${i < left ? ' class="on"' : ''}></i>`).join('')}</span>`;

/** The suns, and the words beside them. */
const tries = (left: number) => `<span class="daily-tries">${pips(left)}${triesLeft(left)}</span>`;

/**
 * The daily board (src/net/daily.ts): one board a day for everyone, from the first two worlds, a few
 * tries (DAILY_TRIES) with the best counting, against the friends who played it. No tray power-ups, no
 * bought moves, as with challenges. Its look is the "Daily board" section of style.css: a dawn over
 * the card, the day as a calendar leaf, the tries as suns, and medals down the standings.
 */
export class DailyCard {
  constructor(private ctx: DailyCardCtx) {}

  /** Whether today's board waits for this player, for the home button's badge: unplayed, or a new day since (by this phone's clock). */
  get waiting(): boolean {
    const d = this.ctx.friends.daily;
    return !!d && (d.left === DAILY_TRIES || d.day !== dayAt(Date.now()));
  }

  /** The standings card: today's board, who played it, and Play while tries are left. */
  show(done: () => void) {
    const d = this.ctx.friends.daily;
    if (!d) return this.ctx.toast(NOT_CONNECTED);
    const past = d.yesterday?.rows[0];
    const who = past && (past.id === this.ctx.save.me.id ? 'you' : esc(past.name));
    this.ctx.modal(
      `
      <h2 class="outline">Daily board</h2>
      <div class="daily-head">${leaf(d.day)}<span class="daily-today"><b class="outline">Level ${d.level}</b>${tries(d.left)}</span></div>
      <div class="well daily-rows">${
        d.rows.length
          ? d.rows.map((r, i) => this.row(r, i)).join('')
          : `<div class="daily-empty">${medal(1)}<span>Nobody has played it yet.<b>Be the first!</b></span></div>`
      }</div>
      ${past ? `<div class="daily-past"><span><img src="${art('crown')}" alt=""><span>${dateOf(d.yesterday!.day)}:</span><b>${who}</b><span>won with ${past.score.toLocaleString()}</span></span></div>` : ''}
      <div class="row">${d.left > 0 ? `<button class="btn" data-act="play">${d.left === DAILY_TRIES ? 'Play' : 'Try again'}</button>` : ''}<button class="btn btn-ghost" data-act="back">Back</button></div>`,
      { play: () => this.ctx.play(d), back: done },
    );
  }

  /**
   * The card after a try at `d` (as it stood when the try began): this try, the player's best, and where
   * that puts them among the friends who played.
   */
  result(d: DailyView, mine: RunResult, done: () => void) {
    const me = this.ctx.save.me.id;
    const was = d.rows.find((r) => r.id === me);
    const best = was && !beats(mine, was) ? was : mine;
    const others = d.rows.filter((r) => r.id !== me);
    const place = 1 + others.filter((r) => beats(r, best)).length;
    const left = d.left - 1;
    const title = !others.length ? 'Nice try!' : place === 1 ? 'You lead the day!' : `${ordinal(place)} of ${others.length + 1}`;
    const lead = others.length > 0 && place === 1;
    const fresh = best === mine;
    const plate = (label: string, r: RunResult, ahead: boolean, tag = '') =>
      `<div class="daily-score${ahead ? ' ahead' : ''}"><span class="label">${label}</span><b class="outline">${scoreOf(r)}</b>${tag}</div>`;
    this.ctx.modal(
      `
      ${lead ? winTitle(title) : `<h2 class="outline">${title}</h2>`}
      <div class="daily-place${lead ? ' lead' : ''}">${others.length ? medal(place, ordinal(place).replace(/(\D+)$/, '<small>$1</small>'), ' big') : leaf(d.day)}</div>
      <div class="sub daily-sub">Daily board · ${dateOf(d.day)}</div>
      <div class="daily-scores">
        ${plate('This try', mine, fresh, was && fresh ? '<em>New best!</em>' : '')}
        ${fresh ? '' : plate('Your best', best, true)}
      </div>
      <div class="daily-left">${tries(left)}</div>
      <div class="row">${left > 0 ? '<button class="btn btn-ghost" data-act="again">Try again</button>' : ''}<button class="btn" data-act="ok">OK</button></div>`,
      // The server's board, once it has counted this try; until then, the tries counted here.
      { ok: done, again: () => this.ctx.play(this.ctx.friends.daily?.day === d.day && this.ctx.friends.daily.left === left ? this.ctx.friends.daily : { ...d, left }) },
    );
  }

  private row(r: DailyRow, i: number) {
    const mine = r.id === this.ctx.save.me.id;
    const face = rowFace(this.ctx.save, this.ctx.friends, r);
    return `<div class="daily-row${i === 0 ? ' first' : ''}${mine ? ' mine' : ''}" data-daily="${esc(r.id)}">${medal(i + 1)}${face}<b class="daily-name">${mine ? 'You' : esc(r.name)}</b><span class="daily-score-of">${scoreOf(r)}</span></div>`;
  }
}
