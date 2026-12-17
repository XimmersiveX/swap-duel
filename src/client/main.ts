import '@fontsource/lilita-one/400.css';
import './style.css';
import { Application } from 'pixi.js';
import { BOOST_LIMIT, COINS, Game, goalKind, type GoalKind } from '../logic/game';
import { LEVELS, WORLDS, worldLevels, worldOf, type LevelDef } from '../logic/levels';
import { BOOST_KINDS, price } from '../logic/shop';
import { samePos } from '../logic/board';
import type { BoostKind, Pos } from '../logic/types';
import type { Mode } from '../logic/modes';
import { chestLevel, dueRewards, rewardBoosts, tokensFor, worldStars, type Reward, type TokenLine } from '../logic/rewards';
import { Music, Sfx, haptics, type SongId } from './audio';
import { BoardView, loadTextures } from './boardView';
import { $, art, esc, goalChip } from './dom';
import { install, installed, onIOS, watchInstall } from './install';
import { load, resetProgress, store, type PendingTry, type SaveData } from './save';
import type { RunResult, RunStep } from '../logic/challenge';
import { NOT_CONNECTED, Versus, winTitle } from './versus';
import { Friends } from './friends';
import { ONLINE } from './server';
import { ChallengeCards } from './challenge-cards';
import { DailyCard } from './daily-card';
import { EndlessCard, endlessBest, stageGem, stageNews } from './endless-card';
import { ENDLESS, ENDLESS_ID, ENDLESS_MOVES_MAX, STAGES } from '../logic/endless';
import { Home, constellationHtml, nextLevel } from './home';
import { dayAt } from '../logic/daily';
import { faceSvg } from './face';
import { isRoomCode } from '../net/protocol';
import { resumeLevel, rulesOf } from '../logic/resume';
import { updateOffered, updateWaiting } from './update';


const save = load();
// Every level won opens the next, including one added since it was won (unlocked stopped at the old last level).
for (const [id, stars] of Object.entries(save.stars)) {
  if (stars > 0) save.unlocked = Math.max(save.unlocked, Math.min(LEVELS.length, Number(id) + 1));
}
// Development only: `?unlock` in the address opens every level (for trying any level on a phone).
if (import.meta.env.DEV && new URLSearchParams(location.search).has('unlock')) {
  save.unlocked = LEVELS.length;
  store(save);
}
const sfx = new Sfx();
const music = new Music(sfx);

let game: Game | null = null;
let view: BoardView;
/** Goal counts as shown, which lag the real ones until the flying pieces land. */
let shown: number[] = [];
/** Pieces on their way to each goal slot. */
let flying: number[] = [];
let shownScore = 0;
let scoreTarget = 0;
/** A turn has played and the goal counters are waiting for its last flying pieces to land. */
let settling = false;
/** The fallback for that wait, in case a flight never reports back. */
let settleTimer = 0;
/** The end-of-level bonus playing now: the moves that were left, and the points of its blasts not yet counted (see bonusBlast). */
let bonus = { moves: 0, points: 0 };
let app: Application;
let versus: Versus;
/** Who opened the card showing: the app's own cards (a level's intro, the shop, Settings) hold back a friend's invite. */
let cardOwner: 'app' | 'versus' = 'app';
const friends = new Friends({
  save,
  store: () => store(save),
  changed: () => {
    versus?.paintFriends();
    paintHome();
  },
  invited: (inv) => versus?.invited(inv),
  uninvited: (room) => versus?.uninvited(room),
  declined: (room, name) => versus?.declined(room, name),
  refused: (message) => toast(message),
  challenges: (fresh) => {
    sendPendingTry();
    paintHome();
    // The Challenges card, if it is the one showing, follows the list.
    if (document.getElementById('challenges-card') && modalOpen()) challengesCard();
    // News, but not over a level or match being played (the badge says it then).
    if (fresh.length && !game && !versus?.active) toast(fresh.length > 1 ? `${fresh.length} new challenges!` : `${fresh[0].from.name} challenged you to Level ${fresh[0].level}!`);
  },
  challengeSent: (to, level) => toast(`Level ${level} sent to ${friends.get(to)?.name ?? 'your friend'}!`),
  daily: () => {
    sendPendingTry();
    paintHome();
    // Asked for at a new day: the card shows once the server's board is here (its day is the one that counts).
    if (dailyAsked) {
      dailyAsked = false;
      if (!game && !versus?.active && !modalOpen()) dailyCard.show(closeModal);
    }
  },
  endless: () => {
    sendPendingTry();
    paintHome();
  },
  outdated: () => versus?.outdated(),
});
const challengeCards = new ChallengeCards({
  friends,
  save,
  modal: (html, actions) => modal(html, actions, 0, 'versus'),
  toast,
  play: (c) =>
    playBare({
      level: c.level,
      seed: c.seed,
      key: { id: c.id },
      send: (steps) => friends.answer(c.id, steps),
      result: (mine, done) => challengeCards.result(c, mine, done),
    }),
});
const dailyCard = new DailyCard({
  friends,
  save,
  modal: (html, actions) => modal(html, actions, 0, 'versus'),
  toast,
  play: (d) =>
    playBare({
      level: d.level,
      seed: d.seed,
      key: { day: d.day },
      send: (steps) => friends.playDaily(d.day, steps),
      result: (mine, done) => dailyCard.result(d, mine, done),
    }),
});
const endlessCard = new EndlessCard({
  friends,
  save,
  modal: (html, actions) => modal(html, actions, 0, 'versus'),
  play: () => {
    const seed = (Math.random() * 2 ** 32) >>> 0;
    const was = endlessBest(save, friends);
    playBare({
      level: ENDLESS_ID,
      seed,
      key: { endless: seed },
      send: (steps) => friends.playEndless(seed, steps),
      result: (mine, done) => {
        // Kept on the phone too: the best shows offline, and before the server has counted it.
        save.best[ENDLESS_ID] = Math.max(save.best[ENDLESS_ID] ?? 0, mine.score);
        store(save);
        endlessCard.result(mine.score, game?.stage ?? 0, was, done);
      },
    });
  },
});
/**
 * A try at a level played bare (no tray power-ups, no bought moves) for a challenge or the daily
 * board: its board, what it is kept under while unsent, how its run goes to the server to be counted,
 * and the card that follows.
 */
interface Bare {
  level: number;
  seed: number;
  key: { id: string } | { day: string } | { endless: number };
  send(steps: RunStep[]): boolean;
  result(mine: RunResult, done: () => void): void;
}
/** Whether pending try `t` is a try at `b`. */
const isTryAt = (t: PendingTry, b: Bare) => ('id' in b.key ? t.id === b.key.id : 'day' in b.key ? t.day === b.key.day : t.endless === b.key.endless);
/** The challenge or daily board the level being played is a try at, if it is one. */
let bare: Bare | null = null;

/** The Daily button was tapped over a day gone by: the new day's board was asked for. */
let dailyAsked = false;

/** Opens the daily board: at once if the phone has today's, or once the server sends it. */
function openDaily() {
  const d = friends.daily;
  if (d && d.day === dayAt(Date.now())) return dailyCard.show(closeModal);
  if (!friends.dailyGet()) return toast(NOT_CONNECTED);
  dailyAsked = true;
}

/** Plays a try at `b`, unless one played offline hasn't gone yet (it must go first). */
function playBare(b: Bare) {
  // One try waits at a time: another would take its place in the save.
  if (save.challengeTry) sendPendingTry();
  if (save.challengeTry && isTryAt(save.challengeTry, b)) return toast('You played this one. Your score goes when you are back online.');
  if (save.challengeTry) return toast('Your last try has not gone up yet. Connect first.');
  startLevel(b.level === ENDLESS_ID ? ENDLESS : LEVELS[b.level - 1], b);
}

/**
 * Keeps the level being played as it stands, at its start and after each step it logs: a
 * challenge's moves so far (SaveData.challengeTry), or the level for the app to open back in
 * (SaveData.levelInPlay).
 */
function keepPlay() {
  if (!game) return;
  if (bare) save.challengeTry = { ...bare.key, steps: game.steps };
  if (bare || !clocked) delete save.levelInPlay;
  else save.levelInPlay = { level: game.level.id, seed: game.seed, rules: rulesOf(game.level), log: game.log };
  store(save);
}

/**
 * Back (Android's back swipe) during a level or a match opens its menu instead of leaving, and on the
 * map it goes home: an entry in the history is put on top while one of them is up, and going back to
 * the one below puts it again (or goes home). Installed, the app has no page before it, and back would close it.
 */
let backGuarded = false;
function guardBack() {
  if (backGuarded) return;
  backGuarded = true;
  history.pushState(null, '');
}

/** Home: the guard's entry goes, so back from home closes the app as before. */
function unguardBack() {
  if (!backGuarded) return;
  backGuarded = false;
  history.back();
}

function onBack() {
  // The guard's own going (unguardBack), or back at home: left to the browser.
  if (!backGuarded) return;
  backGuarded = false;
  if (game || versus?.active) {
    guardBack();
    // A card already up (out of moves, a level's end) stays.
    if (modalOpen()) return;
    if (game) pauseMenu();
    else versus.menuDuringMatch();
    return;
  }
  if ($('worlds').classList.contains('hidden')) return;
  // On the map: back puts away the app's card over it (a level's intro), else goes home.
  if (modalOpen()) {
    guardBack();
    if (cardOwner === 'app') closeModal();
    return;
  }
  showHome();
}

