import { DAILY_TRIES, dayAt } from '../logic/daily';
import { LEVELS, WORLDS, worldLevels, worldOf } from '../logic/levels';
import { worldStars } from '../logic/rewards';
import { BOOST_KINDS } from '../logic/shop';
import type { Status } from '../net/protocol';
import { isWaiting } from './challenge-cards';
import { CONSTELLATIONS } from './constellations';
import { leaf, medal, ordinal, pips } from './daily-card';
import { stageAt } from '../logic/endless';
import { endlessBest } from './endless-card';
import { $, art, esc } from './dom';
import { faceSvg } from './face';
import type { Friends } from './friends';
import { ONLINE } from './server';
import { myProfile, type Friend, type SaveData } from './save';

/** What the home screen reads to paint its tiles. */
export interface HomeCtx {
  save: SaveData;
  friends: Friends;
  /** Challenges waiting for this player (ChallengeCards.waiting). */
  challengesWaiting(): number;
  /** Today's board still to play (DailyCard.waiting). */
  dailyWaiting(): boolean;
}

/**
 * A world's constellation: its picture, and one star per level, lit when the level is won and gold at
 * three stars. On the map's sky and, small, in the home screen's Play tile.
 */
export function constellationHtml(world: number, stars: Record<number, number>) {
  const w = WORLDS[world];
  const points = CONSTELLATIONS[w.bg];
  return (
    `<img src="${art(points.art)}" alt="">` +
    worldLevels(w)
      .map((l, k) => {
        const [x, y] = points.stars[k];
        const s = stars[l.id] ?? 0;
        return `<i class="${s === 3 ? 'gold' : s ? 'lit' : ''}" style="left:${(x / 3).toFixed(2)}%;top:${(y / 2).toFixed(2)}%"></i>`;
      })
      .join('')
  );
}

/** The level the Play tile offers: the newest one open (the last one, once every level is won). */
export const nextLevel = (save: SaveData) => LEVELS[Math.min(save.unlocked, LEVELS.length) - 1];

/** A friend's face in a tile's readout, with their light (a letter for one whose face this phone hasn't seen). */
const who = (f: Pick<Friend, 'name' | 'profile'>, status?: Status) =>
  `<span class="tile-face${status ? ` ${status}` : ''}">${f.profile ? faceSvg(f.profile.face, 'face face-small') : `<span class="face face-small tile-noface">${esc(Array.from(f.name)[0] ?? '?')}</span>`}${status ? '<i></i>' : ''}</span>`;

const quiet = (text: string) => `<span class="tile-quiet">${text}</span>`;

/** Sets an element's HTML only when it changed, so what plays on a tile (a wave, a halo) isn't started over by every repaint. */
const painted = new Map<string, string>();
function put(id: string, html: string) {
  if (painted.get(id) === html) return;
  painted.set(id, html);
  $(id).innerHTML = html;
}

/** A tile's bead: a count or a mark on its corner, or none. */
function badge(id: string, text: string) {
  const el = $(id);
  el.dataset.badge = text;
  el.classList.toggle('has-badge', !!text);
}

/**
 * The home screen: the hub the app opens on. Who is playing at the top, then a tile per place in the
 * app, each showing how things stand there. `paint` draws all of it again from the save and what the
 * server last said; main.ts calls it whenever one of those changes while home is up.
 *
 * A new place is a new `.tile` in index.html's `#tiles` and its lines here: the grid takes it as it comes
 * (two to a row under Play; a tile left alone on the last row lies across it).
 */
export class Home {
  constructor(private ctx: HomeCtx) {
    // With no game server (VITE_SERVER=none) there is no daily board and no one to challenge.
    if (ONLINE) return;
    for (const id of ['daily', 'challenges']) $(id).remove();
    // Multiplayer is only the computer: its tile never changes.
    $('two-players-state').textContent = 'Two players';
    put('two-players-readout', quiet('Play the computer'));
    $('two-players').setAttribute('aria-label', 'Multiplayer: play the computer');
  }

