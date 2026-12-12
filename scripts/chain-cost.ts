// How long replaying a chain of n moves takes (ADR 0002): a player swiping every ~400 ms keeps one
// chain going. Run: npx vite-node scripts/chain-cost.ts
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { Rng } from '../src/logic/rng';

for (const id of [1, 20, 34]) {
  const g = new Game(LEVELS[id - 1], 99);
  const rng = new Rng(5);
  let t: number | null = null;
  const costs: string[] = [];
  for (let n = 0; n < 20 && g.status === 'playing'; ) {
    const ms = rng.shuffle([...g.board.validMoves()]);
    let took = false;
    for (const m of ms.slice(0, 10)) {
      const t0 = performance.now();
      const turn = g.moveAt(m.a, m.b, t);
      const dt = performance.now() - t0;
      if (turn?.phases[0]?.times) {
        n++;
        if (n % 5 === 0) costs.push(`${n}: ${dt.toFixed(1)} ms`);
        t = (t ?? 0) + 400;
        took = true;
        break;
      }
    }
    if (!took) t = (t ?? 0) + 100;
  }
  console.log(`L${id}  ${costs.join('  ')}`);
}
