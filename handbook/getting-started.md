# Getting started

This page takes you from a fresh clone to green checks on Windows, macOS or Linux. On Windows, run every command in Git Bash.

## What you need

- Node.js 24, the version in `.nvmrc` (it brings npm 11). `npm ci` refuses Node older than 22.17.
- Git 2.30 or later. On Windows, Git for Windows. A folder path with spaces is fine.

## Get the code

```bash
git clone "https://github.com/shotgun175/pitchkin.git" pitchkin
cd pitchkin
npm ci
npm run setup
```

`.npmrc` turns off install scripts (`ignore-scripts=true`), saves exact versions and refuses an unsupported Node. Because install scripts are off, npm also skips any `pre` or `post` script; this repository has none and calls every script by name. The first `npm ci` reports moderate advisories; they are in development tools only, and `npm run check:audit` is the check that must pass.

`npm run setup` copies the `prepare-commit-msg` hook from `.githooks/` into your clone's own hooks folder (`.git/hooks/`), where it adds your `Signed-off-by` line to every commit. Git never runs hooks from `.githooks/` itself, so checking out someone else's branch does not run a hook they added. Run it again when `.githooks/prepare-commit-msg` changes; running it twice does no harm. If you already have your own `prepare-commit-msg` hook, setup leaves it alone and stops; sign off with `git commit -s` instead. It also tells you when your Node version or your repository email needs attention.

## Your commit identity

```bash
git config user.name "Your Name"
git config user.email "ID+username@users.noreply.github.com"
```

GitHub shows your noreply address under Settings, Emails, when "Keep my email addresses private" is on. Commit from a message file with `git commit -s -F <file>`; CONTRIBUTING.md has the rules.

## Run the checks

`npm test` and `npm run test:engine` run some tests in WebKit, so install the browsers first, once, and again when the Playwright version changes. This line installs all three that the tests use:

```bash
npx --no-install playwright install chromium firefox webkit
```

| Command                      | What it runs                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                   | Every Vitest project: `scripts`, `engine-node`, `worker`, `app-node`, `engine-workerd`, `engine-webkit`, `db`. Install the browsers first (above)        |
| `npm run typecheck`          | The types of the Worker's bindings, written from `wrangler.jsonc` to a file git ignores; then TypeScript project references and the scripts' JSDoc types |
| `npm run lint`               | ESLint, with the rules of the project's testing design                                                                                                   |
| `npm run format:check`       | Prettier (`npm run format` fixes)                                                                                                                        |
| `npm run check:dashes`       | No em or en dashes in any file                                                                                                                           |
| `npm run check:repo`         | Line endings, encodings, paths, private folders, secret-shaped files, sizes, the hook's mode, the ignore rules                                           |
| `npm run check:lockfile`     | Registry sources, integrity hashes, workspace links, the Svelte floor                                                                                    |
| `npm run check:licenses`     | The production and development license tiers                                                                                                             |
| `npm run check:fixtures`     | Test data uses example.com emails and no phone numbers                                                                                                   |
| `npm run check:security-txt` | `security.txt` fields and its Expires date                                                                                                               |
| `npm run check:workflows`    | Workflow pins, installs, step outputs and token rules                                                                                                    |
| `npm run check:audit`        | `npm audit` of shipped packages, with the dated allowlist                                                                                                |
| `npm run check:migrations`   | The migration lint, the schema snapshot, and against the last `v*` tag and `main` the expand-only and frozen-migration checks                            |
| `npm run check:append-only`  | Golden and upcaster fixtures against their index files, and these and the authorization rows against the last `v*` tag                                   |
| `npm run test:engine`        | `engine-node` with the coverage gate, then `engine-workerd` and `engine-webkit`                                                                          |
| `npm run test:db`            | The ledger schema on local D1: columns, keys, indexes, query plans, running a migration twice, the snapshot                                              |
| `npm run db:snapshot`        | Rewrites `packages/db/schema.snapshot.sql` from the migrations; commit it with every new migration                                                       |
| `npm run test:windows`       | The Windows job's tests: `scripts`, `engine-node`, `app-node`                                                                                            |

The two release checks need the whole history; in a shallow clone they stop and say so. [testing.md](testing.md) explains the engine and database tests.

Code comments, messages and test names cite "spec 12.8", "T14", "S5", "Review Focus 3" and the like. These point to the maintainer's private design documents; each comment stands on its own without them.

## End-to-end tests

These run in the browsers installed above.

```bash
npm run test:e2e
npm run test:e2e -- --project=iphone-webkit
```

| Project             | Profile                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `iphone-webkit`     | 390 by 664, scale 3, mobile, touch, WebKit: the phone profile every UI change is checked on |
| `iphone-standalone` | The same at 390 by 797, behaving as the installed Home Screen app                           |
| `iphone-chromium`   | The phone profile in Chromium, for service workers, offline routing, push and passkeys      |
| `android-chromium`  | Pixel 7, 412 by 839, scale 2.625                                                            |
| `reflow-320`        | Chromium at 320 CSS px wide                                                                 |
| `desktop-keyboard`  | Desktop Chromium, 1280 by 800, keyboard only                                                |
| `firefox-policy`    | Desktop Firefox, for the content security policy and header checks                          |

End-to-end tests reach `localhost` only. A proxy setting that leads nowhere blocks HTTP and HTTPS to any other machine, for the test's own pages, for `browser.newContext()` and for the `request` fixture. What the test's own pages ask for beyond this machine is also recorded and fails the test; for the other two, the blocked request fails with a connection error where the test makes it.

## Line endings and encodings on Windows

`.gitattributes` keeps every text file LF in the index and in your working tree, even with `core.autocrlf=true`. Save files as UTF-8 without a byte order mark. Windows PowerShell 5.1 writes UTF-16 or UTF-8 with a byte order mark by default; `npm run check:repo` rejects both, so write files from Git Bash or your editor.

## When something fails

- `npm ci` says the engine is unsupported: install Node 24 (`.nvmrc`).
- A commit has no `Signed-off-by` line: run `npm run setup`, or commit with `git commit -s`.
- `check:repo` reports CRLF: save the file with LF line endings, then `git add` it again.
- `check:repo` reports the hook's mode: run `git update-index --chmod=+x ".githooks/prepare-commit-msg"`.
- `check:migrations` says the snapshot differs: run `npm run db:snapshot` and commit `packages/db/schema.snapshot.sql` with your migration.
- `check:migrations` or `check:append-only` says the clone is shallow: run `git fetch --unshallow --tags`, then run it again.
- `check:migrations` or `check:append-only` says the clone has no `v*` tag: run `git fetch --tags`, then run it again. In a fork, fetch them from this repository: `git fetch https://github.com/shotgun175/pitchkin.git --tags`.
- `check:migrations` says the clone has no `origin/main`: run `git fetch origin main:refs/remotes/origin/main`, then run it again.
- `check:append-only` names a golden case: read "Adding a golden case" in CONTRIBUTING.md. When it names a file under `apps/worker/test/authz/rows`, read "The authorization matrix" in `handbook/testing.md`.
- `engine-webkit` cannot start a browser: run `npx --no-install playwright install webkit`.

## Next

[CONTRIBUTING.md](../CONTRIBUTING.md) has the branch, commit and pull request rules.
