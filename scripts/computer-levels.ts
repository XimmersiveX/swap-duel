// Plays the computer at each of its levels against simulated people of a few strengths, and prints
// how often the person wins, to tune LEVELS in src/client/computer-level.ts. A simulated person is the
// same bot with its own pace and choice, so read the numbers as an order, not as real people.
// Run: npx vite-node scripts/computer-levels.ts [runs] [mode]
import { LEVELS, PACE, pickMove, type Level } from '../src/client/computer-level';
import { rankMoves } from '../src/logic/bot';
import { MODES } from '../src/logic/matches';
import { closeChain, sawOf, type Match, type Mode } from '../src/logic/modes';

/** How a simulated person plays: thinks `pace` ms a move (timed modes), picks among its `top` best. */
const PEOPLE: Record<string, Level> = {
  beginner: { pace: 2, top: 12 },
  casual: { pace: 1.4, top: 6 },
  good: { pace: 1, top: 3 },
  sharp: { pace: 0.7, top: 2 },
};

/** Plays one match, person in seat 0 and the computer in seat 1; returns the finished match. */
function play(mode: Mode, seed: number, person: Level, computer: Level): Match {
  const m = MODES[mode](seed, (seed % 2) as 0 | 1);
  const who = [person, computer];
  // `sinceGo`: when the move gets to the server (Scramble times it from that).
  const move = (p: 0 | 1, sinceGo?: number) => {
    const pick = pickMove(rankMoves(m, p, { peek: false }), who[p], Math.random);
    if (pick) m.submit(p, { ...pick.move, saw: sawOf(m.board(p), pick.move) }, m.log.length, sinceGo);
    // Race: a chain of one move, closed at once (as the computer and the MCP player play it).
    closeChain(m, p);
  };
  if (!m.clock) {
    for (let guard = 0; !m.over && guard < 200; guard++) for (const p of [0, 1] as const) if (m.canMove(p, null)) move(p);
    return m;
  }
  m.apply({ t: 'go' });
  const end = m.clock.countdownMs + m.clock.limitMs;
  // Time to each player's next move, with a little jitter so neither always lands first.
  const gap = (p: number) => who[p].pace * PACE[mode] * (0.8 + Math.random() * 0.4);
  const next = [0, 1].map((p) => m.clock!.countdownMs + gap(p));
  while (!m.over) {
    const p = (next[0] <= next[1] ? 0 : 1) as 0 | 1;
    if (next[p] >= end) {
      m.apply({ t: 'end' });
      break;
    }
    if (m.canMove(p, next[p])) move(p, next[p]);
    next[p] += gap(p);
  }
  return m;
}

const runs = Number(process.argv[2] ?? 20);
const modes = (process.argv[3] ? [process.argv[3]] : ['turns', 'race', 'scramble']) as Mode[];
for (const mode of modes) {
  console.log(`\n${mode}: how often the person wins (and the person's share of the points), per computer level`);
  console.log('level  ' + Object.keys(PEOPLE).map((k) => k.padEnd(14)).join(''));
  LEVELS.forEach((lvl, i) => {
    const cells = Object.values(PEOPLE).map((person) => {
      let wins = 0;
      let share = 0;
      for (let r = 0; r < runs; r++) {
        const m = play(mode, 1000 * i + r + 1, person, lvl);
        if (m.winner() === 0) wins++;
        const [a, b] = [m.standing(0), m.standing(1)];
        share += a / Math.max(1, a + b);
      }
      return `${String(Math.round((100 * wins) / runs)).padStart(3)}% (${Math.round((100 * share) / runs)}%)`.padEnd(14);
    });
    console.log(`${String(i + 1).padStart(5)}  ${cells.join('')}`);
  });
}