/** The level is over or left: nothing to open back in. */
function forgetLevel() {
  if (!save.levelInPlay) return;
  delete save.levelInPlay;
  store(save);
}

/**
 * The level the app was closed in, if any: played again from its seed to where it was left, and
 * shown as it was (its out-of-moves card, or its win, if it was closed on one). Whether there was one.
 */
function openLevelInPlay(): boolean {
  const k = save.levelInPlay;
  const lvl = k && LEVELS.find((l) => l.id === k.level);
  const g = lvl && k.rules === rulesOf(lvl) && clocked ? resumeLevel(lvl, k.seed, k.log) : null;
  if (!lvl || !g) {
    forgetLevel();
    return false;
  }
  startLevel(lvl, null, g);
  if (g.status === 'won') void win();
  else if (g.status === 'lost') outOfMoves();
  return true;
}

/**
 * Sends a challenge try not yet sent (the app closed mid-try, or was offline at its end), once the
 * server's list is in: unless it's the one being played now, or it's gone or answered already.
 */
function sendPendingTry() {
  const t = save.challengeTry;
  if (!t || (bare && isTryAt(t, bare))) return;
  // With no game server (VITE_SERVER=none) a try has nowhere to go: dropped, it no longer blocks the next one.
  if (ONLINE) {
    if (t.endless !== undefined) {
      if (!friends.endless || !friends.playEndless(t.endless, t.steps)) return;
    } else if (t.day !== undefined) {
      // (The server says if its day is over.)
      if (!friends.daily || !friends.playDaily(t.day, t.steps)) return;
    } else {
      const c = friends.challenges.find((x) => x.id === t.id);
      if (c && (c.left ?? 0) > 0 && !friends.answer(t.id, t.steps)) return;
    }
  }
  delete save.challengeTry;
  store(save);
}

const home = new Home({ save, friends, challengesWaiting: () => challengeCards.waiting, dailyWaiting: () => dailyCard.waiting });

/** Draws the home screen's tiles again, if it is the screen that is up (a card may be over it). */
function paintHome() {
  if (!$('home').classList.contains('hidden')) home.paint();
}

/** The world the map shows: the one with the newest open level, until the player looks at another. */
let world = worldOf(save.unlocked);

async function boot() {
  // Chrome offers installing only once, early: keep the offer for the settings card.
  watchInstall();
  // The home screen is plain HTML: show it at once, and load the board's art and font meanwhile.
  $('pause').addEventListener('click', pauseMenu);
  $('tray').addEventListener('click', (e) => {
    const kind = (e.target as HTMLElement).closest<HTMLElement>('[data-boost]')?.dataset.boost as BoostKind | undefined;
    if (kind) useBoost(kind);
  });
  $('settings-home').addEventListener('click', () => settings(() => {}, true));
  // The home screen's tiles (the two that open a two-player card wait for the board's art, below).
  const press = (id: string, open: () => void) =>
    $(id).addEventListener('click', () => {
      sfx.unlock();
      sfx.click();
      open();
    });
  press('endless', () => endlessCard.show(closeModal));
  press('me', profile);
  press('stats', profile);
  press('shop', shop);
  press('play', () => {
    // The map opens on the world of the level the tile offers.
    world = worldOf(nextLevel(save).id);
    showMap();
  });
  press('map-back', showHome);
  // pointerup and click too: on touch phones a pointerdown doesn't yet count as the gesture audio needs.
  const unlock = () => {
    sfx.unlock();
    music.unlock();
  };
  for (const ev of ['pointerdown', 'pointerup', 'click']) document.addEventListener(ev, unlock, { passive: true });
  applySettings();
  showHome();
  app = new Application();
  const [, tex] = await Promise.all([
    // 2x is plenty on phones; 3x and antialiasing cost fill rate (and battery) for no visible gain.
    app.init({ resizeTo: window, backgroundAlpha: 0, antialias: false, resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true }),
    loadTextures(),
    document.fonts.load('40px "Lilita One"').catch(() => undefined),
  ]);
  $('stage').appendChild(app.canvas);

  view = new BoardView(app, tex, sfx, {
    swap: (a, b) => (versus.active ? versus.move({ a, b }) : clocked ? void clockMove(a, b) : void move(() => game!.swap(a, b))),
    tap: (p) => (versus.active ? versus.move({ a: p, b: p }) : clocked ? void clockMove(p, p) : void move(() => game!.tap(p))),
    collectTarget: (k) => (versus.active ? versus.collectTarget(k) : collectTarget(k)),
    collected: (k) => (versus.active ? versus.collected(k) : collected(k)),
    goalGrew: (k) => !versus.active && goalGrew(k),
    bonusFrom: () => {
      const r = movesBadge().getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    bonusSent: (i, n) => {
      // The counter runs down to 0 with the last star (more than n moves can be left: the show is capped), and kicks as each leaves.
      $('moves').textContent = String(Math.round((bonus.moves * (n - 1 - i)) / n));
      movesBadge().animate([{ transform: 'scale(1.13)' }, { transform: 'scale(1)' }], { duration: 170, easing: 'ease-out' });
      if (i === n - 1) movesBadge().classList.remove('bonus');
    },
    bonusBlast: (i, n) => {
      // The score climbs through the chain: an even share as each power-up goes off, the last taking what is left.
      const share = i === n - 1 ? bonus.points : Math.min(bonus.points, Math.round(bonus.points / (n - i)));
      bonus.points -= share;
      scoreTarget += share;
    },
    // In a level the board is busy only while a turn plays (a move that ends the level ends play too).
    ignored: () => versus.active && versus.ignoredTouch(),
    busyInput: () => (versus.active ? versus.busyInput() : game?.status === 'playing' ? 'alongside' : 'locked'),
    scored: (n) => {
      scoreTarget += n;
    },
  });

  app.ticker.add(() => {
    if (shownScore < scoreTarget) {
      shownScore = Math.min(scoreTarget, shownScore + Math.max(7, Math.ceil((scoreTarget - shownScore) * 0.12)));
      renderScore();
    }
  });

  // Race shows the other player's board too: a second, silent, untouchable view.
  const quiet = new Sfx();
  quiet.enabled = false;
  const themView = new BoardView(app, tex, quiet, {
    swap: () => {},
    tap: () => {},
    collectTarget: () => null,
    collected: () => {},
    scored: () => {},
  });
  themView.root.visible = false;
  themView.root.eventMode = 'none';
  themView.vibrates = false;
  applySettings(); // the board views exist now (Hints)
  versus = new Versus({
    view,
    themView,
    sfx,
    save,
    friends,
    store: () => store(save),
    modal: (html, actions, kind) => modal(html, actions, 0, 'versus', kind),
    closeModal,
    modalOpen,
    busy: () => !!game || (modalOpen() && cardOwner === 'app'),
    toast,
    showHome,
    settings,
    syncMusic,
    showStage: (mode) => {
      stageMode = mode;
      guardBack();
      // Off home or the map, whichever the match was started from.
      $('home').classList.add('hidden');
      $('worlds').classList.add('hidden');
      setSky(null);
      $('stage').classList.remove('hidden');
      app.ticker.start();
    },
  });
  if (ONLINE) press('daily', openDaily);
  press('two-players', () => versus.menu());
  if (ONLINE) press('challenges', challengesCard);
  $('world-prev').addEventListener('click', () => turnWorld(-1));
  $('world-next').addEventListener('click', () => turnWorld(1));
  swipeWorlds($('map'));
  $('vs-menu').addEventListener('click', () => versus.menuDuringMatch());
  $('race-menu').addEventListener('click', () => versus.menuDuringMatch());
  window.addEventListener('popstate', onBack);
  document.addEventListener('visibilitychange', () => {
    // Friends see the app online only while it is in front.
    if (document.visibilityState === 'visible') {
      versus.wake();
      friends.open();
      offerUpdate();
    } else friends.close();
  });
  if (document.visibilityState === 'visible') friends.open();
  window.addEventListener('resize', () => {
    if (versus.active) versus.layout();
    else if (game) view.layout(boardArea());
    // The map may be showing under a card: it follows the screen too.
    layoutMap();
  });
  // The world bar's font may arrive after the map was first laid out.
  void document.fonts.ready.then(layoutMap);
  // Nothing to draw on the home screen until a level starts.
  app.ticker.stop();
  // Opened from a friend's invite link; otherwise, back to a match the app was closed in, if any.
  const room = new URLSearchParams(location.search).get('room');
  const joining = isRoomCode(room) && versus.joinFromLink(room.toUpperCase());
  if (!joining && !versus.resume()) openLevelInPlay();
  if (import.meta.env.DEV) {
    // For poking at the game from the browser console while developing.
    Object.assign(window, { swapDuel: { game: () => game, view, themView, friends, dailyCard, endlessCard, home: showHome, map: showMap, start: (id: number) => startLevel(LEVELS[id - 1]), song: (id: SongId) => music.setSong(id), versus, clock: (on: boolean) => (clocked = on), swipe: devTouch, tap: (p: Pos) => devTouch(p, p) } });
  }

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('sw.js').catch(() => undefined);
  }
  offerUpdate();
}

/**
 * When a newer version is out, offers to load it, but only while nothing is in play (no level, no
 * match, no card up): otherwise going home asks again.
 */