  paint() {
    this.me();
    this.play();
    this.endless();
    if (ONLINE) {
      this.daily();
      this.versus();
      this.challenges();
    }
    this.shop();
    this.stats();
  }

  private me() {
    const { save } = this.ctx;
    put('me-face', faceSvg(save.face, 'face'));
    $('me-name').textContent = save.name.trim() || 'Player';
  }

  /** Play: a window on the world being played, its stars, and the level that is next. */
  private play() {
    const { save } = this.ctx;
    const lvl = nextLevel(save);
    const world = worldOf(lvl.id);
    const w = WORLDS[world];
    const { got, max } = worldStars(world, save.stars);
    const won = (save.stars[lvl.id] ?? 0) > 0;
    $('play').setAttribute('aria-label', won ? `Play: ${w.name}, every level won` : `Play: ${w.name}, Level ${lvl.id}`);
    put(
      'play',
      `<span class="play-sky" style="background-image:url('${art(w.bg)}')"></span>
      <span class="constellation${got === max ? ' gold' : ''}" aria-hidden="true">${constellationHtml(world, save.stars)}</span>
      <span class="play-row">
        <span class="node play-node ${won ? 'done' : 'current'}">${lvl.id}</span>
        <span class="play-text">
          <span class="play-world"><b>${esc(w.name)}</b><span class="world-stars">${got}/${max}</span></span>
          <b class="play-level outline">${won ? 'All won!' : `Level ${lvl.id}`}</b>
          <span class="play-name">${won ? 'Go back for more stars' : esc(lvl.name)}</span>
        </span>
        <span class="play-go" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.200v13.600a1 1 0 0 0 1.500.900l11.300-6.800a1 1 0 0 0 0-1.800L9.500 4.300A1 1 0 0 0 8 5.200z"/></svg></span>
      </span>`,
    );
  }

  /**
   * Daily: today's leaf, the level, the tries left as suns, and this player's place once they've played
   * (the medal carries it: "[2] of 5"). The readout is a tile's narrowest line: its words stay short.
   */
  private daily() {
    const { save, friends } = this.ctx;
    const today = dayAt(Date.now());
    const d = friends.daily?.day === today ? friends.daily : null;
    put('daily-leaf', leaf(today));
    $('daily-state').textContent = d ? `Level ${d.level}` : friends.daily ? 'A new board!' : "Today's board";
    const place = d ? d.rows.findIndex((r) => r.id === save.me.id) + 1 : 0;
    put(
      'daily-readout',
      !d
        ? quiet(friends.daily ? 'Tap to open' : 'Connecting…')
        : pips(d.left) + (place ? `${medal(place)}<span class="tile-note">${d.rows.length > 1 ? `of ${d.rows.length}` : d.left ? 'Again?' : 'Done'}</span>` : `<span class="tile-note call">Play!</span>`),
    );
    badge('daily', this.ctx.dailyWaiting() ? '!' : '');
    $('daily').setAttribute('aria-label', d ? `Daily: Level ${d.level}, ${d.left} of ${DAILY_TRIES} tries left${place ? `, you are ${ordinal(place)} of ${d.rows.length}` : ''}` : 'Daily board');
  }

  /**
   * Endless: the stage this player's best reached, and in the readout the best itself with their place
   * among the friends who played (the medal carries it); before a first run, the friend's best to beat.
   */
  private endless() {
    const { save, friends } = this.ctx;
    const best = endlessBest(save, friends);
    const others = (friends.endless?.rows ?? []).filter((r) => r.id !== save.me.id);
    const place = 1 + others.filter((r) => r.score > best).length;
    const top = Math.max(0, ...others.map((r) => r.score));
    const stage = stageAt(best) + 1;
    $('endless-state').textContent = best ? `Stage ${stage}` : 'How far?';
    const score = (n: number) => `<b class="tile-score">${n.toLocaleString()}</b>`;
    put(
      'endless-readout',
      best
        ? others.length
          ? `${medal(place)}${score(best)}<span class="tile-note of">of ${others.length + 1}</span>`
          : `<span class="tile-quiet">Best</span>${score(best)}`
        : top
          ? `<img class="tile-crown" src="${art('crown')}" alt="">${score(top)}<span class="tile-note call">Beat it!</span>`
          : `<span class="tile-note call">Play!</span>`,
    );
    $('endless').setAttribute('aria-label', best ? `Endless: your best ${best.toLocaleString()}, stage ${stage}${others.length ? `, ${ordinal(place)} of ${others.length + 1}` : ''}` : 'Endless');
  }

