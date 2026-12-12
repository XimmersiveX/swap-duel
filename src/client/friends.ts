import type { Run, RunStep } from '../logic/challenge';
import { rulesFingerprint } from '../logic/fingerprint';
import type { Mode } from '../logic/modes';
import { sameProfile, type ChallengeView, type DailyView, type EndlessView, type Profile, type ServerMsg, type Status } from '../net/protocol';
import { Net } from './net';
import { ONLINE } from './server';
import { myProfile, type Friend, type SaveData } from './save';

/** How many friends a phone keeps (the oldest goes first). */
const FRIENDS_MAX = 30;

export interface Invite {
  from: { id: string; name: string };
  room: string;
  /** The game waiting in the room, if one is (none: they pick together once in). */
  mode?: Mode;
}

/** What Friends tells the rest of the client. */
export interface FriendsCtx {
  save: SaveData;
  store(): void;
  /** A friend's status changed, or the list did (redraw what shows them). */
  changed(): void;
  /** A friend asks to play. */
  invited(inv: Invite): void;
  /** That invite is gone (the room closed, or this phone joined it). */
  uninvited(room: string): void;
  /** The friend asked to `room` said not now (name empty: their app wasn't open). */
  declined(room: string, name: string): void;
  /** The server turned something down (an invite it couldn't send). */
  refused(message: string): void;
  /** The challenges changed (sent, played, a new one in); `fresh`: ones sent to this phone not seen before. */
  challenges(fresh: ChallengeView[]): void;
  /** A challenge this phone sent went out, the server's count of it `score`. */
  challengeSent(to: string, level: number, score: number): void;
  /** The daily board came in or changed (a try counted, a friend's best). */
  daily(): void;
  /** The endless standings came in or changed (a run counted, a friend's best). */
  endless(): void;
  /** This page runs other rules than the server: it needs a reload. */
  outdated(): void;
}

/**
 * Friends and who is online: while the app is open (in the foreground), a line of its own to the game
 * server says who this phone is, watches its friends' statuses, and carries play requests. A match
 * keeps its own line (Versus); this one is only for friends. Friends are added by sharing a room.
 */
export class Friends {
  private net: Net | null = null;
  private status = new Map<string, Status>();
  /** This phone's challenges, sent and received, as the server last said (none until it has). */
  challenges: ChallengeView[] = [];
  /** The daily board as the server last said (none until it has). */
  daily: DailyView | null = null;
  /** The endless standings as the server last said (none until it has). */
  endless: EndlessView | null = null;

  constructor(private ctx: FriendsCtx) {
    // A save from before friends got its id just now: keep it, so the id stays this phone's.
    ctx.store();
  }

  /** The app is in the foreground: open the line (friends see this phone online). */
  open() {
    // A build with no game server (VITE_SERVER=none) has no line to open.
    if (!ONLINE) return;
    if (this.net) return this.net.wake();
    this.net = new Net(
      (m) => this.onMessage(m),
      () => this.hello(),
      (up) => {
        if (up) return;
        // No line, no news: show nobody as online rather than stale statuses.
        this.status.clear();
        this.ctx.changed();
      },
    );
  }

  /** The app went to the background: friends see this phone offline. */
  close() {
    this.net?.close();
    this.net = null;
    this.status.clear();
  }

  get list(): readonly Friend[] {
    return this.ctx.save.friends;
  }

  /** The friend with this id, if this phone has them. */
  get(id: string): Friend | undefined {
    return this.ctx.save.friends.find((f) => f.id === id);
  }

  statusOf(id: string): Status {
    return this.status.get(id) ?? 'offline';
  }

  /**
   * Shared a room with this player: a friend (or one seen again: to the top, with their latest name
   * and profile; their record against this phone stays).
   */
  met(id: string, name: string, profile?: Profile) {
    const { save } = this.ctx;
    if (id === save.me.id) return;
    const was = save.friends.find((f) => f.id === id);
    const now = Date.now();
    // Only worth a write (and a redraw) when something shows a difference.
    if (was && was.name === name && (!profile || sameProfile(profile, was.profile)) && save.friends[0] === was && now - was.last < 60_000) return;
    const friend: Friend = { ...was, id, name, last: now, profile: profile ?? was?.profile };
    save.friends = [friend, ...save.friends.filter((f) => f.id !== id)].slice(0, FRIENDS_MAX);
    this.ctx.store();
    if (!was) this.watch();
    this.ctx.changed();
  }