function offerUpdate() {
  void updateWaiting().then((waiting) => {
    if (!waiting || game || versus?.active || modalOpen()) return;
    updateOffered();
    modal(
      `<h2 class="outline">New version</h2><div class="sub">An update to Swap Duel is ready.</div>
      <div class="row"><button class="btn btn-ghost" data-act="later">Later</button><button class="btn" data-act="update">Update</button></div>`,
      { update: () => location.reload() },
    );
  });
}

// --- home ----------------------------------------------------------------------------------------

/** Off the board: the level (if one was up) is over, and the canvas, which has nothing to show now, stops drawing. */
function leaveStage() {
  if (game) forgetLevel();
  game = null;
  bare = null;
  cancelSettle();
  // (Endless's stage-up plays over the board: it goes with it.)
  document.getElementById('stage-up')?.remove();
  $('stage').classList.add('hidden');
  app?.ticker.stop();
  view?.dropFlights();
  $('hud').classList.add('hidden');
  renderCoins();
  stageMode = null;
}

/** Home, the hub: where the app opens, and where a match, a daily board, a challenge and the map's Back lead. */
function showHome() {
  leaveStage();
  $('worlds').classList.add('hidden');
  $('home').classList.remove('hidden');
  unguardBack();
  // Home keeps the night, as two-player games do; the world's sky shows in the Play tile.
  setSky(null);
  home.paint();
  // A friend asked to play during the level just left.
  versus?.idle();
  offerUpdate();
}

/** The world map, behind Play: where leaving a level leads. Back from it goes home. */
function showMap() {
  leaveStage();
  $('home').classList.add('hidden');
  $('worlds').classList.remove('hidden');
  guardBack();
  showWorld(world);
  versus?.idle();
}

/** The Profile card from home (the face at the top, the Stats tile): Done comes back to home. */
function profile() {
  versus?.profile(() => {}, confirmReset);
}

/**
 * The Challenges card, from home: the challenges to play, the answers in, and the ones sent, as rows
 * (challenge-cards.ts section); with none, how to send one.
 */
function challengesCard() {
  const rows = challengeCards.section(challengesCard);
  const none = friends.list.length
    ? 'Win a level, then tap <b>Challenge a friend</b>: they play the same board, and the best score wins.'
    : 'Play a match with a friend first. Then you can send each other the levels you win.';
  modal(
    `<h2 class="outline" id="challenges-card">Challenges</h2>
    ${rows.html || `<img class="challenges-none" src="${art('home-challenge')}" alt=""><div class="sub">${none}</div>`}
    <div class="row"><button class="btn btn-ghost" data-act="back">Back</button></div>`,
    { ...rows.actions, back: () => {} },
    0,
    'versus',
    'challenges-card',
  );
}

/** Shows one world on the map: its name, its levels and its sky. */
function showWorld(i: number) {
  world = Math.max(0, Math.min(WORLDS.length - 1, i));
  const w = WORLDS[world];
  setSky(world);
  $('world-name').textContent = w.name;
  $<HTMLButtonElement>('world-prev').disabled = world === 0;
  $<HTMLButtonElement>('world-next').disabled = world === WORLDS.length - 1;
  const { got, max } = worldStars(world, save.stars);
  $('world-stars').textContent = `${got}/${max}`;
  renderConstellation(world, got === max);
  $('world-dots').innerHTML = WORLDS.map((_, k) => `<i class="${k === world ? 'on' : ''}"></i>`).join('');
  const map = $('map');
  map.innerHTML = '';
  worldLevels(w).forEach((lvl) => {
    const b = document.createElement('button');
    const stars = save.stars[lvl.id] ?? 0;
    const locked = lvl.id > save.unlocked;
    b.className = 'node' + (locked ? ' locked' : stars ? ' done' : ' current') + (lvl.id === w.last ? ' finale' : '');
    // The world's chest sits on the level that opens it.
    if (lvl.id === chestLevel(w)) b.dataset.chest = save.claimed.chest.includes(world) ? 'open' : 'closed';
    b.textContent = locked ? '' : String(lvl.id);
    if (locked) b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 10V8a5 5 0 0 1 10 0v2h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm2 0h6V8a3 3 0 0 0-6 0z"/></svg>';
    if (!locked && stars) {
      const s = document.createElement('div');
      s.className = 'stars';
      for (let k = 1; k <= 3; k++) s.innerHTML += `<img src="${art('tile-yellow')}" class="${k <= stars ? '' : 'off'}" alt="">`;
      b.appendChild(s);
    }
    b.disabled = locked;
    b.addEventListener('click', () => {
      if (!view) return; // still loading the art
      sfx.unlock();
      sfx.click();
      levelIntro(lvl);
    });
    map.appendChild(b);
  });
  layoutMap();
}

/**
 * The world's constellation in the sky: one star per level, lit when it's won, gold at three stars;
 * all gold when every star of the world is earned.
 */
function renderConstellation(i: number, allStars: boolean) {
  const el = $('constellation');
  el.classList.toggle('gold', allStars);
  el.innerHTML = constellationHtml(i, save.stars);
}

function turnWorld(by: number) {
  if (!WORLDS[world + by]) return;
  sfx.unlock();
  sfx.click();
  showWorld(world + by);
}

/** A sideways swipe across the map turns to the next or the last world. */
function swipeWorlds(el: HTMLElement) {
  let from: { x: number; y: number } | null = null;
  el.addEventListener('pointerdown', (e) => (from = { x: e.clientX, y: e.clientY }));
  el.addEventListener('pointerup', (e) => {
    if (!from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    from = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) turnWorld(dx < 0 ? 1 : -1);
  });
  el.addEventListener('pointercancel', () => (from = null));
}

/**
 * The sky behind everything is the world's on its map and in its levels; two-player games keep the night
 * (null). Endless has its own: mountains over a lake under an aurora, which style.css colours by the
 * stage (`data-stage`, see setAurora).
 */
function setSky(i: number | null | 'endless') {
  const bg = $('bg');
  if (i === null) delete bg.dataset.world;
  else bg.dataset.world = i === 'endless' ? 'bg-endless' : WORLDS[i].bg;
  if (i !== 'endless') delete bg.dataset.stage;
  syncMusic();
}

/** Endless: the aurora takes the stage's colour (0-based `stage`). */
function setAurora(stage: number) {
  $('bg').dataset.stage = String(stage + 1);
}

/** Each world's tune, by its sky (Endless plays First Light's; Waking Meadow borrows it until it has its own). */
const WORLD_SONGS: Record<string, SongId> = { 'bg-dusk': 'dusk', 'bg-frost': 'frost', 'bg-tide': 'tide', 'bg-ember': 'ember', 'bg-light': 'light', 'bg-meadow': 'light', 'bg-endless': 'light' };
/** A two-player match's mode while its board is up (null off it). */
let stageMode: Mode | null = null;

/**
 * The tune for what is showing: a match's on its board (livelier in the timed modes), the home tune in
 * a two-player room, otherwise the world's whose sky is up. Called whenever one of those changes; the
 * same tune again does nothing.
 */
function syncMusic() {
  const world = $('bg').dataset.world;
  music.setSong(stageMode ? (stageMode === 'turns' ? 'match' : 'match-fast') : versus?.active || !world ? 'home' : (WORLD_SONGS[world] ?? 'home'));
}

/**
 * Lays the level medallions along a trail down the sky, and draws the trail under them.
 *
 * The trail is a regular S: level runs across, joined by half-circle bends of one size, every run and
 * bend alike. The levels sit a fixed step apart along it, and the step is chosen so that the pattern
 * repeats exactly: three levels on a run, the fourth on the outside of the bend, and so on. Nothing
 * comes nearer than 40 px to the screen's edge. The bends are as big as the room allows between the
 * title and the crystals at the foot of the background, so the last row stands clear of the crystals;
 * on a short phone the rows close up (and the medallions are smaller, in style.css) to stay clear too.
 */
