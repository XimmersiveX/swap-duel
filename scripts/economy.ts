// Plays the levels in order as simulated players of a few strengths would, earning and spending Lumens
// and coins, to tune the shop's prices (src/logic/shop.ts) and the token lines (src/logic/rewards.ts).
// A player who lost a level last time buys what tray power-ups it can afford (cheapest first, up to the
// level's limit) and places them at the start; out of moves, it buys more moves once if coins allow.
// Run: npx vite-node scripts/economy.ts [players per strength]
import { BOOST_LIMIT, COINS, Game } from '../src/logic/game';
import { LEVELS, WORLDS, worldOf } from '../src/logic/levels';
import { tokensFor } from '../src/logic/rewards';
import { Rng } from '../src/logic/rng';
import { BOOST_KINDS, noBoosts, price } from '../src/logic/shop';
import { botMove, makeBoost } from './sim';

const runs = Number(process.argv[2] ?? 3);
const MAX_TRIES = 8;
const CHEAPEST_FIRST = [...BOOST_KINDS].sort((a, b) => price(a, 0) - price(b, 0));
const STRENGTHS = [
  { name: 'strong', sloppy: 0 },
  { name: 'casual', sloppy: 0.3 },
  { name: 'weak', sloppy: 0.5 },
];

for (const s of STRENGTHS) {
  const perWorld = WORLDS.map(() => ({ tries: 0, earned: 0, spent: 0, bought: noBoosts(), continues: 0, gaveUp: 0 }));
  for (let r = 0; r < runs; r++) {
    const rng = new Rng(1000 + r);
    let tokens = 0;
    let coins = 120;
    const held = noBoosts();
    for (const level of LEVELS) {
      const w = perWorld[worldOf(level.id)];
      let lost = false;
      let won = false;
      for (let t = 0; t < MAX_TRIES && !won; t++) {
        w.tries++;
        const seed = rng.int(2 ** 31);
        const g = new Game(level, seed);
        if (lost) {
          // Stuck last time: stock up on the cheapest power-ups it can afford, then place them.
          for (const k of CHEAPEST_FIRST) {
            while (held[k] < BOOST_LIMIT && tokens >= price(k, held[k])) {
              tokens -= price(k, held[k]);
              w.spent += price(k, held[k]);
              held[k]++;
              w.bought[k]++;
            }
            while (held[k] > 0 && g.canBoost(k) && makeBoost(g, k)) held[k]--;
          }
        }
        let continued = false;
        while (g.status === 'playing') {
          botMove(g, seed, s.sloppy, rng);
          if ((g.status as string) === 'lost' && !continued && coins >= COINS.continueCost) {
            coins -= COINS.continueCost;
            continued = true;
            w.continues++;
            g.addMoves(COINS.continueMoves);
          }
        }
        if (g.status === 'won') {
          g.finale();
          won = true;
          const pay = tokensFor(level.id, g.stars(), g.clean).total;
          tokens += pay;
          w.earned += pay;
        } else lost = true;
        coins += g.coins;
      }
      if (!won) w.gaveUp++;
    }
  }
  console.log(`\n${s.name} (${runs} players, sloppy ${s.sloppy})`);
  perWorld.forEach((w, i) => {
    const per = (n: number) => (n / runs).toFixed(1);
    const bought = BOOST_KINDS.map((k) => `${k} ${per(w.bought[k])}`).join(', ');
    console.log(
      `  ${WORLDS[i].name.padEnd(14)} tries ${per(w.tries)}  earned ${per(w.earned)}  spent ${per(w.spent)}  continues ${per(w.continues)}  gave up ${per(w.gaveUp)}  bought: ${bought}`,
    );
  });
}
