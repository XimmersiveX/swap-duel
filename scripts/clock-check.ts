// ADR 0002 prototype check: every level played by a random bot with the clock on.
// Checks: board settled after each move (full, no match), the same moves on a second copy give the
// same board (deterministic), and prints how long moves take on the clock.
// Run: npx vite-node scripts/clock-check.ts [seeds]  (PHASES=1: the old phase engine, as ?phases)
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { Rng } from '../src/logic/rng';
import { makeMove, picture, unsettled } from './sim';

if (process.env.OLD) throw new Error('OLD=1 is now PHASES=1 (the old phase engine)');
const seeds = Number(process.argv[2] ?? 2);
let moves = 0;
let problems = 0;
const ends: number[] = [];
const flights: number[] = [];
const t0 = Date.now();
for (const level of LEVELS) {
  for (let seed = 1; seed <= seeds; seed++) {
    const a = new Game(level, seed * 1000 + level.id);
    const b = new Game(level, seed * 1000 + level.id);
    const rng = new Rng(seed);
    while (a.status === 'playing') {
      const ms = a.board.validMoves();
      if (!ms.length) {
        console.log(`L${level.id} s${seed}: no move\n${picture(a)}`);
        problems++;
        break;
      }
      const m = rng.pick(ms);
      let t;
      try {
        t = makeMove(a, m.a, m.b);
      } catch (err) {
        console.log(`L${level.id} s${seed} move ${moves}: ${(err as Error).message} on move ${JSON.stringify(m)}`);
        problems++;
        break;
      }
      makeMove(b, m.a, m.b);
      moves++;
      if (!t) {
        console.log(`L${level.id}: move refused`);
        problems++;
        break;
      }
      const ph = t.phases[0];
      if (ph.times?.length) ends.push(ph.times[ph.times.length - 1]);
      const launched = new Map<string, number>();
      ph.events.forEach((e, i) => {
        if (e.type === 'activate' && e.keys) for (const k of e.keys) launched.set(k, ph.times![i]);
        if (e.type === 'land') flights.push(ph.times![i] - (launched.get(e.key) ?? NaN));
      });
      const { empty, matches: groups } = unsettled(a);
      if (empty || groups) {
        console.log(`L${level.id} s${seed} move ${moves}: ${empty} empty, ${groups} matches left\n${picture(a)}`);
        problems++;
        break;
      }
      if (picture(a) !== picture(b)) {
        console.log(`L${level.id} s${seed}: copies differ`);
        problems++;
        break;
      }
    }
  }
}
const q = (xs: number[], p: number) => [...xs].sort((x, y) => x - y)[Math.floor(p * (xs.length - 1))];
console.log(`${moves} moves, ${problems} problems, ${Date.now() - t0} ms`);
console.log(`move length ms: p50 ${q(ends, 0.5)} p90 ${q(ends, 0.9)} max ${q(ends, 1)}`);
console.log(`propeller flights: ${flights.length}, ms min ${Math.min(...flights)} max ${Math.max(...flights)}`);