function layoutMap() {
  const map = $('map');
  const screen = $('worlds');
  const nodes = [...map.querySelectorAll<HTMLElement>('.node')];
  if (!nodes.length || screen.classList.contains('hidden')) return;
  map.querySelector('svg.trail')?.remove();
  const node = parseFloat(getComputedStyle(map).getPropertyValue('--node')) || 54;
  const width = map.clientWidth;
  const box = map.getBoundingClientRect();
  // The trail's reach to either side: a medallion there keeps 40 px of sky between its rim and the screen's edge.
  const edge = Math.max(0, 40 - box.left) + node / 2 + 2;
  const span = width - edge * 2;
  const n = nodes.length;
  const runs = Math.ceil(n / 4);
  const endsOnBend = n % 4 === 0;
  // The trail's height, in bend radii: two a run, and one more when the last level sits on a bend.
  const tall = 2 * (runs - 1) + (endsOnBend ? 1 : 0);
  const top = node / 2 + 4;
  // Where the crystals' tips come up to on this screen (bg-night.svg, 1200 x 844, fills the screen from its foot).
  const crystals = window.innerHeight - 238 * Math.max(window.innerWidth / 1200, window.innerHeight / 844);
  const room = (floor: number) => (floor - (box.top + screen.scrollTop) - top - node / 2 - 12) / Math.max(1, tall);
  // A bend no wider than lets three levels share a run, and no tighter than keeps a row's stars off the row below.
  const bend = Math.min(span / (2 + Math.PI), Math.max(room(crystals), node * 0.74));
  const step = (span - 2 * bend + Math.PI * bend) / 4;
  // The trail as a line of close points.
  const pts: { x: number; y: number }[] = [];
  for (let k = 0; k < runs; k++) {
    const dir = k % 2 ? -1 : 1;
    const from = dir > 0 ? edge + bend : width - edge - bend;
    const to = dir > 0 ? width - edge - bend : edge + bend;
    const y = top + k * 2 * bend;
    for (let x = from; (to - x) * dir > 0; x += dir * 2) pts.push({ x, y });
    const turn = k < runs - 1 ? Math.PI : endsOnBend ? Math.PI / 2 : 0;
    for (let a = 0; a < turn; a += 2 / bend) pts.push({ x: to + dir * bend * Math.sin(a), y: y + bend - bend * Math.cos(a) });
    if (turn < Math.PI) pts.push(turn ? { x: to + dir * bend, y: y + bend } : { x: to, y });
  }
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  // The first level sits where the pattern puts it: a step before it would be the bend that isn't there.
  const first = step - (Math.PI * bend) / 2;
  const stops: number[] = [];
  let at = 0;
  nodes.forEach((b, i) => {
    while (at < pts.length - 1 && along[at] < first + i * step) at++;
    stops.push(at);
    b.style.left = `${pts[at].x.toFixed(1)}px`;
    b.style.top = `${pts[at].y.toFixed(1)}px`;
  });
  const height = Math.ceil(top + tall * bend + node / 2 + 12);
  map.style.height = `${height}px`;
  const path = (from: number, to: number) => 'M' + pts.slice(from, to + 1).filter((_, i, part) => i % 3 === 0 || i === part.length - 1).map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L');
  const start = stops[0];
  const end = stops[n - 1];
  const firstId = WORLDS[world].first;
  const open = save.unlocked < firstId ? start : (stops[Math.min(n, save.unlocked - firstId + 1) - 1] ?? start);
  map.insertAdjacentHTML(
    'afterbegin',
    `<svg class="trail" width="${width}" height="${height}" aria-hidden="true">
      <path class="rim" d="${path(start, end)}"/><path class="bed" d="${path(start, end)}"/>
      ${open < end ? `<path class="ahead" d="${path(open, end)}"/>` : ''}${open > start ? `<path class="lit" d="${path(start, open)}"/>` : ''}
    </svg>`,
  );
}

/** A line on a level's card that teaches what is new there (the first level of a world with a new tile). */
const LEVEL_TIPS: Record<number, string> = {
  61: 'Match through a flower to spread it: every bare tile in a match that touches a flower blooms.',
};

function levelIntro(lvl: LevelDef) {
  const tip = LEVEL_TIPS[lvl.id];
  const goals = lvl.goals.map((g) => goalChip(goalKind(g), g.type === 'gem' ? g.count : 'all')).join('');
  modal(`
    <h2 class="outline">Level ${lvl.id}</h2>
    <div class="sub">${lvl.name}</div>
    <div class="label">Goals</div>
    <div class="goal-row${lvl.goals.length > 4 ? ' many' : ''}">${goals}</div>
    <div class="stat">${lvl.moves} moves</div>
    ${tip ? `<div class="tip">${esc(tip)}</div>` : ''}
    <div class="row">
      <button class="btn btn-ghost" data-act="back">Back</button>
      <button class="btn" data-act="play">Play!</button>
    </div>`, {
    // From the end of a level, Back means the map.
    back: () => (!game || game.status !== 'playing') && showMap(),
    play: () => startLevel(lvl),
  });
}

// --- playing -------------------------------------------------------------------------------------

function boardArea() {
  const top = document.querySelector('.hud-top')!.getBoundingClientRect();
  const bottom = $('tray').getBoundingClientRect();
  const pad = 14;
  return { x: pad, y: top.bottom + pad, w: window.innerWidth - pad * 2, h: bottom.top - top.bottom - pad * 2 };
}

/**
 * Dev: a finger on the board (a swipe from a to b, a tap when a = b), as pointer events on the canvas,
 * so it goes through BoardView's own input like a touch on a phone: pieces in play refused, and in
 * Scramble the pieces shown (not the board's, which is ahead) sent. A script that counts or measures touches
 * drives this (swapDuel.swipe / tap), not versus.move or game().moveAt, which skip all of that.
 * It throws instead of touching where a person couldn't have: the tab hidden (timers slow to a crawl),
 * the board not drawing or under 30 fps, or something else (the home screen, a dialog) on that spot.
 */
function devTouch(a: Pos, b: Pos) {
  const r = app.canvas.getBoundingClientRect();
  const at = (p: Pos) => {
    const g = view.onScreen(p);
    return { clientX: r.left + g.x, clientY: r.top + g.y };
  };
  const refuse = (why: string) => { throw new Error(`swapDuel touch refused: ${why}`); };
  if (document.hidden) refuse('the tab is hidden; show the page first');
  if (!app.ticker.started) refuse('the board is not drawing (home screen?); start a level or match first');
  if (app.ticker.FPS < 30) refuse(`the board draws at ${Math.round(app.ticker.FPS)} fps; is the page showing?`);
  for (const p of [a, b]) {
    const { clientX, clientY } = at(p);
    const top = document.elementFromPoint(clientX, clientY);
    if (top !== app.canvas) refuse(`${top ? `<${top.tagName.toLowerCase()} class="${top.className}">` : 'nothing'} is on top of the board at ${p.x},${p.y}`);
  }
  const fire = (type: string, p: Pos) =>
    app.canvas.dispatchEvent(new PointerEvent(type, { ...at(p), pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, cancelable: true }));
  fire('pointerdown', a);
  if (!samePos(a, b)) fire('pointermove', b);
  fire('pointerup', b);
}

/** Levels' moves resolve on the clock (ADR 0002); `?phases` in the address (or swapDuel.clock(false)) for the old way. */
let clocked = !new URLSearchParams(location.search).has('phases');

/**
 * Starts a level: a new board, or a try at `ch` (a challenge's board, the seed its sender played, or
 * the day's), or `resumed`,
 * the level the app was closed in, as it was left.
 */
function startLevel(lvl: LevelDef, ch: Bare | null = null, resumed: Game | null = null) {
  // (Challenges are recorded on the clock; dev's `?phases` can't play them.)
  if (ch && !clocked) return toast('Challenges play on the clock.');
  const seed = ch?.seed ?? (Math.random() * 2 ** 32) >>> 0;
  game = resumed ?? new Game(lvl, seed, { bare: !!ch });
  bare = ch;
  // A challenge's try counts from now, even left unplayed.
  keepPlay();
  game.onLog = keepPlay;
  $('hud').classList.toggle('challenge', !!ch);
  $('hud').classList.toggle('endless', game.endless);
  chainMoves = null;
  toBeat = game.endless ? endlessBest(save, friends) : 0;
  $('stage-up')?.remove();
  setSky(game.endless ? 'endless' : worldOf(lvl.id));
  if (game.endless) setAurora(game.stage);
  cancelSettle();
  $('stage').classList.remove('hidden');
  app.ticker.start();
  guardBack();
  $('home').classList.add('hidden');
  $('worlds').classList.add('hidden');
  $('hud').classList.remove('hidden');
  shown = game.goals.map((g) => g.left);
  flying = game.goals.map(() => 0);
  shownScore = scoreTarget = game.score;
  renderScore();
  $('level-name').textContent = levelTitle(game);
  renderGoals();
  renderMoves();
  renderCoins();
  renderTray();
  view.show(game.board, boardArea());
  if (game.status === 'playing') idle(game, 8000);
}

/** What the HUD calls the level: its number, or endless's stage. */
const levelTitle = (g: Game) => (g.endless ? `Endless · Stage ${g.stage + 1}` : `Level ${g.level.id}`);

/** The board is the player's again: a hint after a while, and the ember that will spread glows. */
function idle(g: Game, hintMs?: number) {
  view.busy = false;
  view.setHint(g.hint(), hintMs);
  view.setEmberGlow(g.glowing);
  view.setMoonPush(g.board.pushableMoons());
}

/**
 * A move in a level. One may be made while the turns before it are still playing (they are already
 * in the board): it plays alongside them (see BoardView.playAlongside), and the last turn to finish
 * brings the board and the HUD in line and decides won or lost.
 */
async function move(act: () => ReturnType<Game['swap']>) {
  if (!game || game.status !== 'playing') return;
  const g = game;
  const turn = act();
  if (!turn) return;
  view.busy = true;
  cancelSettle();
  view.setHint(null);
  renderMoves();
  // One that fails is logged; the board is brought in line all the same.
  const last = await view.playAlongside(turn.phases).catch((err) => (console.error(err), true));
  if (game !== g) return;
  if (turn.coins > 0) earn(turn.coins);
  if (!last) return; // a turn still playing finishes the move
  finishMove(g);
}

/** The last move has played: the board and the HUD in line, then won, lost or the player's turn. */
function finishMove(g: Game) {
  view.sync();
  settleHud();
  if (g.status === 'won') return win();
  if (g.status === 'lost') return outOfMoves();
  idle(g);
}

/**
 * ADR 0002 prototype: a move in a level on the clock. Made while the last is still playing, it joins
 * that chain at the moment it was made (the rules replay the chain with it, BoardView.playChain plays
 * on from there); the playback that reaches the end brings the board and the HUD in line.
 */
async function clockMove(a: Pos, b: Pos) {
  if (!game || game.status !== 'playing') return;
  const t = view.chainTime();
  const had = game.movesLeft;
  const turn = game.moveAt(a, b, t);
  if (!turn) return;
  // A swap that makes no match: the pieces go back, beside whatever plays.
  if (!turn.phases[0]?.times) return void view.playAlongside(turn.phases);
  // Endless: the counter shows the move spent; what the chain earns back shows when it has played (movesEarned).
  if (game.endless) chainMoves = (chainMoves ?? had) - 1;
  return playChain(turn, t);
}

