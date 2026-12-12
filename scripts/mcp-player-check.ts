// Check for scripts/mcp-player.ts: drives it through the MCP SDK client (as Claude Code would)
// against a running game server, with a scripted phone as the opponent. Plays a Race, a Take Turns and a
// Scramble (where the phone's moves often change the board under the assistant's last look).
//   npx tsx scripts/mcp-player-check.ts [ws-url]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import WebSocket from 'ws';
import { MatchCopy } from '../src/logic/copy';
import { rulesFingerprint } from '../src/logic/fingerprint';
import type { ServerMsg } from '../src/net/protocol';

const URL = process.argv[2] ?? 'ws://127.0.0.1:8787/ws';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const client = new Client({ name: 'check', version: '0' });
await client.connect(new StdioClientTransport({ command: 'npx', args: ['tsx', 'scripts/mcp-player.ts'], env: { ...process.env, SWAP_DUEL_WS: URL } as Record<string, string> }));
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content[0].text, error: !!r.isError };
};

/** A scripted phone: joins and plays the last valid move now and then, keeping its copy like a phone. */
function opponent(room: string, everyMs: number) {
  const ws = new WebSocket(URL);
  let copy: MatchCopy | null = null;
  let you: 0 | 1 = 1;
  ws.on('open', () => ws.send(JSON.stringify({ t: 'join', room, name: 'Bot', rules: rulesFingerprint() })));
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as ServerMsg;
    if (m.t === 'joined' || m.t === 'state') {
      if (m.t === 'joined') you = m.you;
      if (m.state) copy = new MatchCopy(m.state, m.elapsed);
    } else if (m.t === 'step') {
      if (copy?.receive(you, m.seq, m.step, m.hash).resync) console.log('OPPONENT OUT OF STEP');
    } else if (m.t === 'picks') {
      // Up for whatever the MCP player picks next.
      const theirs = m.picks[1 - you];
      if (theirs && m.picks[you] !== theirs) ws.send(JSON.stringify({ t: 'pick', mode: theirs }));
    } else if (m.t === 'refused') ws.send(JSON.stringify({ t: 'sync' })); // like a phone: rebuild from the server
  });
  const timer = setInterval(() => {
    if (!copy?.canMove(you)) return;
    const moves = copy.match.board(you).validMoves();
    for (const msg of copy.play(you, moves[moves.length - 1], { close: true }).msgs) ws.send(JSON.stringify(msg));
  }, everyMs);
  return { close: () => (clearInterval(timer), ws.close()) };
}

for (const mode of ['race', 'turns', 'scramble'] as const) {
  let r = await call('new_game', { mode, name: 'Checker' });
  console.log(`\n=== ${mode} ===\n` + r.text.split('\n').slice(0, 3).join('\n'));
  const room = /room ([A-Z]{4})/.exec(r.text)![1];
  const opp = opponent(room, mode === 'turns' ? 300 : 1500);
  let plays = 0;
  let errors = 0;
  for (let i = 0; i < 600; i++) {
    r = await call('look', { wait_for: 'my_turn', timeout_s: 20, top: 3 });
    if (/The match is over/.test(r.text)) break;
    if (i === 0) console.log(r.text);
    const p = await call('play', { option: 1 });
    plays++;
    if (p.error) errors++;
    if ((p.error && errors <= 3) || i < 2) console.log('play ->', p.text.split('\n')[0]);
    if (mode !== 'turns') await sleep(200);
  }
  console.log(`after ${plays} plays (${errors} refused by the tool):\n` + r.text.split('\n').slice(0, 8).join('\n'));
  if (mode === 'race') {
    // The room lasts: pick another game in it, which the scripted phone agrees to.
    console.log('rematch ->', (await call('rematch', { mode: 'scramble' })).text.split('\n')[0]);
    await sleep(500);
    const next = await call('look', {});
    if (!/A new match started: Scramble/.test(next.text)) throw new Error(`picking another game did not start it:\n${next.text}`);
    console.log('look -> a new match started: Scramble');
  }
  opp.close();
}
// Errors: joining a room that doesn't exist.
console.log('\nbad join ->', (await call('join_game', { room: 'ZZZZ', name: 'Checker' })).text);
await client.close();
process.exit(0);
