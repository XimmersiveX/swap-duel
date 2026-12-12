// ADR 0002 "move at any time" check: chains of moves on the clock, each move made at a random time
// while the chain still plays. Checks that adding a move never changes what already played (events
// before its time come out the same), that the board ends settled, and that a second copy given the
// same moves at the same times (replaying each chain from its start, where the first carries on from
// a save before its last move) agrees. Run: npx vite-node scripts/chain-check.ts [seeds]
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { Rng } from '../src/logic/rng';
import type { Phase } from '../src/logic/types';
import { picture, unsettled } from './sim';

const seeds = Number(process.argv[2] ?? 2);
/** Every event but falls (whose segments may run on past a new move) that starts before t. */
const before = (ph: Phase, t: number) => ph.events.flatMap((e, i) => (ph.times![i] < t && e.type !== 'fall' ? [JSON.stringify([ph.times![i], e])] : []));
let chains = 0;
let joined = 0;
let tried = 0;
let boosts = 0;
let spreads = 0;
let problems = 0;
const fail = (msg: string) => {
  problems++;
  if (problems < 6) console.log(msg);
};
for (const level of LEVELS) {
  for (let seed = 1; seed <= seeds; seed++) {
    const g = new Game(level, seed * 1000 + level.id);
    const twin = new Game(level, seed * 1000 + level.id);
    const rng = new Rng(seed);
    const log: { a: any; b: any; t: number | null }[] = [];
    while (g.status === 'playing') {
      const first = rng.pick(g.board.validMoves());
      let turn = g.moveAt(first.a, first.b, null);
      log.push({ ...first, t: null });
      if (!turn) {
        fail(`L${level.id}: first move of a chain not taken`);
        break;
      }
      chains++;
      // Up to 3 more moves made while it plays, each at a random time before it ends.
      for (let k = 0; k < 3 && g.status === 'playing'; k++) {
        const ph = turn.phases[0];
        const end = ph.times?.at(-1) ?? 0;
        const last = log.filter((l) => l.t !== null).at(-1)?.t ?? 0;
        if (end <= last) break;
        const t = last + 1 + rng.int(end - last);
        // Now and then a power-up from the tray instead.
        if (rng.next() < 0.15) {
          const kind = rng.pick(['propeller', 'rocket', 'bomb', 'orb'] as const);
          const next = g.boostAt(kind, t);
          if (next) {
            if (before(ph, t).join('\n') !== before(next.phases[0], t).join('\n')) fail(`L${level.id} s${seed}: a tray drop at ${t} ms changed what played before it`);
            log.push({ boost: kind, t } as any);
            boosts++;
            turn = next;
            continue;
          }
        }
        // Try moves until one is taken at t (pieces moving or popping then can't be swapped).
        const moves = rng.shuffle([...g.board.validMoves()]).slice(0, 12);
        for (const m of moves) {
          tried++;
          const next = g.moveAt(m.a, m.b, t);
          if (!next || !next.phases[0].times) continue;
          const was = before(ph, t);
          const now = before(next.phases[0], t);
          if (was.join('\n') !== now.join('\n')) fail(`L${level.id} s${seed}: a move at ${t} ms changed what played before it`);
          log.push({ ...m, t });
          turn = next;
          joined++;
          break;
        }
      }
      if (g.endChain()) spreads++;
      const { empty, matches } = unsettled(g);
      if (empty || matches) {
        fail(`L${level.id} s${seed}: ${empty} empty, ${matches} matches after a chain\n${picture(g)}`);
        break;
      }
      if (!g.board.validMoves().length) break;
    }
    // The twin, given the same moves at the same times, ends on the same board.
    let tw: ReturnType<Game['moveAt']> = null;
    for (const l of log) {
      if (l.t === null) twin.endChain();
      const lb = l as any;
      // The twin replays each chain from its start (no saves), so a carried-on run is checked against a whole one.
      const ch = (twin as unknown as { chain: { saves?: unknown } | null }).chain;
      if (ch) ch.saves = undefined;
      tw = (lb.boost ? twin.boostAt(lb.boost, l.t) : twin.moveAt(l.a, l.b, l.t)) ?? tw;
    }
    if (picture(twin) !== picture(g) || twin.score !== g.score) fail(`L${level.id} s${seed}: the twin differs`);
  }
}
console.log(`${chains} chains, ${joined} moves joined a chain (of ${tried} tried), ${boosts} tray drops, ${spreads} ember spreads, ${problems} problems`);