/** Plays a chain's timeline from t (null: a new chain); the playback that reaches the end finishes the move. */
async function playChain(turn: NonNullable<ReturnType<Game['moveAt']>>, t: number | null) {
  const g = game!;
  view.busy = true;
  cancelSettle();
  view.setHint(null);
  renderMoves();
  const done = await view.playChain(turn.phases, t ?? 0).catch((err) => (console.error(err), true));
  if (game !== g || !done) return;
  // The ember that glowed spreads if the chain put none out (endless: a new stage, the crates rising).
  const stage = g.stage;
  const spread = g.endChain();
  if (g.endless) {
    const got = chainMoves === null ? 0 : g.movesLeft - chainMoves;
    chainMoves = null;
    renderMoves();
    if (got > 0) movesEarned(got);
    if (g.stage > stage) stageUp(g);
  }
  if (spread) await view.play(spread.phases);
  if (game !== g) return;
  if (turn.coins > 0) earn(turn.coins);
  // A move made while those played began a new chain: it finishes the move (syncing the board here
  // would pull the sprites out from under its tweens).
  if (view.chainNow() !== null) return;
  finishMove(g);
}

const BOOST_NAME: Record<BoostKind, string> = { propeller: 'Propeller', rocket: 'Rocket', bomb: 'Bomb', orb: 'Orb' };

/**
 * The power-ups in the tray, each in its slot: how many are held, or (the slot hollow, a plus on its
 * corner) what one costs; two pips for the level's uses of it, and the slot greyed when both are spent.
 */
function renderTray() {
  if (!game) return;
  const g = game;
  $('tray').innerHTML = BOOST_KINDS.map((k) => {
    const held = save.boosts[k];
    const open = g.canBoost(k);
    const cost = price(k, 0);
    const tag = held ? `<b class="count">${held}</b>` : open ? `<i class="plus"></i><b class="price"><img src="${art('token')}" alt="">${cost}</b>` : '';
    const pips = Array.from({ length: BOOST_LIMIT }, (_, i) => `<i${i < BOOST_LIMIT - g.boosts[k] ? ' class="on"' : ''}></i>`).join('');
    const says = !open ? 'none left for this level' : held ? `${held} held` : `buy for ${lumens(cost)}`;
    return `<button class="boost${held ? '' : ' empty'}" data-boost="${k}" ${open ? '' : 'disabled'} aria-label="${BOOST_NAME[k]}: ${says}">
      <img class="icon" src="${art(`power-${k}`)}" alt=""><span class="pips">${pips}</span>${tag}</button>`;
  }).join('');
}

/** The tray's button for a power-up, and a class on it that plays once (style.css: `thrown`, `got`). */
const boostButton = (kind: BoostKind) => $('tray').querySelector<HTMLElement>(`[data-boost="${kind}"]`);
function trayCue(kind: BoostKind, cue: string) {
  boostButton(kind)?.classList.add(cue);
}

/** A tap on the tray: places one held power-up on the board, or offers to buy one. */
function useBoost(kind: BoostKind) {
  // On the clock a power-up can be thrown in while the board plays; on phases only when it is still.
  if (!game || (view.busy && !clocked) || !game.canBoost(kind)) return;
  if (!save.boosts[kind]) return buyBoost(kind);
  const g = game;
  if (clocked) {
    const t = view.chainTime();
    const turn = g.boostAt(kind, t);
    if (!turn) return;
    thrown(kind);
    return void playChain(turn, t);
  }
  move(() => {
    const turn = g.boost(kind);
    // (No gem to land on: the power-up stays in the tray.)
    if (turn) thrown(kind);
    return turn;
  });
}

/** A power-up from the tray is on its way to the board: it leaves its button, and the tray counts it. */
function thrown(kind: BoostKind) {
  // It is thrown from its icon in the tray to the board (boardView animDrop); with reduced motion it only appears.
  const r = boostButton(kind)?.querySelector('.icon')?.getBoundingClientRect();
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  view.dropFrom(r && !calm ? { x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width } : null);
  save.boosts[kind]--;
  store(save);
  renderTray();
  trayCue(kind, 'thrown');
}

/** "1 Lumen", "12 Lumens". */
const lumens = (n: number) => `${n} ${n === 1 ? TOKEN_NAME.one : TOKEN_NAME.many}`;

/**
 * Buys one power-up of a kind for the tray, at its price now (shop.ts: dearer with each one held), if
 * the tokens are there. The one way a power-up is bought: from the tray in a level, and in the shop.
 */
function payBoost(kind: BoostKind): boolean {
  const cost = price(kind, save.boosts[kind]);
  if (save.tokens < cost) return false;
  save.tokens -= cost;
  save.boosts[kind]++;
  store(save);
  renderCoins();
  sfx.coin();
  return true;
}

function buyBoost(kind: BoostKind) {
  const cost = price(kind, save.boosts[kind]);
  const afford = save.tokens >= cost;
  modal(`
    <h2 class="outline">${BOOST_NAME[kind]}</h2>
    <div class="buy-boost"><img src="${art(`power-${kind}`)}" alt=""><b>+1</b></div>
    <div class="sub">Lands on a random gem.</div>
    <div class="buy-wallet"><img src="${art('token')}" alt="">You have ${lumens(save.tokens)}</div>
    ${afford ? '' : `<div class="sub buy-short">Not enough ${TOKEN_NAME.many}. Win levels to earn them!</div>`}
    <div class="row buy-row">
      <button class="btn buy-btn" data-act="buy" ${afford ? '' : 'disabled'} aria-label="Buy for ${lumens(cost)}">Buy<span><img src="${art('token')}" alt="">${cost}</span></button>
      <button class="btn btn-ghost" data-act="close">Not now</button>
    </div>`, {
    buy: () => {
      if (!payBoost(kind)) return;
      renderTray();
      trayCue(kind, 'got');
    },
    close: () => {},
  });
}

/** What each power-up does once it has landed, as the shop says it. */
const BOOST_DOES: Record<BoostKind, string> = { propeller: 'Flies off to hit a piece', rocket: 'Blasts a whole line', bomb: 'Blasts all around it', orb: 'Clears a whole colour' };

/**
 * The shop, from home: the tray's power-ups, bought with tokens ahead of a level at the prices the
 * tray asks in one (payBoost). A row per kind: how many are held, and a button with what the next one
 * costs. Buying changes the rows in place; only Done closes the card.
 */
function shop() {
  const row = (k: BoostKind) => `<div class="shop-row" data-kind="${k}">
      <span class="shop-icon"><img src="${art(`power-${k}`)}" alt=""><b class="shop-held"></b></span>
      <span class="shop-what"><b>${BOOST_NAME[k]}</b><small>${BOOST_DOES[k]}</small></span>
      <button class="btn shop-buy" data-buy="${k}"><img src="${art('token')}" alt=""><span></span></button></div>`;
  modal(
    `<h2 class="outline">Shop</h2>
    <div class="buy-wallet shop-wallet"><img src="${art('token')}" alt=""><span></span></div>
    <div class="shop well">${BOOST_KINDS.map(row).join('')}</div>
    <div class="sub shop-note"></div>
    <div class="row"><button class="btn" data-act="done">Done</button></div>`,
    { done: () => {} },
    0,
    'app',
    'shop-card',
  );
  const card = $('card');
  const paint = () => {
    card.querySelector('.shop-wallet span')!.textContent = `You have ${lumens(save.tokens)}`;
    let any = false;
    for (const k of BOOST_KINDS) {
      const el = card.querySelector<HTMLElement>(`[data-kind="${k}"]`)!;
      const held = save.boosts[k];
      const cost = price(k, held);
      const afford = save.tokens >= cost;
      any ||= afford;
      el.classList.toggle('held', held > 0);
      el.querySelector('.shop-held')!.textContent = String(held);
      const b = el.querySelector<HTMLButtonElement>('.shop-buy')!;
      b.querySelector('span')!.textContent = String(cost);
      b.disabled = !afford;
      b.setAttribute('aria-label', `Buy a ${BOOST_NAME[k]} for ${lumens(cost)}: ${held} held`);
    }
    const note = card.querySelector<HTMLElement>('.shop-note')!;
    note.textContent = any ? 'They wait in your tray, ready in any level. Each costs more the more you hold.' : `Not enough ${TOKEN_NAME.many}. Win levels to earn them!`;
    note.classList.toggle('buy-short', !any);
  };
  paint();
  card.querySelectorAll<HTMLButtonElement>('[data-buy]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = b.dataset.buy as BoostKind;
      if (!payBoost(k)) return;
      paint();
      // The one just bought drops into its slot.
      const icon = card.querySelector<HTMLElement>(`[data-kind="${k}"] .shop-icon`)!;
      icon.classList.remove('got');
      void icon.offsetWidth;
      icon.classList.add('got');
    }),
  );
}

/**
 * After a turn the HUD shows exactly what the rules say. The score catches up at once (blasts score
 * without popups); the goal counters do when the last flying piece has landed (see collected), or
 * after a while if one never does. A new turn or level cancels the wait.
 */
function settleHud() {
  if (!game) return;
  scoreTarget = Math.max(scoreTarget, game.score);
  settling = true;
  clearTimeout(settleTimer);
  settleTimer = window.setTimeout(settleGoals, 1600);
  if (flying.every((n) => n === 0)) settleGoals();
}

