// Plays each level many times with a goal-seeking bot and prints win rates and scores, to tune moves
// and star thresholds. Run: npx vite-node scripts/balance.ts  (or: npx tsx). PHASES=1: levels on the
// old phase engine instead of the clock (ADR 0002), to compare.
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { botMove } from './sim';

const runs = Number(process.argv[2] ?? 30);
const only = process.argv[3] ? Number(process.argv[3]) : 0;
for (const level of LEVELS) {
  if (only && level.id !== only) continue;
  let wins = 0;
  const scores: number[] = [];
  const starCount = [0, 0, 0, 0];
  const left: number[] = [];
  for (let i = 0; i < runs; i++) {
    const seed = 7919 * (i + 1) + level.id;
    const g = new Game(level, seed);
    while (g.status === 'playing') botMove(g, seed);
    if (g.status === 'won') {
      wins++;
      left.push(g.movesLeft);
      g.finale();
    }
    starCount[g.stars()]++;
    scores.push(g.score);
  }
  scores.sort((a, b) => a - b);
  const pct = (n: number) => `${((n / runs) * 100).toFixed(0).padStart(3)}%`;
  const q = (p: number) => scores[Math.floor(p * (scores.length - 1))];
  const avgLeft = left.length ? (left.reduce((s, n) => s + n, 0) / left.length).toFixed(1) : '-';
  console.log(
    `L${level.id} ${level.name.padEnd(20)} win ${((wins / runs) * 100).toFixed(0).padStart(3)}%  moves left ${avgLeft}  score p25 ${q(0.25)} p50 ${q(0.5)} p80 ${q(0.8)}  stars 2+ ${pct(starCount[2] + starCount[3])} 3 ${pct(starCount[3])}`,
  );
}
