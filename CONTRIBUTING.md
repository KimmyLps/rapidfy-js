# Contributing to RapidfyJS

Thank you for helping. Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md).

- **Bugs and ideas:** open an [issue](https://github.com/KimmyLps/rapidfy-js/issues/new/choose).
- **Security problems:** report them privately, as the [security policy](SECURITY.md) describes.
- **Large changes and new APIs:** open an issue first, so that nobody writes code that does not fit.
- **Small fixes:** send a pull request directly.

## Setup

You need Node.js 20 or newer.

```bash
git clone https://github.com/KimmyLps/rapidfy-js.git
cd rapidfy-js
npm install
npm run dev   # Starts examples/v1 with documentation at http://localhost:3000/docs
```

| Command | What it checks |
| ------- | -------------- |
| `npm test` | The behavior of the package |
| `npm run test:types` | The TypeScript types in `index.d.ts` |
| `npm run test:new-project` | Projects from `npx rapidfy-js new`: installs them, runs their tests and opens them. Works on Windows, macOS and Linux |
| `npm run test:marketplace` | That the files which [`examples/marketplace`](examples/marketplace) has from `templates/app` are still the same. After a change to the template, run it with `-- --copy`. The example has tests of its own: `npm install` and `npm test` in its folder |
| `npm run test:tutorial` | The [tutorial](docs/tutorial/first-route.md): saves its files, runs its commands, and compares the answers with the text. Needs bash, `curl` and the ports 3000, 5432 and 5433 |
| `npm run test:databases` | Real MySQL, MariaDB, PostgreSQL, MongoDB and Redis servers. They must be running. The `databases` job in [`ci-package.yml`](.github/workflows/ci-package.yml) shows which ones, and runs them for every pull request |
| `npm run test:storage` | `s3Files()` against a real server with the API of S3. The `databases` job shows how to start one with Docker. Set `S3_BUCKET` and the other `S3_` variables to try a bucket of your own |

## The website

The [website](https://kimmylps.github.io/rapidfy-js/) is made from the guides in [`docs`](docs/README.md), and a new version goes online when a change reaches `main`. To see your change before that:

```bash
cd website
npm ci
npm run dev   # http://localhost:4000/rapidfy-js/
```

The menu is the list in `docs/README.md`, so add new pages there. `npm run build` stops if a link leads nowhere.

## Pull requests

1. Create a branch from `main`, and keep it to one subject.
2. Add tests. A bug fix needs a test that fails without the fix.
3. If the public API changes, update `index.d.ts`, `tests/types/usage.ts` and the guide in [`docs`](docs/README.md). The README is also the page on npm, so keep it short and link with full addresses.
4. If users notice the change, add a line to `CHANGELOG.md`.
5. Give the pull request a title in the form `type: summary`. It becomes the commit message on `main`.

| Type | For |
| ---- | --- |
| `feat` | New behavior |
| `fix` | A bug fix |
| `docs` | Documentation only |
| `test`, `refactor`, `perf`, `ci`, `chore` | Work that adds no behavior |

Put `!` after the type if existing apps can break, such as `feat!: require Node.js 22`, and explain in the changelog how to update.

## Merge rules

`main` always has to be ready for a release:

- Every change goes through a pull request. Nobody pushes to `main` directly, and its history is never rewritten.
- The `CI passed` check must be green, on a branch that is up to date with `main`.
- Every review conversation must be resolved.
- Pull requests are squashed into one commit.
- The maintainer, [@KimmyLps](https://github.com/KimmyLps), reviews and merges pull requests.

GitHub enforces these rules, except the last one, with the rulesets in [`.github/rulesets`](.github/rulesets).

## Releases

The maintainer publishes a GitHub release, and a workflow publishes it to npm. The version comes from the tag:

- `v2.1.0` as a normal release goes to the `latest` tag on npm.
- `v2.1.0-beta.0` as a prerelease goes to the `beta` tag.

Versions follow [semantic versioning](https://semver.org). A release tag cannot be moved or deleted.