function settleGoals() {
  cancelSettle();
  if (!game) return;
  shown = game.goals.map((x) => x.left);
  flying = game.goals.map(() => 0);
  game.goals.forEach((_, i) => updateGoal(i));
}

function cancelSettle() {
  settling = false;
  clearTimeout(settleTimer);
}

function collectTarget(k: GoalKind) {
  const i = goalIndex(k);
  if (i < 0 || shown[i] - flying[i] <= 0) return null;
  flying[i]++;
  const r = goalSlots[i].img.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width };
}

function collected(k: GoalKind) {
  const i = goalIndex(k);
  if (i < 0 || !game) return;
  flying[i] = Math.max(0, flying[i] - 1);
  shown[i] = Math.max(game.goals[i].left, shown[i] - 1);
  updateGoal(i, true);
  if (settling && flying.every((n) => n === 0)) settleGoals();
}

/** An ember spread: its counter counts one up, with a jolt. */
function goalGrew(k: GoalKind) {
  const i = goalIndex(k);
  if (i < 0) return;
  shown[i]++;
  updateGoal(i, true);
}

function goalIndex(k: GoalKind) {
  if (!game) return -1;
  return game.goals.findIndex((g) =>
    g.kind.type === 'gem' ? k.type === 'gem' && k.color === g.kind.color : g.kind.type === k.type,
  );
}

let goalSlots: { el: HTMLElement; img: HTMLImageElement; n: HTMLElement }[] = [];

/** Builds the goal slots once per level; updateGoal changes only their numbers. */
function renderGoals() {
  if (!game) return;
  if (game.endless) return renderStage();
  const box = $('goals');
  box.innerHTML = game.goals.map((g) => goalChip(g.kind, '')).join('');
  goalSlots = [...box.querySelectorAll<HTMLElement>('.goal')].map((el) => ({
    el,
    img: el.querySelector('img')!,
    n: el.querySelector<HTMLElement>('.n')!,
  }));
  game.goals.forEach((_, i) => updateGoal(i));
}

function updateGoal(i: number, pulse = false) {
  const slot = goalSlots[i];
  if (!slot) return;
  const done = shown[i] <= 0;
  slot.n.textContent = done ? '✓' : String(shown[i]);
  slot.el.classList.toggle('done', done);
  if (pulse) {
    // The counter takes the hit: restart its little jump each time a piece lands.
    slot.el.classList.remove('pulse');
    void slot.el.offsetWidth;
    slot.el.classList.add('pulse');
  }
}

let badge: HTMLElement | null = null;
function movesBadge() {
  return (badge ??= document.querySelector<HTMLElement>('.moves-badge')!);
}

/** The score box shows shownScore (it climbs to scoreTarget by itself, see the ticker). */
function renderScore() {
  $('score').textContent = shownScore.toLocaleString();
  updateStarBar(shownScore);
}

/**
 * Endless: the moves the counter shows while a chain plays (null with none playing): the count less the
 * moves made, without what the chain earns back, which the rules know from its first move but the
 * player only sees happen. The chain's end shows the rest (playChain).
 */
let chainMoves: number | null = null;

function renderMoves() {
  if (!game) return;
  const n = game.endless && chainMoves !== null ? Math.max(0, Math.min(chainMoves, game.movesLeft)) : game.movesLeft;
  $('moves').textContent = String(n);
  movesBadge().classList.toggle('low', n <= 5 && game.status === 'playing');
  movesBadge().classList.toggle('full', game.endless && n >= ENDLESS_MOVES_MAX);
  movesBadge().classList.remove('bonus');
}

/** Endless: a chain earned `n` moves back. A "+n" rises off the counter, which rings green and kicks. */
function movesEarned(n: number) {
  const b = movesBadge();
  const plus = document.createElement('b');
  plus.className = 'moves-plus';
  plus.textContent = `+${n}`;
  plus.addEventListener('animationend', () => {
    plus.remove();
    // (Left on, its kick would keep the last moves' own alarm from playing.)
    if (!b.querySelector('.moves-plus')) b.classList.remove('earned');
  });
  b.appendChild(plus);
  b.classList.remove('earned');
  void b.offsetWidth;
  b.classList.add('earned');
  sfx.star(Math.min(2, n - 1));
}

/** Endless: the best to beat in this run (0: no run before it). */
let toBeat = 0;

/**
 * Endless has no goals: their box holds the stage instead. Its gem and a pip a stage, lit as far as
 * the run has climbed, over the best to beat (which turns to "New best!" the moment the score passes it).
 */
function renderStage() {
  if (!game) return;
  const n = game.stage + 1;
  $('hud').dataset.stage = String(n);
  $('goals').innerHTML = `<div class="stage-box st${n}">
      <span class="stage-now">${stageGem(game.stage)}<span class="stage-text"><span class="label">Stage</span><span class="stage-pips">${STAGES.map((_, i) => `<i class="st${i + 1}${i < n ? ' on' : ''}"></i>`).join('')}</span></span></span>
      <span class="stage-best" id="stage-best"></span>
    </div>`;
  goalSlots = [];
  beaten = null;
  $('level-name').textContent = levelTitle(game);
  updateStageBar(shownScore);
}

/** Whether the best line says the best is beaten (null: not painted yet). */
let beaten: boolean | null = null;

/**
 * Endless: the bar under the score is the way to the next stage (full at the last), with the score
 * the stage begins at under it. The stage moves on when a chain closes, so the bar waits full until then.
 */
function updateStageBar(score: number) {
  if (!game) return;
  const from = STAGES[game.stage].from;
  const next = STAGES[game.stage + 1];
  $('starfill').style.width = `${next ? Math.max(0, Math.min(100, ((score - from) / (next.from - from)) * 100)) : 100}%`;
  const text = next ? `Next <b>${next.from.toLocaleString()}</b>` : 'Top stage';
  const el = $('stage-next');
  if (el.dataset.text !== text) el.innerHTML = el.dataset.text = text;
  const now = toBeat > 0 && score > toBeat;
  const best = document.getElementById('stage-best');
  if (!best || beaten === now) return;
  // (Not on the first paint: a run opened again past its best was told already.)
  if (now && beaten === false) sfx.star(2);
  beaten = now;
  best.className = `stage-best${now ? ' beaten' : ''}`;
  best.innerHTML = now ? '<b>New best!</b>' : toBeat ? `<span class="label">Best</span><b>${toBeat.toLocaleString()}</b>` : '<span class="label">First run</span>';
}

/**
 * Endless: the run has climbed a stage. The aurora turns to the stage's colour, the HUD's gem and pips
 * move on, and over the board the new gem stamps down on turning rays with the stage's name on a
 * ribbon and what it makes harder. It plays over the board without stopping it: the crates rise under it.
 */
function stageUp(g: Game) {
  setAurora(g.stage);
  renderStage();
  $('goals').querySelector('.stage-box')?.classList.add('up');
  sfx.cheer(2);
  $('stage-up')?.remove();
  const area = boardArea();
  const el = document.createElement('div');
  el.id = 'stage-up';
  el.className = `stage-up st${g.stage + 1}`;
  el.style.top = `${Math.round(area.y + area.h * 0.4)}px`;
  el.innerHTML = `<i class="stage-up-wash"></i><span class="stage-up-gem"><i></i>${stageGem(g.stage, 'big')}</span><b class="stage-up-name">Stage ${g.stage + 1}</b>${stageNews(g.stage)
    .slice(0, 2)
    .map((t) => `<em>${t}</em>`)
    .join('')}`;
  // (The wash is the last thing to finish.)
  el.addEventListener('animationend', (e) => e.target === el && el.remove());
  document.body.appendChild(el);
}

function renderCoins() {
  $('hud-coins').textContent = String(save.coins);
  for (const where of ['home', 'map']) {
    $(`${where}-coins`).textContent = String(save.coins);
    $(`${where}-tokens`).textContent = String(save.tokens);
    $(`${where}-tokens`).parentElement!.setAttribute('aria-label', lumens(save.tokens));
  }
}

function updateStarBar(score: number) {
  if (!game) return;
  if (game.endless) return updateStageBar(score);
  const [, two, three] = game.level.stars;
  const max = three * 1.08;
  $('starfill').style.width = `${Math.min(100, (score / max) * 100)}%`;
  const s2 = document.querySelector<HTMLElement>('.starbar .s2')!;
  const s3 = document.querySelector<HTMLElement>('.starbar .s3')!;
  s2.style.left = `${(two / max) * 100}%`;
  s3.style.left = `${(three / max) * 100}%`;
  s2.classList.toggle('on', score >= two);
  s3.classList.toggle('on', score >= three);
}

function earn(coins: number) {
  save.coins += coins;
  store(save);
  renderCoins();
  sfx.coin();
  toast(`+${coins} coin${coins === 1 ? '' : 's'}`);
  document.querySelectorAll('.coin-pill:not(.token-pill)').forEach((el) => {
    el.classList.remove('bump');
    void (el as HTMLElement).offsetWidth;
    el.classList.add('bump');
  });
}

/**
 * The end-of-level show starts under "Level Complete!". From when the words go up (ms): `glow`, the
 * moves counter lights up; `stars`, the first star leaves it, to land just after the words have gone
 * (they are up for 1140 and a star flies for 500); and `none`, with no star to send (only power-ups
 * still on the board), those start to swell as the words go.
 */