  remove(id: string) {
    const { save } = this.ctx;
    save.friends = save.friends.filter((f) => f.id !== id);
    this.ctx.store();
    this.status.delete(id);
    this.watch();
    this.ctx.changed();
  }

  /** Asks a friend to play in `room` (this phone is in it); false if not connected. */
  invite(to: string, room: string): boolean {
    return !!this.net?.send({ t: 'invite', to, room });
  }

  decline(room: string) {
    this.net?.send({ t: 'decline', room });
  }

  /** Challenges friend `to` with a level this phone won; false if not connected. */
  challenge(to: string, name: string, run: Run): boolean {
    return !!this.net?.send({ t: 'challenge', to, name, level: run.level, seed: run.seed, steps: run.steps, rules: rulesFingerprint() });
  }

  /** Sends this phone's run of challenge `id`; false if not connected. */
  answer(id: string, steps: RunStep[]): boolean {
    return !!this.net?.send({ t: 'answer', id, steps });
  }

  /** Asks for the daily board again (a new day may have begun since it came); false if not connected. */
  dailyGet(): boolean {
    return !!this.net?.send({ t: 'daily-get' });
  }

  /** Sends this phone's endless run, played from `seed`; false if not connected. */
  playEndless(seed: number, steps: RunStep[]): boolean {
    // With no game server (VITE_SERVER=none) a run has nowhere to go: kept on the phone, it is done.
    if (!ONLINE) return true;
    return !!this.net?.send({ t: 'endless', seed, steps, rules: rulesFingerprint() });
  }

  /** Sends this phone's try at `day`'s daily board; false if not connected. */
  playDaily(day: string, steps: RunStep[]): boolean {
    return !!this.net?.send({ t: 'daily', day, steps, rules: rulesFingerprint() });
  }

  /** Puts challenge `id` away (it leaves the list at once). */
  dismiss(id: string) {
    this.challenges = this.challenges.filter((c) => c.id !== id);
    this.net?.send({ t: 'dismiss', id });
    this.ctx.challenges([]);
  }



  /** Says who this phone is and watches its friends (on connecting). */
  private hello() {
    this.announce();
    this.watch();
  }

  /**
   * Tells friends this player's name, face and stats (again when one changes: after a match, a new
   * name or face), and redraws what shows this phone's own record against them.
   */
  announce() {
    const { save } = this.ctx;
    this.net?.send({ t: 'hello', name: save.name, ...save.me, profile: myProfile(save) });
    this.ctx.changed();
  }

  /** (Re)tells the server who to watch: every friend. */
  private watch() {
    this.net?.send({ t: 'watch', ids: this.ctx.save.friends.map((f) => f.id) });
  }

  private onMessage(m: ServerMsg) {
    switch (m.t) {
      case 'presence': {
        let stored = false;
        for (const { id, status, profile } of m.list) {
          this.status.set(id, status);
          // Their app is open and says how they look now: keep it for when it's closed.
          const f = profile && this.ctx.save.friends.find((x) => x.id === id);
          if (f && !sameProfile(f.profile, profile)) {
            f.profile = profile;
            stored = true;
          }
        }
        if (stored) this.ctx.store();
        return this.ctx.changed();
      }
      case 'invited':
        return this.ctx.invited(m);
      case 'uninvited':
        return this.ctx.uninvited(m.room);
      case 'declined':
        return this.ctx.declined(m.room, m.name);
      case 'error':
        return this.ctx.refused(m.message);
      case 'challenges': {
        this.challenges = m.list;
        const { save } = this.ctx;
        const seen = save.challengesSeen ?? [];
        const fresh = m.list.filter((c) => !c.mine && !c.reply && !seen.includes(c.id));
        if (fresh.length) {
          // (The last 50 are plenty: a player has at most 20 waiting.)
          save.challengesSeen = [...fresh.map((c) => c.id), ...seen].slice(0, 50);
          this.ctx.store();
        }
        return this.ctx.challenges(fresh);
      }
      case 'challenge-sent':
        return this.ctx.challengeSent(m.to, m.level, m.score);
      case 'daily':
        this.daily = m.board;
        return this.ctx.daily();
      case 'endless':
        this.endless = m.board;
        return this.ctx.endless();
      case 'outdated':
        return this.ctx.outdated();
    }
  }
}
