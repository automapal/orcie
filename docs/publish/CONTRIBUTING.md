# Contributing to Orcie

<!-- D92 step 3 draft (Author: automapal-frontend-dev). The publish step copies this file to the root of the fresh public
     history, in place of the team's internal rules (today's CONTRIBUTING.md, which names the team's agents and ports). -->

Thanks for helping. Bug reports, fixes, tests and docs are all welcome.

## Before you start

- **Small fixes:** open a pull request directly.
- **Bigger changes** (a new feature, a new provider, anything touching sign-in, the vault, taint or the agent sandbox): open an
  issue first, so we can agree on the behaviour before you write code. The behaviour is specified in `docs/spec`, and each
  decision is a row in `docs/ARCHITECTURE.md`. A change that alters behaviour updates the spec in the same pull request.
- **Security issues:** never in a public issue. See [SECURITY.md](SECURITY.md).

## Setting up

```sh
npm install
npm run setup -- --fake   # a working instance with no Docker and no AI account
```

## Checks before a pull request

Run these for every package you touched and every package that imports it (a change in `packages/contract` counts as all):

```sh
npm run typecheck
npm test -w <package>          # unit tests, e.g. -w @orcie/server or -w @orcie/web
tools/e2e.sh                   # browser end-to-end tests, when apps/web or packages/server changed
bash tools/check-content.sh origin/main HEAD
```

`check-content.sh` refuses secret-shaped strings, personal paths, literal invisible characters (write them as `\u` escapes) and
third-party code whose licence isn't credited in `docs/THIRD_PARTY.md`. Fix what it reports rather than working around it.

## How we write code

- **Tests with every change.** A fix comes with a test that fails without it. Flaky tests get fixed, not rerun around.
- **Default deny, fail closed.** A route, tool or capability that isn't explicitly allowed is refused; a missing or broken
  setting means "off".
- **Untrusted text stays text.** Text from members, agents or web pages never becomes an instruction with owner authority.
- **No secrets and nothing personal** in code, tests, docs or commit messages: no tokens, passwords, real names or addresses,
  hostnames or home paths. Tests use placeholder values (`example.com`, `*.test`, `192.0.2.x`). A token-shaped test value is
  built from parts (`"ghp" + "_..."`), so secret scanners don't flag it.
- **The web app:** no `innerHTML`, no `data:` or `blob:` URLs, nothing sensitive in browser storage. New test ids go in
  `docs/spec/08-clients-web-and-mobile.md`. Check every screen change at desktop (1280 px) and phone (390 px) widths.

## Commits and pull requests

- Work on a branch, and merge `main` into it rather than rebasing a branch others use.
- Sign off your commits (`git commit -s`): it certifies the [Developer Certificate of Origin](https://developercertificate.org/).
- Say in the pull request what changed, why, and how you tested it.
