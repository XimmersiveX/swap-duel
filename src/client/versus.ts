import { samePos } from '../logic/board';
import { MatchCopy } from '../logic/copy';
import { rulesFingerprint } from '../logic/fingerprint';
import type { TurnResult } from '../logic/engine';
import { MODE_NAMES, fmtClock, forfeiter, type Applied, type Match, type Mode, type Move, type Step } from '../logic/modes';
import { SCRAMBLE_DEFAULT } from '../logic/scramble';
import { TURNS_DEFAULT } from '../logic/versus';
import { WORLDS } from '../logic/levels';
import { NAME_MAX, ROOM_LENGTH, emptyReport, isRoomCode, type Face, type Picks, type TouchReport, type Seat, type ServerMsg, type StateMsg, type Status, type PublicStats } from '../net/protocol';
import type { Sfx } from './audio';
import type { GoalKind } from '../logic/game';
import type { BoardView } from './boardView';
import { $, esc } from './dom';
import { PART_LABELS, faceSvg, partCount } from './face';
import type { Friends, Invite } from './friends';
import { COMPUTER_NAME, COMPUTER_PROFILE, LocalLink } from './local';
import { Net, type Link } from './net';
import { myProfile, randomFace, recordMatch, type SaveData } from './save';
import { SCREENS, type ModeScreen, type ScreenHost } from './screens';
import { ONLINE } from './server';

/** What the two-player screens need from the rest of the client (main.ts). */
export interface VersusCtx {
  view: BoardView;
  /** The small second board (Race shows the other player's board live). */
  themView: BoardView;
  sfx: Sfx;
  save: SaveData;
  friends: Friends;
  store(): void;
  /** Shows a card; `kind` is a class the card wears while it shows this (style.css lays some cards out by it). */
  modal(html: string, actions: Record<string, () => unknown>, kind?: string): void;
  closeModal(): void;
  /** Whether a card is showing. */
  modalOpen(): boolean;
  /** Whether the rest of the app has something up that an invite card mustn't cover (a level, a card of its own). */
  busy(): boolean;
  toast(text: string): void;
  showHome(): void;
  /** The settings card; `back` runs when it closes. */
  settings(back: () => void): void;
  /** Shows the board canvas (and starts drawing) for a match. */
  /** The match's board is up (its mode picks the music). */
  showStage(mode: Mode): void;
  /** A room opened or closed: the music follows (main.ts syncMusic). */
  syncMusic(): void;
}

const tokenKey = (room: string) => `swap-duel/room/${room}`;
/** The room of the match this phone is in on the game server, so reopening the app goes back to it. */
const CURRENT_KEY = 'swap-duel/current';
/** The room this phone shares with a friend until it leaves it (that friend's Play goes back to it). */
const ROOM_KEY = 'swap-duel/room';

/** The room this phone shares with a friend: its code and the friend's public id. */
interface MyRoom {
  code: string;
  themId: string;
}
/** A friend to ask to play once this phone is in the room (Play on the friends list). */
type Ask = { id: string; name: string };
export const NOT_CONNECTED = 'Not connected: try again in a moment.';

/** The modes in the Multiplayer menu, in order, and what each card says. */
const MODES_SHOWN: Mode[] = ['turns', 'race', 'scramble'];

/**
 * Scramble (ADR 0004): how far behind the server's chain the board plays, in ms. A move joining the
 * chain comes with its time in it; one that gets here after the board has played past that time is
 * late (it plays from a little back). The board starts `start` behind, and each late move puts it
 * that late plus `margin` behind, up to `max`, so a phone on a jittery network settles where its
 * moves come in time.
 */
const SCRAMBLE_BUFFER = { start: 60, margin: 20, max: 250 };

/** A friend's Play button for their status: its words, blue when it asks, off when they're away. */
const playButton = (status: Status) => ({
  text: status === 'online' ? 'Play' : status === 'busy' ? 'Ask to play' : 'Offline',
  blue: status === 'busy',
  off: status === 'offline',
});
/** The mode cards (each button's data-act is its mode); `extra` adds classes or a badge per card. */
const modeCards = (extra: (m: Mode) => { cls?: string; badge?: string } = () => ({})) =>
  MODES_SHOWN.map((m) => {
    const { cls = '', badge = '' } = extra(m);
    return `<button class="mode-card${cls}" data-act="${m}"><b class="outline">${MODE_NAMES[m]}</b>
          <span>${BLURBS[m]}</span>${badge}</button>`;
  }).join('');
/** One action per mode card. */
const modeActions = (fn: (m: Mode) => unknown) => Object.fromEntries(MODES_SHOWN.map((m) => [m, () => fn(m)]));
const BLURBS: Record<Mode, string> = {
  turns: `One board, take turns. Highest score after ${TURNS_DEFAULT.movesEach} moves each wins.`,
  race: 'Same board each, both at once. First to collect the gems wins; combos send crates!',
  scramble: `One board, both at once! Highest score when the ${fmtClock(SCRAMBLE_DEFAULT.timeLimitMs)} is up wins.`,
};

/** A player's stats as a card shows them (a friend's card, and this player's own Profile). */
function statsBlock(st: PublicStats) {
  const stat = (label: string, value: string) => `<div class="stat"><span class="label">${label}</span><b class="outline">${value}</b></div>`;
  return `<div class="stats">
        ${stat('Matches won', `${st.won} of ${st.played}`)}
        ${stat('Stars', `${st.stars}`)}
        ${stat('Reached', esc(WORLDS[st.world]?.name ?? WORLDS[0].name))}
        ${stat('Best Race', st.bestRace ? st.bestRace.toLocaleString() : '–')}
        ${stat('Best Scramble', st.bestScramble ? st.bestScramble.toLocaleString() : '–')}
      </div>`;
}

/** A player in a room's line-up: their face (SVG), a light (lit while they're here) and their name. */
const chip = (face: string, name: string, here = true) =>
  `<span class="chip${here ? '' : ' away'}">${face}<i class="dot${here ? ' on' : ''}"></i><span>${esc(name)}</span></span>`;

/** Keeps or removes a value. (Storage may be full or blocked: then the app just won't remember it.) */
function store(key: string, value: string | null) {
  try {
    if (value !== null) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Not worth interrupting a game for.
  }
}

/** The room this phone is in on the game server, if any (a friend's Play goes back to it). */
export function myRoom(): MyRoom | null {
  try {
    const r = JSON.parse(localStorage.getItem(ROOM_KEY) ?? 'null') as MyRoom | null;
    return r && isRoomCode(r.code) ? r : null;
  } catch {
    return null;
  }
}

/** A card's title for a win: the ribbon in its festive colours, with a gleam (em) and six sparks (i) for style.css to move. */
export function winTitle(text: string) {
  return `<h2 class="outline festive">${text}<em></em>${'<i></i>'.repeat(6)}</h2>`;
}

/**
 * Two-player games on the phone, for every mode. The server decides; this phone keeps its own copy of
 * the match (same seed, same steps, same engine), applies every step the moment it arrives, and
 * animates it afterwards. Its own moves are applied at once and confirmed when the server echoes
 * them; when nothing of its own is unconfirmed, it compares the server's hash and resyncs if they
 * differ. Animations run in one queue per board, so in Race neither board waits for the other.
 * What differs between modes (HUD, layout, result line) is the mode's screen, in
 * screens.ts.
 */