const BONUS_LEAD = { glow: 300, stars: 720, none: 900 };

async function win() {
  if (!game) return;
  const g = game;
  view.busy = true;
  sfx.levelDone();
  const before = g.score;
  const left = g.movesLeft;
  const turn = g.finale();
  const words = view.banner('Level Complete!', 0x8dff8d, 0.95);
  if (!turn.phases.length) {
    await words;
    if (game !== g) return;
    renderMoves();
  } else {
    const events = turn.phases.flatMap((ph) => ph.events);
    // The blasts' own points have no popups: they are counted as the power-ups go off (bonusBlast).
    const popped = events.reduce((sum, e) => sum + (e.type === 'score' ? e.amount : 0), 0);
    // Leftover moves with no gem to turn send no star.
    const sent = events.filter((e) => e.type === 'transform' && e.bonus !== undefined).length;
    bonus = { moves: left, points: g.score - before - popped };
    // A tap hurries the show along; not in its first moment, when it may be one meant for the game.
    const began = performance.now();
    const hurry = () => {
      // (Not once the level was left mid-show: the tap is for whatever is up now.)
      if (game === g && performance.now() - began >= 400) view.hurry(true);
    };
    document.addEventListener('pointerdown', hurry);
    try {
      // Under the words the show starts: each leftover move leaves the counter as a shooting star
      // (bonusSent counts it down) and turns a gem into a power-up; then they go off in a chain.
      await view.wait(BONUS_LEAD.glow);
      if (game !== g) return;
      if (sent) movesBadge().classList.add('bonus');
      else $('moves').textContent = '0';
      await view.wait((sent ? BONUS_LEAD.stars : BONUS_LEAD.none) - BONUS_LEAD.glow);
      if (game !== g) return;
      await Promise.all([view.play(turn.phases, true), words]);
      if (game !== g) return;
      $('moves').textContent = '0';
      view.sync();
      // A breath on the settled board before the card.
      await view.wait(250);
      if (game !== g) return;
    } finally {
      document.removeEventListener('pointerdown', hurry);
      // (A board that was left has dropped the hurry itself, and the one up now may have its own.)
      if (game === g) view.hurry(false);
      movesBadge().classList.remove('bonus');
    }
  }
  earn(turn.coins);
  // The card says the final score: the counter above it is there already, not still climbing.
  shownScore = scoreTarget = Math.max(scoreTarget, g.score);
  renderScore();
  // A challenge counts for the challenge only: no stars, Lumens or levels opened.
  if (bare) return bareDone(g);
  const stars = g.stars();
  const id = g.level.id;
  save.stars[id] = Math.max(save.stars[id] ?? 0, stars);
  save.best[id] = Math.max(save.best[id] ?? 0, g.score);
  save.unlocked = Math.max(save.unlocked, Math.min(LEVELS.length, id + 1));
  const tokens = tokensFor(id, stars, g.clean);
  save.tokens += tokens.total;
  // Back on the map, the world of the level that comes next.
  world = worldOf(Math.min(LEVELS.length, id + 1));
  const rewards = claimRewards();
  // Won and paid: nothing to open back in (in the same write as the win, so never paid twice).
  delete save.levelInPlay;
  store(save);
  sfx.win();
  const next = LEVELS.find((l) => l.id === id + 1);
  modal(`
    ${winTitle('Brilliant!')}
    <div class="sub">Level ${id} complete</div>
    <div class="big-stars">${[1, 2, 3].map((k) => `<span class="slot"><img src="${art('tile-yellow')}" data-star="${k}" alt=""></span>`).join('')}</div>
    <div class="stat outline">Score ${g.score.toLocaleString()}</div>
    <div class="stat outline"><img class="coin" src="${art('coin')}" alt=""> +${g.coins} coins</div>
    <div class="token-tray">
      <div class="token-head"><span class="label">${TOKEN_NAME.many}</span><b class="outline" id="token-sum" aria-label="${lumens(tokens.total)}">+0</b></div>
      <div class="token-lines">${tokens.lines.map(tokenLine).join('')}</div>
    </div>
    ${rewards.map(rewardLine).join('')}
    ${canChallenge(g) ? '<div class="row"><button class="btn btn-blue" data-act="challenge">Challenge a friend</button></div>' : ''}
    <div class="row">
      <button class="btn btn-second" data-act="map">Map</button>
      ${next ? '<button class="btn" data-act="next">Next level</button>' : '<button class="btn" data-act="again">Play again</button>'}
    </div>`, {
    map: showMap,
    next: () => next && levelIntro(next),
    again: () => startLevel(g.level),
    challenge: () => challengeCards.pick({ level: id, seed: g.seed, steps: g.steps }, showMap),
  }, 500); // a player tapping to hurry the show may still be tapping as the card comes up
  for (let k = 1; k <= stars; k++) {
    setTimeout(() => {
      document.querySelector(`[data-star="${k}"]`)?.classList.add('on');
      sfx.star(k - 1);
    }, 250 + k * 380);
  }
  // After the stars, the tokens stamp in one by one, the count climbing with them; the ones missed
  // show as a faded ghost in their socket.
  let sum = 0;
  document.querySelectorAll<HTMLElement>('[data-token]').forEach((el, i) => {
    setTimeout(() => {
      if (!el.isConnected) return;
      el.classList.add('in');
      if (!el.classList.contains('got')) return;
      sfx.coin();
      const total = $('token-sum');
      total.textContent = `+${++sum}`;
      total.classList.remove('bump');
      void total.offsetWidth;
      total.classList.add('bump');
    }, 550 + stars * 380 + i * 340);
  });
}

/** What the shop's currency is called, wherever the game says it. */
const TOKEN_NAME = { one: 'Lumen', many: 'Lumens' };

/** What each token line on the win card says. */
const TOKEN_LINE: Record<TokenLine, string> = { win: 'Won', clean: 'No extra moves', stars: '3 stars', hard: 'Hard, no extra moves' };

function tokenLine(l: { line: TokenLine; got: boolean }) {
  return `<span class="token-line ${l.got ? 'got' : 'missed'}" data-token><i class="token-slot"><img src="${art('token')}" alt=""></i><small class="outline">${TOKEN_LINE[l.line]}</small></span>`;
}

/** Gives every reward the stars have earned (a world's chest, its all-stars bonus) and returns them. */
function claimRewards(): Reward[] {
  const due = dueRewards(save.stars, save.claimed);
  for (const r of due) {
    save.claimed[r.kind].push(r.world);
    for (const [k, n] of rewardBoosts(r)) save.boosts[k] += n;
  }
  return due;
}

function rewardLine(r: Reward) {
  const what = r.kind === 'chest' ? `${WORLDS[r.world].name} chest` : `All ${WORLDS[r.world].name} stars!`;
  const got = rewardBoosts(r)
    .map(([k, n]) => `<span class="reward-boost"><img src="${art(`power-${k}`)}" alt="${BOOST_NAME[k]}">${n > 1 ? `×${n}` : ''}</span>`)
    .join('');
  return `<div class="reward reward-${r.kind}"><img src="${art(r.kind === 'chest' ? 'chest-open' : 'tile-yellow')}" alt="">
    <span class="outline">${what}</span><b class="outline reward-boosts">${got}</b></div>`;
}

/** Whether the level just won can go to a friend: played on the clock, with no tray power-ups or bought moves. */
const canChallenge = (g: Game) => clocked && g.clean && friends.list.length > 0;

/**
 * A challenge has been played (won, out of moves, or given up): the run goes to the server, which
 * counts it from the seed, and the card shows how it went against the friend's.
 */
function bareDone(g: Game) {
  const b = bare;
  if (!b) return showMap();
  bare = null;
  // Offline: it stays in the save and goes when the line is back (sendPendingTry).
  if (b.send(g.steps)) delete save.challengeTry;
  else {
    save.challengeTry = { ...b.key, steps: g.steps };
    toast('Not connected: your score goes when you are back online.');
  }
  store(save);
  b.result({ score: g.score, won: g.status === 'won' }, showHome);
}

function outOfMoves() {
  if (!game) return;
  const g = game;
  // A challenge has no bought moves: out of moves, it's over.
  if (bare) return bareDone(g);
  sfx.lose();
  const left = g.goals
    .filter((x) => x.left > 0)
    .map((x) => goalChip(x.kind, x.left))
    .join('');
  const afford = save.coins >= COINS.continueCost;
  const remaining = g.goals.reduce((s, x) => s + x.left, 0);
  modal(`
    <h2 class="outline">Out of moves!</h2>
    <div class="sub">${remaining <= 5 ? 'So close! ' : ''}Still to go:</div>
    <div class="goal-row${g.goals.length > 4 ? ' many' : ''}">${left}</div>
    <div class="row">
      <button class="btn btn-orange" data-act="buy" ${afford ? '' : 'disabled'}>
        +${COINS.continueMoves} moves &nbsp;<img class="coin" src="${art('coin')}" alt="" style="width:24px;vertical-align:-5px"> ${COINS.continueCost}
      </button>
    </div>
    ${afford ? '' : '<div class="sub" style="margin:10px 0 0">Not enough coins. Earn them with power-ups and combos!</div>'}
    <div class="row"><button class="btn btn-ghost" data-act="quit">Give up</button></div>`, {
    buy: () => {
      if (save.coins < COINS.continueCost) return;
      save.coins -= COINS.continueCost;
      store(save);
      renderCoins();
      sfx.coin();
      g.addMoves(COINS.continueMoves);
      renderMoves();
      idle(g);
    },
    quit: () => failed(g.level),
  });
}

