# Contributing to Pexis

Thank you for helping. Pexis is early: the API can still change between minor versions, and APIs marked experimental can change in any release.

## Before you start

- **Questions:** ask in [Discussions](https://github.com/pexis-dev/pexis/discussions).
- **Bugs:** open an issue with the bug form. A small app or test that shows the problem helps most.
- **Security problems:** never in a public issue. See [SECURITY.md](SECURITY.md).
- **New features:** open an issue first and describe the problem it solves. Pexis keeps one way to do each thing, so a feature that adds a second way, an option nobody asked for, or a new dependency is usually declined. Agreeing first saves you work.
- **Small fixes** (typos, docs, an obvious bug with a test): send a pull request directly.

Read [AGENTS.md](AGENTS.md) before writing code. It is written for coding agents and people alike, and holds the rules every change must follow, such as HTML first, one capability registry, and no hooks. [ARCHITECTURE.md](ARCHITECTURE.md) explains how the parts fit, and [STANDARDS.md](STANDARDS.md) lists the web standards Pexis uses and why.

## Setting up

You need Node 24 or later.

```bash
git clone https://github.com/pexis-dev/pexis.git
cd pexis
npm install
npm run dev
```

`npm run dev` serves the demo at http://localhost:3000 and reloads the page when you save. The admin password is printed at startup.

## Making a change

1. One concern per pull request. If it touches the attribute spec, the browser library and the server, say why in one line.
2. New behavior comes with a test. A bug fix comes with a test that fails without the fix. A new field kind needs a parity case in `packages/spec/test/`.
3. A change to the public API updates the guide for app builders, `packages/pexis/AGENTS.md` (its examples run in `packages/pexis/test/guide.test.tsx`), and the package's `README.md` (a test checks every name its examples import).
4. A change to a check rule updates `packages/checks/RULES.md`. Never loosen or skip a check to make something pass; fix the page, or propose the rule change openly with a reason.
5. Accessibility is part of done: labels on every control, alt text on every image, headings in order, everything usable from the keyboard.
6. Docs and comments in plain language. Comments explain why, not what.

Before you push, run:

```bash
npm run typecheck
npm test
npm run check
```

CI runs the same commands on Node 24 and 26, plus the Postgres and MySQL driver tests, the install test, and the browser tests (`npm run test:browsers`, on Chromium, Firefox and WebKit; install the browsers once with `npx playwright install chromium firefox webkit`). To run those locally, set `PEXIS_TEST_POSTGRES_URL` and `PEXIS_TEST_MYSQL_URL` (see `packages/data/test/conformance.test.ts`).

For anything visible, load the page in a browser too, with JavaScript on and off. In the pull request, say what you ran and what you could not run.

## Signing off your commits

Every commit in a pull request needs a sign-off line, which certifies the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change, or otherwise have the right to submit it under the project's license. Git adds it for you:

```bash
git commit -s -m "Fix the menu search"
```

That adds `Signed-off-by: Your Name <you@example.com>`, matching your Git name and email. A check on every pull request looks for it. For commits you already made, `git rebase --signoff main` adds it, then push again.

## License

Code is MIT and spec text is CC BY 4.0 (see [LICENSE](LICENSE)). By sending a pull request you agree your contribution is licensed the same way.

## Conduct

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md). Report problems to pexis-conduct@intelligant.ai.