export class Versus {
  private net: Link | null = null;
  private room: string | null = null;
  private you: 0 | 1 = 0;
  /** This phone's copy of the match (with what the server has confirmed of it). */
  private copy: MatchCopy | null = null;
  private seats: [Seat, Seat | null] = [{ name: '', connected: false }, null];
  /**
   * What to send when the connection opens: create a room, or (re)join one (resumed: the one the app
   * was closed in, or the room shared with a friend whose Play was tapped).
   */
  private want: { t: 'create'; mode?: Mode; ask?: Ask } | { t: 'join'; room: string; resumed?: boolean; ask?: Ask } | null = null;
  /** What each player wants to play next (between matches). */
  private picks: Picks = [null, null];
  /** Whether the room screen is showing (redrawn when the picks or seats change). */
  private inRoom = false;
  /** What this phone saw this match (touches it couldn't use, jumps, lag), reported when it ends. */
  private touches: TouchReport = emptyReport();
  /** When this player's own moves started holding the board (null: none playing). */
  private ownSince: number | null = null;
  /** The seed of the match whose touches were last reported (once per match). */
  private reported: number | null = null;
  /** The room a shared link opened, so joining it (now or after the name prompt) says so. */
  private linkRoom: string | null = null;
  /** The friend asked to this room (whose "not now" is expected), by name. */
  private asked: string | null = null;
  /** A friend's invite that came during a match, shown once it is over. */
  private queued: Invite | null = null;
  private queues: [Promise<void>, Promise<void>] = [Promise.resolve(), Promise.resolve()];
  /** The mode's part of the screen, while on the board (null off it). */
  private screen: ModeScreen | null = null;
  /** The countdown's banners, cancelled if the match goes away first. */
  private countdownTimers: number[] = [];
  /** Steps still to be played back, per lane (0: this player's board, 1: the opponent's in Race). */
  private playing: [number, number] = [0, 0];
  /** Of those, this player's own moves (they hold the board: Take Turns). */
  private mine = 0;
  /**
   * Race (ADR 0003): the latest playback of each lane's chain on the clock. A move joining a chain
   * replaces it (BoardView.playChain); what follows the chain (its rest, crates) waits for it.
   */
  private chainDone: [Promise<boolean>, Promise<boolean>] = [Promise.resolve(true), Promise.resolve(true)];
  /** Scramble: chains started this match; the playback that ends the latest one syncs the board. */
  private chains = 0;
  /** Scramble: how far behind the server's chain the board plays (SCRAMBLE_BUFFER). */
  private buffer = SCRAMBLE_BUFFER.start;
  /** Scramble: our moves sent and not back yet, each with what puts its swap back if refused (none: a tap). */
  private sent: ({ unshow?: (why: string) => void })[] = [];

  /** What the mode's screen sees of this session. */
  private host: ScreenHost;

  constructor(private ctx: VersusCtx) {
    const self = this;
    this.host = {
      ctx,
      get you() {
        return self.you;
      },
      get them() {
        return self.them;
      },
      get match() {
        return self.match!;
      },
      seat: (p) => this.seats[p],
      name: (p) => this.name(p),
      sinceGo: () => this.copy?.sinceGo() ?? null,
      playing: (lane) => this.playing[lane],
    };
  }

  get active() {
    return this.net !== null;
  }

  private get match(): Match | null {
    return this.copy?.match ?? null;
  }

  private get them() {
    return (1 - this.you) as 0 | 1;
  }

  // --- starting --------------------------------------------------------------------------------

  /** "Multiplayer": play with friends, or play the computer (only the computer with no game server). */
  menu() {
    if (!ONLINE) return this.computerMenu();
    this.ctx.modal(
      `
      <h2 class="outline">Multiplayer</h2>
      <div class="row"><button class="btn btn-orange" data-act="friends">Play with friends</button></div>
      <div class="row"><button class="btn btn-blue" data-act="cpu">Play the computer</button></div>
      <div class="row"><button class="btn btn-ghost" data-act="back">Back</button></div>`,
      { friends: () => this.friendsMenu(), cpu: () => this.computerMenu(), back: () => {} },
    );
  }

  /** Against the computer: you and it at the top, as in a room, then a game to pick. */
  private computerMenu() {
    const me = this.ctx.save.name || 'Player 1';
    this.ctx.modal(
      `
      <h2 class="outline">You &amp; ${COMPUTER_NAME}</h2>
      <div class="room-people">
        ${chip(faceSvg(this.ctx.save.face, 'face face-small'), me)}
        <b class="vs outline">vs</b>
        ${chip(faceSvg(COMPUTER_PROFILE.face, 'face face-small'), COMPUTER_NAME)}
      </div>
      <div class="sub room-status">Pick a game.</div>
      <div class="mode-pick room-pick">${modeCards()}</div>
      <div class="row"><button class="btn btn-ghost" data-act="back">Back</button></div>`,
      { ...modeActions((mode) => this.playComputer(mode)), back: () => (ONLINE ? this.menu() : undefined) },
    );
  }

  /**
   * "Play with friends": a new room to invite someone to by link, a code to join, then friends (play
   * one who's online). A room opens with no game yet: both pick there. (Name and face: profile().)
   */
  friendsMenu(code = '') {
    const list = this.ctx.friends.list;
    this.ctx.modal(
      `
      <h2 class="outline" id="vs-play-friends">Play with friends</h2>
      <div class="row"><button class="btn btn-orange" data-act="invite">Invite with a link</button></div>
      <div class="or label">or join with a code</div>
      <div class="row join-row">
        <input id="vs-code" maxlength="${ROOM_LENGTH}" autocapitalize="characters" autocomplete="off" placeholder="ABCD" value="${esc(code)}">
        <button class="btn btn-blue" data-act="join">Join</button>
      </div>
      ${
        list.length
          ? `<div class="or label">your friends</div><div class="friends well" id="vs-friends">${list
              .map(
                (f) => `<div class="friend" data-friend="${f.id}"><i class="dot"></i><button class="friend-who" data-act="card:${f.id}">${f.profile ? faceSvg(f.profile.face, 'face face-small') : ''}<span class="friend-name">${esc(f.name)}</span></button>
              <button class="btn btn-small" data-act="play:${f.id}"></button>
              <button class="friend-x" data-act="rm:${f.id}" aria-label="Remove ${esc(f.name)}">&times;</button></div>`,
              )
              .join('')}</div>`
          : ''
      }
      <div class="row"><button class="btn btn-ghost" data-act="back">Back</button></div>`,
      {
        invite: () => this.start({ t: 'create' }),
        ...Object.fromEntries(list.flatMap((f) => [
          [`card:${f.id}`, () => this.friendCard(f.id)],
          [`play:${f.id}`, () => this.playFriend(f.id)],
          [`rm:${f.id}`, () => this.confirmRemove(f.id)],
        ])),
        join: () => {
          const room = $<HTMLInputElement>('vs-code').value.trim().toUpperCase();
          if (room.length === ROOM_LENGTH) this.start({ t: 'join', room });
          else this.friendsMenu(room);
        },
        back: () => this.menu(),
      },
    );
    this.paintFriends();
  }

  /** Shows each friend's status on the Play with friends card, if it is showing (called again when one changes). */
  paintFriends() {
    const el = document.getElementById('vs-friends');
    if (!el || !this.ctx.modalOpen()) return;
    for (const row of el.querySelectorAll<HTMLElement>('[data-friend]')) {
      const status = this.ctx.friends.statusOf(row.dataset.friend!);
      row.querySelector('.dot')!.className = `dot ${status}`;
      const b = row.querySelector<HTMLButtonElement>('.btn')!;
      const look = playButton(status);
      b.textContent = look.text;
      b.disabled = look.off;
      b.classList.toggle('btn-blue', look.blue);
    }
  }

  /**
   * Play with a friend: in the room already shared with them (asking them back to it), or in a new
   * one, where both pick the game. They get "… wants to play" if their app is open.
   */
  private playFriend(id: string) {
    const f = this.ctx.friends.list.find((x) => x.id === id);
    if (!f) return;
    const ask = { id, name: f.name };
    const shared = myRoom();
    if (shared?.themId === id) return this.start({ t: 'join', room: shared.code, resumed: true, ask });
    this.start({ t: 'create', ask });
  }