function failed(lvl: LevelDef) {
  modal(`
    <h2 class="outline">Level failed</h2>
    <div class="sub">Every gem has its day. Try again?</div>
    <div class="row">
      <button class="btn btn-second" data-act="map">Map</button>
      <button class="btn" data-act="retry">Retry</button>
    </div>`, {
    map: showMap,
    retry: () => startLevel(lvl),
  });
}

function pauseMenu() {
  // Not mid-turn: restarting or leaving would pull the board out from under the animation.
  if (!game || view.busy) return;
  sfx.click();
  const g = game;
  modal(`
    <h2 class="outline">Paused</h2>
    <div class="sub">${g.endless ? levelTitle(g) : `Level ${g.level.id}: ${g.level.name}`}</div>
    <div class="row"><button class="btn" data-act="resume">Resume</button></div>
    ${
      // One try at a challenge: leaving it counts what was scored.
      bare
        ? '<div class="row"><button class="btn btn-second" data-act="giveup">Give up</button></div>'
        : `<div class="row">
      <button class="btn btn-blue" data-act="restart">Restart</button>
      <button class="btn btn-second" data-act="map">Map</button>
    </div>`
    }
    <div class="row toggle"><button class="btn btn-ghost" data-act="settings">Settings</button></div>`, {
    resume: () => {},
    restart: () => startLevel(g.level),
    map: showMap,
    giveup: () => bareDone(g),
    settings: () => settings(pauseMenu),
  });
}

// --- bits ----------------------------------------------------------------------------------------

/**
 * Shows a card; any of its buttons closes it, then runs that button's action. For `calmMs` after it
 * opens the buttons ignore taps (ones still meant for what was before). `kind` is a class the card
 * wears while it shows this (style.css lays some cards out by it); the next card takes it off.
 */
function modal(html: string, actions: Record<string, () => unknown>, calmMs = 0, owner: typeof cardOwner = 'app', kind = '') {
  cardOwner = owner;
  const card = $('card');
  const opened = performance.now();
  card.className = kind ? `card ${kind}` : 'card';
  card.innerHTML = html;
  $('modal').classList.remove('hidden');
  card.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
    b.addEventListener('click', () => {
      if (performance.now() - opened < calmMs) return;
      sfx.click();
      closeModal();
      actions[b.dataset.act!]?.();
      // What the card changed (a name, a face, a power-up bought) shows on home's tiles.
      paintHome();
      // A card closed with nothing after it: a friend's invite that waited for it.
      if (!modalOpen()) versus?.idle();
    }),
  );
}

function modalOpen() {
  return !$('modal').classList.contains('hidden');
}

function closeModal() {
  $('modal').classList.add('hidden');
}

function toast(text: string) {
  const t = $('toast');
  t.textContent = text;
  t.classList.remove('show');
  void t.offsetWidth;
  t.classList.add('show');
}

/** The switches in Settings, in order, each with its icon (the inside of a 24x24 SVG). */
const SETTINGS: { key: keyof Pick<SaveData, 'music' | 'sound' | 'vibration' | 'hints'>; label: string; icon: string }[] = [
  { key: 'music', label: 'Music', icon: '<path d="M9 5.2 19 3v12.4a2.8 2.8 0 1 1-2-2.7V7.7l-6 1.3v8.4a2.8 2.8 0 1 1-2-2.7z"/>' },
  {
    key: 'sound',
    label: 'Sound',
    icon: '<path d="M3.5 9.6c0-.6.4-1 1-1h2.8l3.9-3.4c.7-.6 1.6-.1 1.6.7v12.2c0 .8-.9 1.3-1.6.7l-3.9-3.4H4.5c-.6 0-1-.4-1-1z"/><path class="line" d="M15.8 9.3a4 4 0 0 1 0 5.4M18.3 6.6a7.6 7.6 0 0 1 0 10.8"/>',
  },
  {
    key: 'vibration',
    label: 'Vibration',
    icon: '<path fill-rule="evenodd" d="M9.5 3.5h5a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zm-.2 2.3v10h5.4v-10zM12 17a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/><path class="line" d="M4.6 8.5v7M19.4 8.5v7M1.8 10.5v3M22.2 10.5v3"/>',
  },
  {
    key: 'hints',
    label: 'Hints',
    icon: '<path d="M12 2.5a6.3 6.3 0 0 0-3.8 11.3c.7.6 1.1 1.3 1.2 2.2h5.2c.1-.9.5-1.6 1.2-2.2A6.3 6.3 0 0 0 12 2.5z"/><rect x="9.3" y="17.1" width="5.4" height="1.9" rx=".95"/><rect x="10.2" y="19.9" width="3.6" height="1.7" rx=".85"/>',
  },
];

/**
 * Settings' way into the Profile card: a wide button wearing the player's own face in a porthole, with
 * their name beside it once they have one ("Profile" alone until then). Drawn again with the card, so
 * a face or name changed in Profile shows as soon as its Done comes back here.
 */
function profileButton() {
  const name = esc(save.name.trim());
  return `<button class="btn btn-blue profile-btn" data-act="profile">
      <span class="profile-face porthole">${faceSvg(save.face, 'face')}</span>
      <span class="profile-who">${name ? `<small>Profile</small><b>${name}</b>` : '<b>Profile</b>'}</span>
      <svg class="profile-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.5l6.5 6.5L9 18.5"/></svg></button>`;
}

/**
 * The settings card; `back` runs when it closes (back to the menu it was opened from). `home`: opened
 * from the home screen, the only place that offers Profile (and in it Reset progress: never in the
 * middle of a level or match).
 */
function settings(back: () => void, home = false) {
  const row = (s: (typeof SETTINGS)[number]) => `<button class="setting" data-set="${s.key}" aria-label="${s.label}" aria-pressed="${save[s.key]}">
      <span class="setting-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${s.icon}</svg></span>
      <span class="setting-name">${s.label}</span><span class="switch"><i></i></span></button>`;
  const reopen = () => settings(back, home);
  modal(
    `
    <h2 class="outline">Settings</h2>
    ${home ? profileButton() : ''}
    <div class="settings">${SETTINGS.map(row).join('')}</div>
    ${installed() ? '' : '<div class="row"><button class="btn btn-second" data-act="install">Install the app</button></div>'}
    <div class="row"><button class="btn" data-act="done">Done</button></div>`,
    { done: back, profile: () => versus.profile(reopen, confirmReset), install: () => void installApp(reopen) },
    0,
    'app',
    home ? 'with-profile' : '',
  );
  // The switches flip in place; only Done closes the card.
  $('card').querySelectorAll<HTMLButtonElement>('[data-set]').forEach((b) =>
    b.addEventListener('click', () => {
      const key = b.dataset.set as (typeof SETTINGS)[number]['key'];
      save[key] = !save[key];
      store(save);
      applySettings();
      b.setAttribute('aria-pressed', String(save[key]));
      sfx.click();
    }),
  );
}

/** Asks once before starting the progress over; `back` returns to Profile if the player keeps it. */
function confirmReset(back: () => void) {
  modal(
    `<h2 class="outline">Reset progress?</h2>
    <div class="sub">Back to level 1 with the starting coins. Your stars, best scores, ${TOKEN_NAME.many}, power-ups and rewards are all lost. Your settings and name stay.</div>
    <div class="row">
      <button class="btn" data-act="keep">Keep</button>
      <button class="btn btn-ghost" data-act="reset">Reset</button>
    </div>`,
    {
      keep: back,
      reset: () => {
        resetProgress(save);
        world = worldOf(save.unlocked);
        showHome();
        toast('Progress reset. Back to level 1!');
      },
    },
    400,
  );
}

/**
 * Settings' Install: the browser's own install offer where it has one, else how to do it from the
 * browser (Safari never offers it; Chrome offers it once). `back` returns to settings.
 */
async function installApp(back: () => void) {
  const accepted = await install();
  if (accepted !== null) {
    if (accepted) toast('Installed! Open Swap Duel from your home screen.');
    return back();
  }
  // Newer iPhones' Safari keeps Share behind ••• beside the address bar; Chrome, Firefox and Edge on an
  // iPhone have their own Share in the address bar, which can add to the home screen too.
  const how = !onIOS()
    ? `Open your browser's menu (<b>⋮</b>) and tap <b>Install app</b> or <b>Add to Home screen</b>.`
    : /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent)
      ? `Tap <b>Share</b> (the square with an arrow, in the address bar), then <b>Add to Home Screen</b>.`
      : `Tap <b>Share</b>, the square with an arrow. Don't see it? Tap <b>•••</b> beside the address bar first. Then tap <b>Add to Home Screen</b> (scroll down, or tap <b>More</b>, if it isn't showing).`;
  modal(
    `<h2 class="outline">Install</h2>
    <div class="sub">${how}</div>
    <div class="sub">Opened the link inside a chat app? Open it in ${onIOS() ? 'Safari' : 'Chrome'} first: apps can only be installed from there.</div>
    <div class="row"><button class="btn" data-act="ok">OK</button></div>`,
    { ok: back },
  );
}

/** Puts the saved settings into effect. */
function applySettings() {
  sfx.enabled = save.sound;
  music.setEnabled(save.music);
  haptics.enabled = save.vibration;
  if (view) {
    view.hints = save.hints;
    if (!save.hints) view.setHint(null);
  }
}

void boot();