  /** Multiplayer: who of the friends is here now. */
  private versus() {
    const { friends } = this.ctx;
    const rank = { online: 0, busy: 1, offline: 2 };
    const list = friends.list.map((f) => ({ f, status: friends.statusOf(f.id) })).sort((a, b) => rank[a.status] - rank[b.status]);
    const here = list.filter((x) => x.status !== 'offline').length;
    $('two-players-state').textContent = here ? `${here} online` : list.length ? 'No one online' : 'Two players';
    const shown = list.slice(0, list.length > 4 ? 3 : 4);
    put(
      'two-players-readout',
      list.length ? shown.map((x) => who(x.f, x.status)).join('') + (list.length > shown.length ? `<span class="tile-note">+${list.length - shown.length}</span>` : '') : quiet('Invite a friend'),
    );
    $('two-players').classList.toggle('lit', here > 0);
    $('two-players').setAttribute('aria-label', `Multiplayer: ${here ? `${here} ${here === 1 ? 'friend' : 'friends'} online` : 'no friends online'}`);
  }

  /** Challenges: how many wait, and the first of them. */
  private challenges() {
    const { friends } = this.ctx;
    const n = this.ctx.challengesWaiting();
    const all = friends.challenges;
    const first = all.find(isWaiting);
    const sent = all.filter((c) => c.mine && !c.reply);
    $('challenges-state').textContent = n ? `${n} waiting` : sent.length ? `${sent.length} sent` : 'None waiting';
    const c = first ?? sent[0];
    const other = c && (c.mine ? c.to : c.from);
    put(
      'challenges-readout',
      c && other
        ? `${who(friends.get(other.id) ?? other)}<span class="tile-note">Level ${c.level}</span>${first ? `<span class="tile-note call">${c.mine ? 'Look!' : 'Play!'}</span>` : quiet('sent')}`
        : quiet(friends.list.length ? 'Win a level, dare a friend' : 'Play a friend first'),
    );
    badge('challenges', n ? String(n) : '');
    $('challenges').setAttribute('aria-label', `Challenges: ${n} waiting`);
  }

  /** Shop: the power-ups held, kind by kind. */
  private shop() {
    const { save } = this.ctx;
    const held = BOOST_KINDS.reduce((a, k) => a + save.boosts[k], 0);
    $('shop-state').textContent = held ? `${held} power-${held === 1 ? 'up' : 'ups'}` : 'Power-ups';
    put('shop-readout', BOOST_KINDS.map((k) => `<span class="tile-boost${save.boosts[k] ? '' : ' none'}"><img src="${art(`power-${k}`)}" alt=""><b>${save.boosts[k]}</b></span>`).join(''));
    $('shop').setAttribute('aria-label', `Shop: ${held} power-ups held`);
  }

  /** Stats: the headline numbers of the Profile card. */
  private stats() {
    const st = myProfile(this.ctx.save).stats;
    $('stats-state').textContent = WORLDS[st.world]?.name ?? WORLDS[0].name;
    const cell = (label: string, value: string) => `<span class="tile-stat"><span class="label">${label}</span><b>${value}</b></span>`;
    const best = Math.max(st.bestRace, st.bestScramble);
    put('stats-readout', cell('Stars', String(st.stars)) + cell('Wins', `${st.won} of ${st.played}`) + cell(st.bestScramble > st.bestRace ? 'Scramble' : 'Race', best ? best.toLocaleString() : '–'));
    $('stats').setAttribute('aria-label', `Stats: ${st.stars} stars, ${st.won} of ${st.played} matches won`);
  }
}
