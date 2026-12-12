// Endless runs by simulated players of a few strengths: how long a run lasts, the score it ends on and
// the stage it reaches, for tuning STAGES in src/logic/endless.ts. Run: npx vite-node scripts/endless.ts [runs]
import { ENDLESS, STAGES } from '../src/logic/endless';
import { Game } from '../src/logic/game';
import { Rng } from '../src/logic/rng';
import { botMove } from './sim';

const runs = Number(process.argv[2] ?? 20);
const players = [
  { name: 'best', sloppy: 0 },
  { name: 'good', sloppy: 0.3 },
  { name: 'casual', sloppy: 0.7 },
];
const q = (xs: number[], p: number) => xs[Math.floor(p * (xs.length - 1))];
for (const pl of players) {
  const scores: number[] = [];
  const moves: number[] = [];
  const stages = STAGES.map(() => 0);
  for (let i = 0; i < runs; i++) {
    const seed = 104729 * (i + 1);
    const g = new Game(ENDLESS, seed, { bare: true });
    const rng = new Rng(seed ^ 0x5bd1e995);
    let n = 0;
    while (g.status === 'playing' && n < 2000) {
      botMove(g, seed, pl.sloppy, rng);
      n++;
    }
    scores.push(g.score);
    moves.push(n);
    stages[g.stage]++;
  }
  scores.sort((a, b) => a - b);
  moves.sort((a, b) => a - b);
  console.log(
    `${pl.name.padEnd(7)} moves p25 ${q(moves, 0.25)} p50 ${q(moves, 0.5)} p90 ${q(moves, 0.9)}  score p25 ${q(scores, 0.25)} p50 ${q(scores, 0.5)} p90 ${q(scores, 0.9)}  ended in stage ${stages.map((n, s) => `${s + 1}:${n}`).join(' ')}`,
  );
}
