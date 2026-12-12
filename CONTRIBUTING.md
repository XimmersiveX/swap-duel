# Contributing

Swap Duel is a small project with one maintainer. What helps most is hearing where it goes wrong on
phones and browsers that aren't mine, and in two-player games over connections slower or farther
away than mine.

## Report a bug

[Open an issue](https://github.com/XimmersiveX/swap-duel/issues) and include:

- What you did, what you expected, and what happened instead.
- Your phone and browser (for example "Pixel 8, Chrome 131" or "iPhone 15, Safari, iOS 18"), and
  whether you play in the browser or from the installed app on your home screen.
- Where it happened: which level, or which two-player mode (Take Turns, Race, Scramble), and whether
  against a friend or the computer.
- A screenshot or a short screen recording, if you can see it. Crop out anything personal.
- If you run your own server: what its log printed around that time. Look it over first.

Search the open issues first. If yours is there, add what you saw to it instead of opening a new one.

## Ideas and features

Open an issue that describes the problem before writing code. Swap Duel stays small on purpose, so a
feature may be turned down even when it works well. Asking first saves your time.

## Pull requests

- **Fix one problem.** Include everything that fix needs (code, tests, README), and nothing else.
  Cleanups, refactors and a second fix go in their own pull requests.
- **Show that it works.** Say how you found the bug, how you checked the fix on a real phone, and
  what you saw. "Tests pass" isn't enough on its own. For anything you can see, add a before and
  after screenshot to the pull request. Don't commit them.
- **Run the checks:** `npm test` and `npm run typecheck`. A change to the rules or the server also
  runs `npx tsx scripts/two-phones.ts` against a local `npm run server`, and a change to a level
  rechecks its balance with `npx vite-node scripts/balance.ts`.
- **Keep the rules deterministic.** Phones and the server run the same rules separately and must
  agree on every board: no `Math.random()` or clock time in `src/logic/`. `AGENTS.md` explains why.
- **No private data** in code, tests or fixtures: no real names, emails, paths or tokens.
- **Written with an agent?** That's fine. Say which one, and check its work yourself before you open
  the pull request. `AGENTS.md` has what an agent needs to know about this repo.

A pull request that follows all of this can still be closed. It isn't owed a merge, but it will get an
answer.

## License

By contributing, you agree that your work is released under the [MIT license](LICENSE).