  /**
   * Profile (from home and from Settings): this player's face (tap it for the face builder) and name, as friends and
   * opponents see them, and their stats as friends see them on their card. Done keeps the name and
   * runs `done`. `reset`, if given, offers Reset progress (it asks first, and comes back here if the
   * player keeps their progress).
   */
  profile(done: () => void, reset?: (back: () => void) => void) {
    const again = () => this.profile(done, reset);
    // Every way out keeps the name typed so far.
    const then = (next: () => void) => () => {
      this.rememberName();
      next();
    };
    const { save } = this.ctx;
    this.ctx.modal(
      `
      <h2 class="outline">Profile</h2>
      <div class="you-row">
        <button class="face-edit porthole" data-act="face" aria-label="Your face">${faceSvg(save.face)}</button>
        <label class="field"><span class="label">Your name</span>
          <input id="vs-name" maxlength="${NAME_MAX}" autocomplete="nickname" placeholder="Player" value="${esc(save.name)}"></label>
      </div>
      ${statsBlock(myProfile(save).stats)}
      <div class="row"><button class="btn" data-act="done">Done</button></div>
      ${reset ? '<div class="row toggle"><button class="btn btn-ghost" data-act="reset">Reset progress</button></div>' : ''}`,
      {
        face: then(() => this.faceBuilder(again)),
        reset: then(() => reset?.(again)),
        done: then(done),
      },
    );
  }

  /**
   * The face builder: the face as it is now, and a row of choices for each part (each shown on the
   * face itself). Changes are kept at once; Done runs `done`. `face` is the one being edited (a copy
   * until kept).
   */
  private faceBuilder(done: () => void, face: Face = { ...this.ctx.save.face }) {
    const keep = (f: Face) => {
      this.ctx.save.face = f;
      this.ctx.store();
      this.faceBuilder(done, f);
    };
    const choices = PART_LABELS.map(
      ({ key, label }) => `<div class="face-part"><span class="label">${label}</span><div class="face-choices">${Array.from(
        { length: partCount(key) },
        (_, i) => `<button class="face-choice${face[key] === i ? ' on' : ''}" data-act="${key}:${i}">${faceSvg({ ...face, [key]: i }, 'face face-small')}</button>`,
      ).join('')}</div></div>`,
    ).join('');
    this.ctx.modal(
      `
      <h2 class="outline">Your face</h2>
      <div class="face-preview porthole">${faceSvg(face, 'face face-big')}</div>
      ${choices}
      <div class="row">
        <button class="btn btn-blue" data-act="shuffle">Shuffle</button>
        <button class="btn" data-act="done">Done</button>
      </div>`,
      {
        ...Object.fromEntries(PART_LABELS.flatMap(({ key }) => Array.from({ length: partCount(key) }, (_, i) => [`${key}:${i}`, () => keep({ ...face, [key]: i })]))),
        shuffle: () => keep(randomFace()),
        done: () => {
          // Friends with the app open see the new face.
          this.ctx.friends.announce();
          done();
        },
      },
    );
  }

