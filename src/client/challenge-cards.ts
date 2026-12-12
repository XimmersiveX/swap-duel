import { outcome, type Run, type RunResult } from '../logic/challenge';
import type { ChallengeView } from '../net/protocol';
import { esc } from './dom';
import { faceSvg } from './face';
import type { Friends } from './friends';
import type { SaveData } from './save';
import { NOT_CONNECTED } from './versus';

/** What the challenge cards need from the app. */
export interface ChallengeCardsCtx {
  friends: Friends;
  save: SaveData;
  modal(html: string, actions: Record<string, () => unknown>): void;
  toast(text: string): void;
  /** Plays challenge `c` (its level, on its seed). */
  play(c: ChallengeView): void;
}


/** "2 tries left", or `none` with none. */
export const leftText = (n: number, none = '') => (n > 0 ? `${n} ${n === 1 ? 'try' : 'tries'} left` : none);

/** A score as a challenge or the daily board shows it: the points, and "not won" for a level not won (out of moves, or given up). */
export const scoreOf = (r: RunResult) => `${r.score.toLocaleString()}${r.won ? '' : ' <small>(not won)</small>'}`;

/** A friend's face, small, if this phone knows it. */
export function faceOf(friends: Friends, id: string) {
  const p = friends.get(id)?.profile;
  return p ? faceSvg(p.face, 'face face-small') : '';
}

/**
 * Challenges between friends (src/net/challenges.ts): after winning a level, send that same board to
 * a friend; they play it from home's Challenges, and both see who did better. The friend gets a few
 * tries (CHALLENGE_TRIES) and their best counts, with no tray power-ups and no bought moves.
 */
/** A challenge waiting for this player: mine answered, or theirs not played yet. */
export const isWaiting = (c: ChallengeView) => c.mine === !!c.reply;

export class ChallengeCards {
  constructor(private ctx: ChallengeCardsCtx) {}

  /** What waits for this player: challenges to play, and answers to their own not yet put away. */
  get waiting(): number {
    return this.ctx.friends.challenges.filter(isWaiting).length;
  }

  /** Picks a friend to challenge with `run` (a level just won); `back` when done or turned back. */
  pick(run: Run, back: () => void) {
    const list = this.ctx.friends.list;
    this.ctx.modal(
      `
      <h2 class="outline">Challenge a friend</h2>
      <div class="sub">They play the same board as you, Level ${run.level}. Best score wins!</div>
      <div class="friends well challenge-pick">${list
        .map((f) => `<button class="friend friend-who" data-act="to:${f.id}">${f.profile ? faceSvg(f.profile.face, 'face face-small') : ''}<span class="friend-name">${esc(f.name)}</span></button>`)
        .join('')}</div>
      <div class="row"><button class="btn btn-ghost" data-act="back">Back</button></div>`,
      {
        ...Object.fromEntries(
          list.map((f) => [
            `to:${f.id}`,
            () => {
              if (!this.ctx.friends.challenge(f.id, f.name, run)) this.ctx.toast(NOT_CONNECTED);
              back();
            },
          ]),
        ),
        back,
      },
    );
  }

  /** The rows of the Challenges card (main.ts challengesCard; empty with none), and what their buttons do. `again` draws the card again. */
  section(again: () => void): { html: string; actions: Record<string, () => unknown> } {
    const list = this.ctx.friends.challenges;
    if (!list.length) return { html: '', actions: {} };
    const actions: Record<string, () => unknown> = {};
    const rows = list.map((c) => {
      const them = c.mine ? c.to : c.from;
      const face = faceOf(this.ctx.friends, them.id);
      const level = `<b class="challenge-level outline">Level ${c.level}</b>`;
      actions[`x:${c.id}`] = () => {
        this.ctx.friends.dismiss(c.id);
        again();
      };
      const x = `<button class="friend-x" data-act="x:${c.id}" aria-label="Put away">&times;</button>`;
      const left = c.left ?? 0;
      if (left > 0) actions[`go:${c.id}`] = () => this.ctx.play(c);
      if (!c.mine && !c.reply) {
        return `<div class="challenge new" data-challenge="${c.id}">${face}<span class="challenge-what">${level}<span>${esc(them.name)}: ${scoreOf(c)}</span></span>
          <button class="btn btn-small" data-act="go:${c.id}">Play</button></div>`;
      }
      if (c.mine && !c.reply) {
        return `<div class="challenge" data-challenge="${c.id}">${face}<span class="challenge-what">${level}<span>Sent to ${esc(them.name)}: ${c.passed ? 'they passed' : 'waiting'}</span></span>${x}</div>`;
      }
      const me = c.mine ? c : c.reply!;
      const other = c.mine ? c.reply! : c;
      const how = outcome(me, other);
      const verdict = { won: 'You won!', lost: `${esc(them.name)} won`, tie: 'A tie!' }[how];
      // Tries left: the best so far stands, and they may go again.
      const end = left > 0 ? `<button class="btn btn-small" data-act="go:${c.id}">Again</button>` : x;
      const best = left > 0 ? ` <small>(your best; ${leftText(left)})</small>` : '';
      return `<div class="challenge done ${how}" data-challenge="${c.id}">${face}<span class="challenge-what">${level}<span>You ${scoreOf(me)}${best} · ${esc(them.name)} ${scoreOf(other)}</span><b class="challenge-verdict">${verdict}</b></span>${end}</div>`;
    });
    return { html: `<div class="or label">challenges</div><div class="challenges well">${rows.join('')}</div>`, actions };
  }

  /**
   * The card after a try at challenge `c` (as it stood when the try began): this try against the
   * friend's score, and another try while any are left (their best counts).
   */
  result(c: ChallengeView, mine: RunResult, done: () => void) {
    const how = outcome(mine, c);
    const left = (c.left ?? 1) - 1;
    const title = { won: `You beat ${esc(c.from.name)}!`, lost: `${esc(c.from.name)} wins this one`, tie: 'A tie!' }[how];
    this.ctx.modal(
      `
      <h2 class="outline">${title}</h2>
      <div class="sub">Level ${c.level} challenge${left > 0 ? ` · ${leftText(left)}` : ''}</div>
      <div class="challenge-scores">
        <div class="challenge-side${how === 'won' ? ' ahead' : ''}">${faceSvg(this.ctx.save.face, 'face face-small')}<span class="label">You</span><b class="outline">${scoreOf(mine)}</b></div>
        <div class="challenge-side${how === 'lost' ? ' ahead' : ''}">${faceOf(this.ctx.friends, c.from.id)}<span class="label">${esc(c.from.name)}</span><b class="outline">${scoreOf(c)}</b></div>
      </div>
      <div class="row">${left > 0 ? '<button class="btn btn-ghost" data-act="again">Try again</button>' : ''}<button class="btn" data-act="ok">OK</button></div>`,
      // The server's list may not have this try yet: the next starts from the count here.
      { ok: done, again: () => this.ctx.play({ ...c, left }) },
    );
  }

}