  /** A friend's card: their face and stats as last seen, and this phone's record against them. */
  private friendCard(id: string) {
    const f = this.ctx.friends.list.find((x) => x.id === id);
    if (!f) return this.friendsMenu();
    const st = f.profile?.stats;
    const status = this.ctx.friends.statusOf(id);
    const play = playButton(status);
    const h2h = MODES_SHOWN
      .map((m) => {
        const [w, l] = f.h2h?.[m] ?? [0, 0];
        return `<div class="h2h-row" data-mode="${m}" aria-label="${MODE_NAMES[m]}: You ${w} – ${l} ${esc(f.name)}"><span class="label">${MODE_NAMES[m]}</span><b class="outline${w > l ? ' ahead' : ''}">${w}</b><i>–</i><b class="outline${l > w ? ' ahead' : ''}">${l}</b></div>`;
      })
      .join('');
    this.ctx.modal(
      `
      <h2 class="outline">${esc(f.name)}</h2>
      ${f.profile ? `<div class="face-preview porthole">${faceSvg(f.profile.face, 'face face-big')}</div>` : ''}
      <div class="friend-status ${status}"><i class="dot ${status}"></i>${status === 'online' ? 'Online' : status === 'busy' ? 'Playing a match' : 'Offline'}</div>
      <div class="h2h well">
        <div class="h2h-head"><span></span><span class="h2h-who">${faceSvg(this.ctx.save.face, 'face face-small')}<span class="label">You</span></span><i></i><span class="h2h-who">${f.profile ? faceSvg(f.profile.face, 'face face-small') : ''}<span class="label">${esc(f.name)}</span></span></div>
        ${h2h}
      </div>
      ${
        st
          ? statsBlock(st)
          : `<div class="sub">Their stats show once you've both played on the new version.</div>`
      }
      <div class="row">
        <button class="btn${play.blue ? ' btn-blue' : ''}" data-act="play"${play.off ? ' disabled' : ''}>${play.text}</button>
        <button class="btn btn-ghost" data-act="back">Back</button>
      </div>`,
      { play: () => this.playFriend(id), back: () => this.friendsMenu() },
    );
  }

  /** Remove a friend (they come back if you share a room again). */
  private confirmRemove(id: string) {
    const f = this.ctx.friends.list.find((x) => x.id === id);
    if (!f) return this.friendsMenu();
    this.ctx.modal(
      `<h2 class="outline">Remove ${esc(f.name)}?</h2>
      <div class="sub">They leave your friends list. Play together again and they're back.</div>
      <div class="row"><button class="btn" data-act="keep">Keep</button></div>
      <div class="row"><button class="btn btn-ghost" data-act="remove">Remove</button></div>`,
      {
        keep: () => this.friendsMenu(),
        remove: () => {
          this.ctx.friends.remove(id);
          this.friendsMenu();
        },
      },
    );
  }

  // --- invites from friends ----------------------------------------------------------------------

  /**
   * A friend asks to play: a card now, or once the match, level or card in the way is done (`idle`).
   * Returns whether the card shows.
   */
  invited(inv: Invite): boolean {
    if (inv.room === this.room) return false; // already here together
    // The card replaces whatever shows: a name being typed in Profile is kept first.
    this.rememberName();
    if (this.waitForIdle()) {
      this.queued = inv;
      this.ctx.toast(`${inv.from.name} wants to play!${this.inPlay ? ' (after this game)' : ''}`);
      return false;
    }
    this.ctx.sfx.coin();
    this.ctx.modal(
      `<h2 class="outline invite" id="vs-invite" data-room="${inv.room}">${esc(inv.from.name)} wants to play!<em></em></h2>
      <div class="invite-call" aria-hidden="true"><span></span><span></span><img src="/art/invite-friend.svg" alt=""><i class="dot online"></i></div>
      ${inv.mode ? `<div class="sub invite-mode" data-mode="${inv.mode}">${MODE_NAMES[inv.mode]}</div>` : ''}
      <div class="row"><button class="btn invite-join" data-act="join">Join</button></div>
      <div class="row"><button class="btn btn-ghost" data-act="no">Not now</button></div>`,
      {
        join: () => this.start({ t: 'join', room: inv.room }),
        no: () => {
          this.ctx.friends.decline(inv.room);
          if (this.inRoom) this.roomScreen();
        },
      },
    );
    return true;
  }

  /** The room of the invite card showing, if one is (another card may have replaced it). */
  private inviteShowing(): string | null {
    const el = document.getElementById('vs-invite');
    return el && this.ctx.modalOpen() ? el.dataset.room! : null;
  }

  /** The invite to `room` is gone (the room closed, or this phone joined it). */
  uninvited(room: string) {
    if (this.queued?.room === room) this.queued = null;
    if (this.inviteShowing() !== room) return;
    if (this.inRoom) this.roomScreen();
    else this.ctx.closeModal();
  }

  /** The friend asked to this room said not now (or their app wasn't open). */
  declined(room: string, name: string) {
    if (room !== this.room) return;
    const who = this.asked ?? name;
    this.asked = null;
    this.ctx.toast(name ? `${name} can't play right now.` : `${who || 'Your friend'} isn't in the app right now.`);
    // A room made just for them: nobody else is coming (leaving closes it), so back to the friends list.
    if (!this.seats[1]) {
      this.leave();
      this.friendsMenu();
    }
  }

  /** In a match with someone (not just waiting for one to join), or the app's level or card is up. */
  private waitForIdle() {
    return (this.inPlay && !!this.seats[1]) || this.ctx.busy();
  }

  /** Nothing in the way now (home, the room screen, a card closed): a queued invite shows. */
  idle(): boolean {
    const inv = this.queued;
    if (!inv || this.waitForIdle()) return false;
    this.queued = null;
    return this.invited(inv);
  }

  /** Opened from a shared link (?room=CODE). Whether it is joining (not with no game server). */
  joinFromLink(room: string): boolean {
    if (!ONLINE) return false;
    this.linkRoom = room;
    if (this.ctx.save.name) this.start({ t: 'join', room });
    else this.profile(() => this.start({ t: 'join', room }));
    return true;
  }

  /**
   * Opened without a link: if the app was closed (or swiped away) in a match on the game server,
   * go back to it. If that match is gone, the server says so and this goes home. Whether there was one.
   */
  resume(): boolean {
    if (!ONLINE) return false;
    let room: string | null = null;
    try {
      room = localStorage.getItem(CURRENT_KEY);
    } catch {
      // Storage blocked: nothing to go back to.
    }
    if (!isRoomCode(room)) return false;
    this.start({ t: 'join', room, resumed: true });
    return true;
  }

  /** Remembers or forgets this phone's room, for a friend's Play to go back to it. */
  private setMyRoom(r: MyRoom | null) {
    store(ROOM_KEY, r && JSON.stringify(r));
  }

  /** This room is gone for this phone: a friend's Play stops going back to it (if it was this one). */
  private forgetRoom() {
    if (myRoom()?.code === this.room) this.setMyRoom(null);
  }

  /** Remembers or forgets the match in play, for resume(). */
  private setCurrentRoom(room: string | null) {
    store(CURRENT_KEY, room);
  }

  private rememberName() {
    const input = document.getElementById('vs-name') as HTMLInputElement | null;
    if (!input) return;
    const name = input.value.trim().slice(0, NAME_MAX);
    if (name === this.ctx.save.name) return;
    this.ctx.save.name = name;
    this.ctx.store();
    this.ctx.friends.announce();
  }

  /** A game of `mode` against the computer: the lobby runs in the page, with the computer in seat 1. */
  private playComputer(mode: Mode) {
    this.leave(false);
    this.want = { t: 'create', mode };
    this.net = new LocalLink(mode, (m) => this.onMessage(m), () => this.hello());
    this.ctx.syncMusic();
  }

  /** Opens the line to the game server and sends `want`. */
  private start(want: NonNullable<Versus['want']>) {
    this.leave(false);
    this.want = want;
    this.ctx.modal(`<h2 class="outline">Connecting…</h2><div class="sub">Finding the game server.</div>
      <div class="row"><button class="btn btn-ghost" data-act="cancel">Cancel</button></div>`, { cancel: () => this.leave() });
    this.net = new Net(
      (m) => this.onMessage(m),
      () => this.hello(),
      (up) => this.showOnline(up),
    );
    this.ctx.syncMusic();
    // Worked out (once) while the socket connects, so the hello doesn't wait on it.
    rulesFingerprint();
  }

  /** On every (re)connect: create, or join with this phone's token for the room. */
  private hello() {
    const name = this.ctx.save.name;
    const room = this.room ?? (this.want?.t === 'join' ? this.want.room : null);
    // A first join of the room a shared link opened says so (a count for the server; not on a reconnect).
    const via = !this.room && room === this.linkRoom ? 'link' : undefined;
    // Only the game server checks the rules; the page's own lobby (vs the computer) runs this build.
    const server = this.net instanceof Net;
    const rules = server ? rulesFingerprint() : undefined;
    // Who this phone is, so the other player can keep it as a friend (not for the computer).
    const me = server ? this.ctx.save.me : undefined;
    const profile = myProfile(this.ctx.save);
    if (room) this.net!.send({ t: 'join', room, name, token: localStorage.getItem(tokenKey(room)) ?? undefined, via, rules, me, profile });
    else if (this.want?.t === 'create') this.net!.send({ t: 'create', name, mode: this.want.mode, rules, me, profile });
  }

  /**
   * The server plays newer rules than this page: reload (the room is in the address, so it rejoins).
   * If the reload brought back the same old page (an old copy cached somewhere), say so instead of
   * reloading forever.
   */
  outdated() {
    const key = 'swap-duel-outdated';
    const rules = rulesFingerprint();
    if (sessionStorage.getItem(key) !== rules) {
      sessionStorage.setItem(key, rules);
      return location.reload();
    }
    this.ctx.modal(`<h2 class="outline">New version</h2><div class="sub">The game has been updated. Close it and open it again to play.</div>
      <div class="row"><button class="btn" data-act="ok">OK</button></div>`, { ok: () => this.leave() });
  }

  /**
   * Leaves the room for good: the server closes it (giving up any match in play) and tells the other
   * player. A game against the computer just ends.
   */
  leaveRoom() {
    // Offline, the server would never hear of it and the room would linger for the other player.
    if (this.net && !this.net.send({ t: 'leave' })) return this.ctx.toast(NOT_CONNECTED);
    this.forgetRoom();
    this.leave();
  }

  /**
   * Goes home, staying in the room: the server keeps this phone's seat, and the friend's Play (or
   * the link) leads back. A room nobody has come to is closed instead: there is no way back to it,
   * and its link would lead to nobody. Also how a game against the computer, or a room that failed,
   * is left.
   */
  leave(home = true) {
    if (this.room && !this.seats[1] && this.net?.rejoinable) {
      this.net.send({ t: 'leave' });
      this.forgetRoom();
    }
    this.asked = null;
    this.net?.close();
    this.net = null;
    this.inRoom = false;
    this.picks = [null, null];
    // A closed line reports nothing more, so its "Reconnecting…" would stay on the next game's screen.
    this.showOnline(true);
    this.room = null;
    this.copy = null;
    this.want = null;
    // Not when starting another game (home false): that one's join replaces it, and a resume that
    // reloads for a new version (before its join) still finds it.
    if (home) this.setCurrentRoom(null);
    this.screen?.leave();
    this.screen = null;
    this.clearCountdown();
    this.ctx.view.dropFlights();
    this.ctx.themView.dropFlights();
    this.ctx.themView.root.visible = false;
    history.replaceState(null, '', location.pathname);
    if (home) this.ctx.showHome();
  }

  /** Shows or hides "Reconnecting…" on the two-player screens. */
  private showOnline(up: boolean) {
    for (const s of Object.values(SCREENS)) $(s.id).classList.toggle('offline', !up);
  }

  /** The page came back to the foreground: reconnect now rather than after the back-off. */
  wake() {
    this.net?.wake();
  }

  // --- messages from the server ----------------------------------------------------------------

  private onMessage(m: ServerMsg) {
    this.handle(m);
    // However this phone learnt a match is over (played to the end, or back in a room whose match
    // ended while it was away), it counts once in the record.
    if (this.match?.over && this.seats[1]) this.record(this.match);
  }

  private handle(m: ServerMsg) {
    switch (m.t) {
      case 'joined':
        this.room = m.room;
        this.you = m.you;
        this.seats = m.seats;
        this.picks = m.picks;
        // A room on the game server can be rejoined (and shared): keep its token, and its link in the address.
        if (this.net?.rejoinable) {
          localStorage.setItem(tokenKey(m.room), m.token);
          history.replaceState(null, '', `${location.pathname}?room=${m.room}`);
          this.rememberRoom();
          this.metFriend();
          this.askFriend();
        }
        if (m.state) this.load(m as StateMsg);
        else this.copy = null;
        // In play (or about to be): the board. Otherwise the room, where both pick what's next.
        if (this.match && !this.match.over && m.seats[1]) this.enterBoard();
        else if (this.match && !m.seats[1]) this.waitingForFriend();
        else this.roomScreen();
        return;
      case 'state': {
        // A resync of a match that has already ended here (a move refused as it ended): keep the
        // result card or the room screen showing rather than replaying the end.
        const ended = this.match?.over && this.match.seed === m.state.seed;
        this.load(m);
        if (ended && this.match!.over && (this.inRoom || this.ctx.modalOpen())) return;
        if (!this.seats[1]) return this.waitingForFriend();
        this.ctx.closeModal();
        this.enterBoard();
        return;
      }
      case 'seats': {
        const was = this.seats[1];
        this.seats = m.seats;
        if (this.net?.rejoinable) {
          this.rememberRoom();
          this.metFriend();
        }
        if (!was && m.seats[1] && !this.screen) {
          this.ctx.sfx.coin();
          if (this.match && !this.match.over) this.enterBoard();
          else this.roomScreen();
        } else if (this.inRoom) this.roomScreen();
        this.screen?.render();
        return;
      }
      case 'picks': {
        const theirs = m.picks[this.them];
        if (theirs && theirs !== this.picks[this.them] && theirs !== m.picks[this.you]) {
          this.ctx.toast(`${this.name(this.them)} wants ${MODE_NAMES[theirs]}!`);
        }
        // The echo of this phone's own pick changes nothing on screen.
        const same = m.picks[0] === this.picks[0] && m.picks[1] === this.picks[1];
        this.picks = m.picks;
        if (this.inRoom && !same) this.roomScreen();
        return;
      }
      case 'closed':
        this.setMyRoom(null);
        this.leave();
        this.ctx.toast(m.message);
        return;
      case 'step':
        return this.onStep(m);
      case 'refused':
        if (m.reason === 'not-started') this.ctx.toast('Wait for Go!');
        // (Scramble: our swap goes back, and shows why.)
        if (this.match?.serverTime) this.sent.shift()?.unshow?.(m.reason);
        // Our move was already played here, so our copy ran ahead of the server: rebuild from it,
        // unless the copy saw it coming (Scramble: the other player's move got there first).
        if (m.reason !== 'not-in-a-game' && (this.copy?.refused() ?? true)) this.resync();
        return;
      case 'outdated':
        return this.outdated();
      case 'error':
        // Back to the match the app was closed in (or this phone's room) failed: it has ended. The
        // home screen, and why (the Connecting card goes too). Playing a friend whose room has
        // ended: pick a game for a new one.
        if (!this.room && this.want?.t === 'join' && this.want.resumed) {
          const { ask } = this.want;
          if (myRoom()?.code === this.want.room) this.setMyRoom(null);
          this.ctx.closeModal();
          this.leave();
          if (ask) return this.playFriend(ask.id);
          this.ctx.toast(m.message);
          return;
        }
        this.ctx.modal(`<h2 class="outline">Hmm…</h2><div class="sub">${esc(m.message)}</div>
          <div class="row"><button class="btn" data-act="ok">OK</button></div>`, { ok: () => this.leave() });
        return;
    }
  }

  /** Keeps the room shared with a friend (one with an id), for their Play to go back to it. */
  private rememberRoom() {
    const themId = this.seats[this.them]?.id;
    if (!this.room || !themId) return;
    const was = myRoom();
    if (was?.code !== this.room || was.themId !== themId) this.setMyRoom({ code: this.room, themId });
  }

  /** The other player has an id: a friend from now on (or again, with their latest name). */
  private metFriend() {
    const seat = this.seats[this.them];
    if (seat?.id) this.ctx.friends.met(seat.id, seat.name || this.name(this.them), seat.profile);
  }

  /** In the room now: ask the friend picked on the friends list to come and play. */
  private askFriend() {
    const f = this.want?.ask;
    if (!f || !this.room) return;
    // Once: a reconnect's join doesn't ask again.
    delete this.want!.ask;
    if (!this.ctx.friends.invite(f.id, this.room)) return this.ctx.toast(NOT_CONNECTED);
    this.asked = f.name;
    this.ctx.toast(`Asked ${f.name} to play.`);
  }

  /** (Re)builds the match from the server's state. */
  private load(m: StateMsg) {
    // A new match: count its touches from zero (a resync of the same match keeps counting).
    if (this.match?.seed !== m.state.seed) {
      this.touches = emptyReport();
      this.ownSince = null;
      this.buffer = SCRAMBLE_BUFFER.start;
    }
    this.copy = new MatchCopy(m.state, m.elapsed);
    this.chainDone = [Promise.resolve(true), Promise.resolve(true)];
    this.chains = 0;
    this.sent = [];
    // Race: our chain left open by a reconnect or resync, with nothing of it playing here: close it
    // (one still playing closes when its playback ends).
    if (this.ctx.view.chainTime() === null) this.rest();
    this.clearCountdown();
    // A match in play on the game server (a new one too, after a rematch): reopening the app comes back to it.
    if (this.net?.rejoinable && !this.copy.match.over) this.setCurrentRoom(this.room);
  }

  private onStep(m: Extract<ServerMsg, { t: 'step' }>) {
    const r = this.copy?.receive(this.you, m.seq, m.step, m.hash);
    // Scramble: our move is back; its swap, showing since the swipe, plays in the chain from here on.
    if (this.match?.serverTime && m.step.t === 'move' && m.step.p === this.you) this.sent.shift();
    if (r?.applied) this.animate(m.step, r.applied, false);
    if (!r || r.resync) return this.resync();
    this.screen?.render();
  }

  /** Plays what a step did, on the board it changed; go/end start and finish the race. */
  private animate(step: Step, applied: Applied, mine: boolean) {
    const match = this.match!;
    if (step.t === 'go') return this.countdown();
    if (step.t === 'end' || step.t === 'forfeit') {
      return this.enqueue(0, async () => {
        // Scramble: once the chain still playing has played out here (it counts in full).
        if (step.t === 'end' && match.serverTime) await this.chainDone[0];
        this.finished();
      });
    }
    // Not on the board yet: nothing to animate (entering the board shows the match as it is).
    const screen = this.screen;
    if (!screen) return;
    // A move on this player's board (the shared one too) plays on the big board; others on the small one.
    const lane = match.board(applied.board ?? step.p) === match.board(this.you) ? 0 : 1;
    const view = lane ? this.ctx.themView : this.ctx.view;
    if (step.t === 'move' && match.serverTime && applied.turn) return this.playScramble(step, applied.turn);
    if (step.t === 'move' && this.chained && applied.turn) return this.playChain(view, applied.turn, step.move.at ?? 0, mine, lane);
    // Whether this step ended the match (read now: by the time it plays, later steps may have).
    const decided = match.over;
    // Race: the chain a rest closes (read now: the player's next chain may start before it plays).
    const chain = this.chainDone[lane];
    this.playing[lane]++;
    // Own moves that hold the board (not Race's: a move joins the chain playing, and a rest holds it only for crates).
    const holds = mine && !this.chained;
    if (holds && this.mine++ === 0) this.ownSince = performance.now();
    // The other player's move on a board we share (not Race's crates dropping on ours): timed.
    const theirs = !mine && match.board(step.p) === match.board(this.you);
    const arrived = performance.now();
    this.enqueue(lane, async () => {
      try {
        if (theirs) this.waited(match, arrived);
        if (this.match !== match) return;
        view.busy = true;
        // Race: a rest's crates drop once its chain has played out here.
        if (step.t === 'rest') await chain;
        const turn = applied.turn;
        // Take Turns: a move on the clock is its chain's timeline.
        if (turn) await (turn.phases[0]?.times ? view.playChain(turn.phases, 0) : view.play(turn.phases));
        if (applied.garbage) await view.play(applied.garbage.phases);
      } finally {
        this.playing[lane]--;
        // (Not `this.match === match`: a resync makes a new match object mid-move. A new match clears
        // ownSince.)
        if (holds && --this.mine === 0 && this.ownSince !== null) {
          if (this.inPlay) this.touches.ownPlayMs += Math.round(performance.now() - this.ownSince);
          this.ownSince = null;
        }
      }
      // The match was left while this played: the board showing now, if any, is another game's.
      if (!this.match) return;
      // A resync during the animation brings a new screen; it is the one showing now.
      this.screen?.played?.(lane);
      this.screen?.render();
      // The other player's swap on our board gets the swap sound too (ours played on the swipe).
      if (!mine && lane === 0 && step.t === 'move' && !samePos(step.move.a, step.move.b)) this.ctx.sfx.swap();
      // The match is already past any steps still queued here: syncing to it now would jump their
      // pieces ahead of their own animations (and leave doubles behind). The last one syncs.
      const last = this.playing[lane] === 0;
      if (last) view.sync();
      // The result shows once the deciding move has played, even with more still queued.
      if (decided) return this.finished();
      if (!last || match.over) return;
      if (lane === 0) this.promptTurn();
      else view.busy = false; // the small board takes no input anyway; busy only holds back resizes
    });
  }

  /**
   * Race (ADR 0003): a move on the clock plays at once, not behind the lane's queue. Joining the chain
   * still playing, it replaces that playback from its time (`at`); a new chain starts from 0. Once our
   * own chain has played out here, it is closed (`rest`), which counts it.
   */
  private playChain(view: BoardView, turn: TurnResult, at: number, mine: boolean, lane: 0 | 1) {
    const match = this.match!;
    if (!this.screen) return;
    view.busy = true;
    const done = view.playChain(turn.phases, at).catch((err) => (console.error(err), true));
    this.chainDone[lane] = done;
    // (The seed, not the match object: a resync during the chain brings a new copy of the same match.)
    if (mine) void done.then((ok) => ok && this.match?.seed === match.seed && this.rest());
  }

  /** Race: closes our chain here and tells the server; its crates, if any, drop now. */
  private rest() {
    // (A race already over counts no more chains.)
    if (!this.net?.connected || !this.copy || this.copy.match.over) return;
    const r = this.copy.rest(this.you);
    if (!r) return;
    if (!r.ok) return this.resync();
    r.msgs.forEach((msg) => this.net!.send(msg));
    this.animate(r.step, r.applied, true);
    this.screen?.render();
  }

  /** Race: moves join their own chain on the clock. */
  private get chained() {
    return !!this.match?.chainOpen;
  }

  /**
   * Scramble (ADR 0004): a move, ours or theirs, as the server played it, on the server's timeline of
   * the chain (its `at`; none: a new chain). The board plays `buffer` behind that timeline, so a move
   * joining the chain usually gets here before the board reaches its time and plays in place; a late
   * one plays from its time, a little back, and puts the board further behind. A new chain starts
   * once the one before has played out here.
   */
  private playScramble(step: Extract<Step, { t: 'move' }>, turn: TurnResult) {
    const { view } = this.ctx;
    const copy = this.copy;
    const arrived = performance.now();
    const at = step.move.at;
    const n = at === undefined ? ++this.chains : this.chains;
    // In order on the big board's queue (each only starts its playback, so a join is not held up).
    this.enqueue(0, async () => {
      if (at === undefined) await this.chainDone[0];
      // (A resync replaced the copy, and the board with it.)
      if (this.copy !== copy) return;
      if (step.p !== this.you) {
        this.waited(copy!.match, arrived);
        if (!samePos(step.move.a, step.move.b)) this.ctx.sfx.swap();
      }
      view.busy = true;
      const done = view.playChain(turn.phases, this.scrambleFrom(at, arrived)).catch((err) => (console.error(err), true));
      this.chainDone[0] = done;
      void done.then((ok) => {
        if (!ok || n !== this.chains || this.copy !== copy) return;
        // The latest chain has played out: the board is the match's (unless our swipes since are
        // showing their swaps, which their own chain will play).
        if (!this.sent.length) view.sync();
        this.screen?.played?.(0);
        this.screen?.render();
        if (!copy!.match.over) this.promptTurn();
      });
    });
  }

  /**
   * Scramble: where on the chain's timeline a move's playback starts. A new chain (`at` none), `buffer`
   * after it got here (now, if that has passed); a move joining it, now on the board's clock if the
   * board hasn't reached its time, else from its time (late: the buffer grows).
   */
  private scrambleFrom(at: number | undefined, arrived: number): number {
    if (at === undefined) return Math.min(0, performance.now() - arrived - this.buffer);
    const now = this.ctx.view.chainNow();
    // (Past the chain's end: late by at least the buffer.)
    const late = now === null ? this.buffer : now - at;
    if (late > 0) {
      if (this.inPlay) this.touches.late++;
      this.buffer = Math.min(SCRAMBLE_BUFFER.max, Math.max(this.buffer, late + SCRAMBLE_BUFFER.margin));
    }
    return Math.min(at, now ?? at);
  }

  private enqueue(lane: 0 | 1, fn: () => Promise<void> | void) {
    this.queues[lane] = this.queues[lane].then(fn).catch((err) => console.error(err));
  }

  /** The copy no longer matches the server's: ask for the match as it is (the board jumps to it). */
  private resync() {
    if (this.inPlay) this.touches.resyncs++;
    this.net?.send({ t: 'sync' });
  }

  /**
   * The other player's move, which reached this phone at `arrived`, starts to show on our board now
   * (`of`: the match it came in, which a resync replaces with a copy of the same seed).
   */
  private waited(of: Match, arrived: number) {
    if (!this.inPlay || this.match!.seed !== of.seed) return;
    const ms = Math.round(performance.now() - arrived);
    const t = this.touches;
    t.theirs++;
    t.lagMs += ms;
    t.lagMax = Math.max(t.lagMax, ms);
  }

  /** A match is on and not over (what this phone saw is counted only then). */
  private get inPlay() {
    return !!this.match && !this.match.over;
  }

  // --- this player's moves ---------------------------------------------------------------------

  /** The board ignored a touch: it was locked, by a move of ours playing or by not being able to move. */
  ignoredTouch() {
    this.ignored(this.copy && this.canMove() ? 'busy' : 'notYet');
  }

  /** A touch that couldn't become a move (counted for the end-of-match report). */
  ignored(why: keyof TouchReport) {
    if (this.inPlay) this.touches[why]++;
  }

  /** A swap or tap from the board. */
  move(move: Move) {
    const copy = this.copy;
    const { view } = this.ctx;
    if (!copy || !this.seats[1]) return;
    // Offline, a move could not reach the server and would be undone on reconnect: wait instead.
    if (!this.net?.connected) return this.ignored('offline');
    if (!this.canMove()) return this.ignored('notYet');
    if (this.match!.serverTime) return this.sendScramble(copy, move);
    // Busy: only a swipe that may join our chain (Race) gets through.
    const input = view.busy ? this.busyInput() : null;
    if (input === 'locked') return this.ignored('busy');
    // Race: a move while our chain plays joins it at its time; one on a board at rest starts a new
    // chain, so the last one is closed first (if its playback hasn't closed it yet; here, so that
    // its crates drop too).
    const at = input === 'alongside' ? (view.chainTime() ?? undefined) : undefined;
    if (at === undefined) this.rest();
    const r = copy.play(this.you, at === undefined ? move : { ...move, at });
    if (!r.ok) {
      if (r.reason === 'no-match') this.enqueue(0, () => view.play(r.turn.phases));
      return;
    }
    // Played here at once (no waiting on the network); the server checks it and tells the other phone.
    r.msgs.forEach((msg) => this.net!.send(msg));
    if (!samePos(move.a, move.b)) this.ctx.sfx.swap();
    view.busy = true;
    this.animate(r.step, r.applied, true);
    this.screen?.render();
  }

  /**
   * Scramble: a swipe on the pieces shown now is sent as it is (the server judges it at its own time,
   * ADR 0004) and its swap shows at once; it plays when it comes back (playScramble). A cell showing no
   * piece at rest is refused here.
   */
  private sendScramble(copy: MatchCopy, move: Move) {
    const { view } = this.ctx;
    const tap = samePos(move.a, move.b);
    const a = view.shownIn(move.a);
    const b = tap ? a : view.shownIn(move.b);
    if (a === null || b === null) {
      this.ignored('busy');
      return view.refuse(tap ? [move.a] : [move.a, move.b]);
    }
    copy.play(this.you, { ...move, saw: [a, b] }).msgs.forEach((msg) => this.net!.send(msg));
    if (!tap) this.ctx.sfx.swap();
    this.sent.push(tap ? {} : { unshow: view.showSwap(move.a, move.b, [a, b]) });
  }

  /**
   * What a touch does while the board is busy (BoardView.busyInput): Scramble, anything (on the
   * pieces shown); Race, join our own chain on pieces at rest, while only that plays; else nothing.
   */
  busyInput(): 'locked' | 'alongside' {
    // (Scramble's moves go to sendScramble whatever this says; it only opens the board to touches.)
    if (!this.screen || !this.canMove()) return 'locked';
    if (this.match!.serverTime) return 'alongside';
    const ownChain = this.chained && this.playing[0] === 0 && this.ctx.view.chainTime() !== null;
    return ownChain ? 'alongside' : 'locked';
  }

  /** Whether this player may move now. */
  private canMove() {
    return this.copy!.canMove(this.you);
  }

  /**
   * Board input (and the hint) only when this player may move. Still in the countdown, it looks again
   * once the countdown is over: the Go! timer can fire a hair before it (a browser rounds a timer's
   * delay down), and a resync in the countdown clears that timer; either way the board stayed locked
   * for the whole match (a friend's Race, 12-10: no moves, every touch "busy").
   */
  private promptTurn() {
    const match = this.match!;
    const mine = !match.over && this.canMove();
    this.ctx.view.busy = !mine;
    this.ctx.view.setHint(mine ? match.board(this.you).findValidMove() : null, 8000);
    this.screen?.prompted?.(mine);
    const since = this.copy?.sinceGo();
    const clock = match.clock;
    if (!mine && !match.over && clock && since != null && since < clock.countdownMs) {
      // (By seed: a resync makes a new match object of the same match.)
      const seed = match.seed;
      this.countdownTimers.push(window.setTimeout(() => this.match?.seed === seed && this.promptTurn(), Math.ceil(clock.countdownMs - since) + 1));
    }
  }

  // --- screens ---------------------------------------------------------------------------------

  private link() {
    return `${location.origin}${location.pathname}?room=${this.room}`;
  }

  private waitingForFriend() {
    const link = this.link();
    this.ctx.modal(
      `
      <h2 class="outline">${this.asked ? `Asked ${esc(this.asked)}` : 'Invite a friend'}</h2>
      <div class="sub">${MODE_NAMES[this.match!.mode]}: ${this.asked ? `waiting for ${esc(this.asked)} to say yes. Or send someone` : 'send them'} this link. The game starts as soon as they open it.</div>
      <div class="room-code outline">${this.room}</div>
      <input class="link-box" id="vs-link" readonly value="${esc(link)}">
      <div class="row"><button class="btn" data-act="share">Share link</button></div>
      <div class="sub waiting">Waiting for your friend…</div>
      <div class="row"><button class="btn btn-ghost" data-act="cancel">Cancel</button></div>`,
      {
        share: () => void this.share(link),
        cancel: () => this.leaveRoom(),
      },
    );
  }

  private async share(link: string) {
    try {
      if (navigator.share) await navigator.share({ title: 'Swap Duel', text: `Play Swap Duel with me! Code ${this.room}`, url: link });
      else if (navigator.clipboard) {
        await navigator.clipboard.writeText(link);
        this.ctx.toast('Link copied!');
      }
    } catch {
      // Share sheet cancelled.
    }
    if (this.inRoom) this.roomScreen();
    else if (!this.screen && this.match) this.waitingForFriend();
  }

  private enterBoard() {
    const match = this.match!;
    this.inRoom = false;
    this.ctx.closeModal();
    $('hud').classList.add('hidden');
    this.ctx.showStage(match.mode);
    // A fresh screen for every (re)load, so nothing of the last copy's HUD carries over.
    this.screen?.leave();
    this.ctx.themView.root.visible = false;
    this.screen = SCREENS[match.mode].make(this.host);
    this.screen.enter();
    this.screen.render();
    this.screen.layout(true);
    if (match.over) return this.finished();
    this.promptTurn();
  }

  /** Fits the board(s) into the screen after a resize (which waits out animations). */
  layout() {
    if (this.match) this.screen?.layout(false);
  }

  /** Player p's face as a small SVG (this phone's own from the save), or nothing if theirs is unknown. */
  private faceOf(p: 0 | 1) {
    const face = p === this.you ? this.ctx.save.face : this.seats[p]?.profile?.face;
    return face ? faceSvg(face, 'face face-small') : '';
  }

  private name(p: 0 | 1) {
    return this.seats[p]?.name || `Player ${p + 1}`;
  }

  /** For the board: where a cleared gem flies to (a goal counter in Race), if anywhere. */
  collectTarget(k: GoalKind) {
    return this.screen?.collectTarget?.(k) ?? null;
  }

  /** For the board: a gem has landed where collectTarget said. */
  collected(k: GoalKind) {
    this.screen?.collected?.(k);
  }

  /** 3, 2, 1, Go! on 'go' (skipped if this phone joined after the countdown). */
  private countdown() {
    const clock = this.match!.clock!;
    const left = clock.countdownMs - (this.copy!.sinceGo() ?? 0);
    if (left <= 0) return this.promptTurn();
    const { view, sfx } = this.ctx;
    view.busy = true;
    const shown = Math.ceil(left / 1000);
    const at = (ms: number, fn: () => void) => this.countdownTimers.push(window.setTimeout(fn, ms));
    for (let i = 0; i < shown; i++) {
      at(left - (shown - i) * 1000, () => {
        void view.banner(String(shown - i), 0xffe26b, 1.6);
        sfx.click();
      });
    }
    at(left, () => {
      void view.banner('Go!', 0x8dff8d, 1.6);
      sfx.cheer(2);
      this.promptTurn();
    });
  }

  private clearCountdown() {
    this.countdownTimers.forEach((t) => clearTimeout(t));
    this.countdownTimers = [];
  }

  private finished() {
    const { match, screen } = this;
    // Left (or not on the board) before a queued end played.
    if (!match || !screen) return;
    // Over: reopening the app goes to the home screen, not back to this result.
    this.setCurrentRoom(null);
    // What this phone couldn't use, for the server's log (once per match; the computer has no log).
    if (this.reported !== match.seed && this.net?.rejoinable) {
      this.reported = match.seed;
      this.net.send({ t: 'report', ...this.touches });
    }
    this.ctx.view.busy = true;
    const w = match.winner();
    const title = w === null ? "It's a draw!" : w === this.you ? 'You win!' : `${esc(this.name(w))} wins!`;
    if (w === this.you) this.ctx.sfx.win();
    else this.ctx.sfx.lose();
    const f = forfeiter(match.log);
    const why = f !== null ? `${esc(this.name(f))} left the match.` : (screen.why?.() ?? '');
    setTimeout(() => {
      if (this.match !== match) return;
      this.ctx.modal(
        `
        ${w === this.you ? winTitle(title) : `<h2 class="outline">${title}</h2>`}
        ${why ? `<div class="sub">${why}</div>` : ''}
        <div class="final-scores">
          <div>${this.faceOf(this.you)}<span class="label">${esc(this.name(this.you))}</span><b class="outline">${screen.resultLine(this.you)}</b></div>
          <div>${this.faceOf(this.them)}<span class="label">${esc(this.name(this.them))}</span><b class="outline">${screen.resultLine(this.them)}</b></div>
        </div>
        <div class="row"><button class="btn" data-act="again">Play again</button></div>
        <div class="row"><button class="btn btn-ghost" data-act="room">Pick another game</button></div>`,
        {
          again: () => this.pick(match.mode),
          room: () => this.roomScreen(),
        },
      );
    }, 900);
  }

  /**
   * Counts a finished match in this player's record (once per match: the save keeps its seed), and
   * tells friends the new numbers.
   */
  private record(match: Match) {
    const w = match.winner();
    if (!recordMatch(this.ctx.save, match.seed, match.mode, w === null ? null : w === this.you, match.scores[this.you], this.seats[this.them]?.id)) return;
    this.ctx.friends.announce();
  }

  /** This player wants to play `mode` next; it starts when the other picks it too. */
  private pick(mode: Mode) {
    this.picks[this.you] = mode;
    this.net?.send({ t: 'pick', mode });
    this.roomScreen();
  }

  /**
   * The room between matches: who is here, and the games to pick from. A tap marks a game on both
   * phones; when both have picked the same one, it starts.
   */
  private roomScreen() {
    // Coming from the board: the home screen behind the card (once; a redraw only redraws the card).
    if (!this.inRoom) {
      this.inRoom = true;
      this.screen?.leave();
      this.screen = null;
      this.ctx.themView.root.visible = false;
      this.ctx.showHome();
    }
    // A friend asked to play during the match: their card first (Not now comes back here). An
    // invite card already showing stays until it is answered (a seat or pick change waits).
    if (this.idle() || this.inviteShowing()) return;
    const them = this.seats[this.them];
    const mine = this.picks[this.you];
    const theirs = this.picks[this.them];
    const computer = !this.net?.rejoinable;
    const badge = (m: Mode) =>
      mine === m || theirs === m
        ? `<i class="pick-tags">${theirs === m ? `<em class="pick-badge them">${esc(this.name(this.them))}</em>` : ''}${mine === m ? '<em class="pick-badge">You</em>' : ''}</i>`
        : '';
    const status = !them
      ? mine
        ? `Waiting for your friend: ${MODE_NAMES[mine]} starts when they pick it too.`
        : ''
      : !them.connected
        ? `${esc(this.name(this.them))} is away. Pick a game: it starts when they pick it too.`
        : mine && theirs !== mine
          ? `Waiting for ${esc(this.name(this.them))} to pick ${MODE_NAMES[mine]}…`
          : theirs
            ? `${esc(this.name(this.them))} picked ${MODE_NAMES[theirs]}. Tap it to play, or pick another.`
            : 'Pick a game. It starts when you both pick the same one.';
    // Nobody in the other seat yet: the seat waits (a blank face, dots counting), and the invite (the
    // code and the button that sends its link) is the card's main thing; a line about the games comes
    // only once this player has picked one.
    const inviting = !them && !computer;
    const seat = them
      ? chip(this.faceOf(this.them), this.name(this.them), them.connected)
      : '<span class="chip empty" role="img" aria-label="Waiting for your friend"><i class="seat-face">?</i><i class="seat-dots"><i></i><i></i><i></i></i></span>';
    const statusLine = status ? `<div class="sub room-status">${status}</div>` : '';
    const invite = `
      <div class="room-invite well">
        <div class="label">Room code</div>
        <div class="room-code outline">${this.room}</div>
        <button class="btn btn-orange" data-act="share">Share link</button>
      </div>`;
    this.ctx.modal(
      `
      <h2 class="outline">${them ? `You &amp; ${esc(this.name(this.them))}` : 'Your room'}</h2>
      <div class="room-people">
        ${chip(this.faceOf(this.you), this.name(this.you))}
        <b class="vs outline">vs</b>
        ${seat}
      </div>
      ${inviting ? invite : ''}${statusLine}
      <div class="mode-pick room-pick">
        ${modeCards((m) => ({ cls: `${mine === m ? ' picked' : ''}${theirs === m && mine !== m ? ' wanted' : ''}`, badge: badge(m) }))}
      </div>
      <div class="row">
        <button class="btn btn-ghost" data-act="home">Home</button>
        ${computer ? '' : '<button class="btn btn-ghost" data-act="leave">Leave room</button>'}
      </div>`,
      {
        ...modeActions((m) => this.pick(m)),
        share: () => void this.share(this.link()),
        home: () => this.leave(),
        leave: () => this.confirmLeaveRoom(),
      },
      inviting ? 'inviting' : '',
    );
  }

  /** Leaving the room closes it for the other player too: ask first. */
  private confirmLeaveRoom() {
    const them = this.seats[this.them];
    this.ctx.modal(
      `<h2 class="outline">Leave room?</h2>
      <div class="sub">${them ? `The room closes for ${esc(this.name(this.them))} too. To play again, you'll need a new invite.` : 'Your invite link stops working.'}</div>
      <div class="row"><button class="btn" data-act="stay">Stay</button></div>
      <div class="row"><button class="btn btn-ghost" data-act="leave">Leave room</button></div>`,
      { stay: () => this.roomScreen(), leave: () => this.leaveRoom() },
    );
  }

  /** Pause button: settings, or leave the match (a loss: the other player wins, and both go back to the room). */
  menuDuringMatch() {
    const waiting = !this.seats[1];
    this.ctx.modal(
      `<h2 class="outline">Menu</h2><div class="sub">The game goes on meanwhile.${waiting ? '' : ' Leaving the match counts as a loss.'}</div>
      <div class="row"><button class="btn" data-act="stay">Keep playing</button></div>
      <div class="row">
        <button class="btn btn-ghost" data-act="settings">Settings</button>
        <button class="btn btn-ghost" data-act="leave">Leave match</button>
      </div>`,
      {
        stay: () => {},
        settings: () => this.ctx.settings(() => this.menuDuringMatch()),
        // The forfeit comes back as the match's last step, which brings the result card. Already
        // over (the clock ran out meanwhile): its result card is on its way, so nothing to do.
        leave: () => {
          if (waiting) return this.leaveRoom();
          if (this.match && !this.match.over && !this.net?.send({ t: 'forfeit' })) this.ctx.toast(NOT_CONNECTED);
        },
      },
    );
  }
}

