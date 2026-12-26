# Getting started

This page takes you from a fresh clone to green checks, and to the app and its server running on your computer with an account signed in, on Windows, macOS or Linux. On Windows, run every command in Git Bash.

## What you need

- Node.js 24, the version in `.nvmrc` (it brings npm 11). `npm ci` refuses Node older than 22.19, which wrangler needs; everything here is tested with Node 24.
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

`npm test` runs tests in WebKit and Chromium, and `npm run test:engine` some in WebKit, so install the browsers first, once, and again when the Playwright version changes. This line installs all three that the tests use:

```bash
npx --no-install playwright install chromium firefox webkit
```

| Command                        | What it runs                                                                                                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                     | Every Vitest project: `scripts`, `engine-node`, `worker`, `app-node`, `app-browser`, `engine-workerd`, `engine-webkit`, `db`. Install the browsers first (above). It takes long; the lines below run parts of it |
| `npm run typecheck`            | The types of the Worker's bindings, written from `wrangler.jsonc` to a file git ignores; then TypeScript project references and the scripts' JSDoc types                                                         |
| `npm run lint`                 | ESLint, with the rules of the project's testing design                                                                                                                                                           |
| `npm run format:check`         | Prettier (`npm run format` fixes)                                                                                                                                                                                |
| `npm run check:dashes`         | No em or en dashes in any file                                                                                                                                                                                   |
| `npm run check:repo`           | Line endings, encodings, paths, private folders, secret-shaped files, sizes, the hook's mode, the ignore rules                                                                                                   |
| `npm run check:lockfile`       | Registry sources, integrity hashes, workspace links, the Svelte floor                                                                                                                                            |
| `npm run check:licenses`       | The production and development license tiers                                                                                                                                                                     |
| `npm run check:fixtures`       | Test data uses example.com emails and no phone numbers                                                                                                                                                           |
| `npm run check:security-txt`   | `security.txt` fields and its Expires date                                                                                                                                                                       |
| `npm run check:workflows`      | Workflow pins, installs, step outputs and token rules                                                                                                                                                            |
| `npm run check:audit`          | `npm audit` of shipped packages, with the dated allowlist                                                                                                                                                        |
| `npm run check:migrations`     | The migration lint, the schema snapshot, and against the last `v*` tag and `main` the expand-only and frozen-migration checks                                                                                    |
| `npm run check:append-only`    | Golden and upcaster fixtures against their index files, and these and the authorization rows against the last `v*` tag                                                                                           |
| `npm run check:owner-sql`      | The statements that the owner's routes can run, against the closed list of what the owner may see                                                                                                                |
| `npm run build`                | The app as production gets it, in `apps/web/build`. It warns that there is no Firebase key; that is no mistake here                                                                                              |
| `npm run check:ui`             | What a person typed is only ever shown as text: the app touches the page through Svelte alone, but for a list of files                                                                                           |
| `npm run check:i18n`           | Every text of the app comes from the catalog and has a note for translators                                                                                                                                      |
| `npm run check:size`           | After `npm run build`: what the app weighs on a phone, against `size-budgets.json`                                                                                                                               |
| `npm run check:bundle`         | After `npm run build`: the Worker built as for a deploy, and sent nowhere. Its size against `size-budgets.json`, no code of tests or of the emulator                                                             |
| `npm run test:compat -- <tag>` | The Worker tests of a release on the migrations of today, in a folder of their own (5 to 10 minutes)                                                                                                             |
| `npm run test:engine`          | `engine-node` with the coverage gate, then `engine-workerd` and `engine-webkit`                                                                                                                                  |
| `npm run test:app`             | `app-node` and `app-browser`: the app's own tests, in Node and in both browsers                                                                                                                                  |
| `npm run test:db`              | The ledger schema on local D1: columns, keys, indexes, query plans, running a migration twice, the snapshot                                                                                                      |
| `npm run db:local`             | Makes or updates the local database (next section)                                                                                                                                                               |
| `npm run db:snapshot`          | Rewrites `packages/db/schema.snapshot.sql` from the migrations; commit it with every new migration                                                                                                               |
| `npm run test:windows`         | The Windows job's tests: `scripts`, `engine-node`, `app-node`                                                                                                                                                    |

The two release checks need the whole history; in a shallow clone they stop and say so. [testing.md](testing.md) explains the engine and database tests.

Code comments, messages and test names cite "spec 12.8", "T14", "S5", "Review Focus 3" and the like. These point to the maintainer's private design documents; each comment stands on its own without them.

## Run it on your computer

Everything runs whole on your computer: the app, the Worker with a local copy of its database, and an emulator that stands in for Firebase, which signs people in. No account anywhere is needed. Installing asks npm for the packages. After that all three run without the internet: `npm run dev` turns off the messages, statistics and update checks that wrangler and the emulator would ask for. The Worker itself still asks other services for three things, and only when you use them: `POST /api/auth/pwned-range` sends the first five characters of a password's hash to `api.pwnedpasswords.com`, a push message goes to the push service of the browser that asked for it, and a sign-in with a signed token fetches Google's public keys. The emulator's tokens are not signed, so on this computer that last one does not happen by itself. The app has screens for signing in, groups, activity and settings. For what has no screen yet, such as a bill, you talk to the Worker with `curl`.

**Once**, install the emulator, make keys and make the database:

```bash
npm ci --ignore-scripts --prefix tools/firebase-emulator
npm run dev:keys
npm run db:local
```

- The emulator has a lockfile of its own; [its README](../tools/firebase-emulator/README.md) says why. npm may report advisories here too; it never becomes part of the app.
- `dev:keys` writes new random keys to `.dev.vars`, which git ignores, and prints only their names. Wrangler reads them from there. It leaves a file that is there alone; `npm run dev:keys -- --force` makes new ones. Sessions go on; push subscriptions made with the old key stop working.
- `db:local` runs the migrations and marks the database as that of `dev`. The database lives under `.wrangler/state`. Run it again after you pull new migrations; it does no harm.

**Each time**, start all three and leave them running in their own terminal:

```bash
npm run dev
```

It takes about 10 seconds until you see `Ready on http://127.0.0.1:8787`, `All emulators ready!` and `Local: http://localhost:5173/`. Then open <http://localhost:5173>. Use this address and no other: passkeys and the Worker know the app by it, and the app passes everything under `/api` on to the Worker. A change in `apps/web` shows at once.

Wrangler warns that `secrets` and `ai` are not on `env.dev`; that is intended. Ctrl+C stops all three, and when one of them fails, the others stop too.

**In a second terminal**, look whether the Worker is well:

```bash
curl -s http://localhost:8787/api/health
curl -s http://localhost:5173/api/health
```

Both answers hold `"ok":true`; the second one came through the app.

### A signed-in account

```bash
npm run dev:account
```

It does what a new person will do in the app: it makes a login in the emulator, uses an invite and signs up. It prints the email, the password and 10 recovery codes. The person is made up, and you can make as many as you like. Now sign in as that person. Put in the email and the password that it printed:

```bash
EMAIL="<the email>"
PASSWORD="<the password>"
TOKEN="$(curl -s "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local" -H "Content-Type: application/json" -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"returnSecureToken\":true}" | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).idToken")"
mkdir -p scratch
curl -s -c scratch/cookies.txt http://localhost:8787/api/auth/signin -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d "{\"idToken\":\"$TOKEN\",\"locale\":\"en\"}"
```

The answer names the account, and `scratch/cookies.txt` holds the session. Git ignores the folder `scratch`. With the cookie you can call any route, for example a first sync:

```bash
curl -s -b scratch/cookies.txt http://localhost:8787/api/sync -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d '{"tag":null,"account":null,"cursors":{},"account_seq":null,"account_rev":null,"client_version":"0.0.0","ops":[],"diag":null}'
```

That sync brings nothing yet. Now make a group with two people and a bill of 10 dollars that Robin paid for both. A phone makes the ids itself, sends the bill with what each person owes, and names the account and the device tag (`me`) that the first sync told it. This script does the same and writes the body of the request:

```bash
curl -s -b scratch/cookies.txt http://localhost:8787/api/sync -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d '{"tag":null,"account":null,"cursors":{},"account_seq":null,"account_rev":null,"client_version":"0.0.0","ops":[],"diag":null}' > scratch/first.json
cat > scratch/bill.mjs <<'EOF'
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
const { me } = JSON.parse(readFileSync('scratch/first.json', 'utf8'));
const at = Date.now();
// The id of a person in a group is 10 letters and digits, every other id is a UUID.
const [g, bill] = [randomUUID(), randomUUID()];
const [robin, bo] = [randomBytes(5).toString('hex'), randomBytes(5).toString('hex')];
const link = randomBytes(16).toString('base64url');
const op = (k, more) => ({ id: randomUUID(), g, at, k, ...more });
const ops = [
  op('group.create', {
    s: { name: 'Lake trip', t: 'trip', cur: 'USD', simp: 0 },
    create: { kind: 'group', seat: { id: robin, name: 'Robin' }, link },
  }),
  op('seat.add', { e: bo, s: { name: 'Bo', st: 'active' } }),
  op('expense.put', {
    e: bill,
    b: 0,
    s: {
      ...{ d: 'Boat', date: '2026-10-15', cat: 'other.general', cur: 'USD', exp: 2, tot: 1000, ref: 0 },
      pay: [{ s: robin, a: 1000 }],
      split: { m: 'equal', in: { seats: [robin, bo] } },
      owed: { [robin]: 500, [bo]: 500 },
      eng: 1,
    },
  }),
];
const rest = { cursors: {}, account_seq: null, account_rev: null, client_version: '0.0.0', diag: null };
console.log(JSON.stringify({ tag: me.tag, account: me.account, ...rest, ops }));
EOF
node scratch/bill.mjs > scratch/bill.json
curl -s -b scratch/cookies.txt http://localhost:8787/api/sync -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d @scratch/bill.json
```

In the answer, `results` has a `"status":200` for each of the three changes, and `groups` holds the new group with its balances: plus 500 cents for Robin and minus 500 for Bo. Send the same file again: nothing is stored twice, and every change gets its old answer with `"replay":1`.

Every request that writes needs the `Origin` header: the Worker takes writes only from the app's own address, which is `http://localhost:5173` here.

The emulator forgets its logins when it stops, while the database keeps the accounts. So after a restart, make a new account with `npm run dev:account`.

### The owner

One account can be the owner, who runs the server. It is made by a link that works once and for one hour:

```bash
node scripts/owner-invite.mjs --env local
```

Run it in a terminal of your own; it refuses to print the link into a file or a pipe. Open it while `npm run dev` runs, and add a passkey. A password does not do: the Worker answers 403.

### The background jobs

Cloudflare calls the Worker once a minute to do its jobs. On your computer nothing does, so call it yourself:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled"
```

It answers `ok`, and the terminal of `npm run dev` shows a line with `"t":"cron"` and the jobs it did. The jobs of the clock start only between minute 5 and 9 of an hour. [Architecture](architecture.md) lists them.

### Start over

Stop `npm run dev`, delete the folder `.wrangler/state` and run `npm run db:local` again.

## End-to-end tests

These run in the browsers installed above, against the built app, the real Worker and the emulator, which has to be installed too (see above). Build the app first, and again after every change to it; the run refuses an app that is older than its code:

```bash
npm run build:e2e
npm run test:e2e
npm run test:e2e -- --project=iphone-webkit
```

`npm run build:e2e` makes three builds, because the tests of an update go [from one to the next](testing.md#from-one-version-of-the-app-to-the-next). All other tests need only the one that `node scripts/app-build.mjs --env e2e` makes, in a third of the time.

The run starts its own servers and stops them at the end. Their databases are new each time and live under `.wrangler/e2e-state`, so your data of `npm run dev` stays as it is; stop `npm run dev` first, because both need the ports 5173 and 9099. When only 5173 is taken by another program, `E2E_PORT=6200 npm run test:e2e` uses another port; the emulator's cannot be changed. Only one run at a time can use the databases; a second one says which process has them. What the servers said is in `e2e/test-results/stack.log` afterwards.

To look at the same app by hand, start the servers alone with `node scripts/e2e-stack.mjs`. `--assets <folder>` serves another built app, for example `--assets apps/web/build`, and `--env dev` takes the development environment of `wrangler.jsonc`.

Each test makes its own people and groups with the helpers of `e2e/people.ts`: `account`, `guest`, `group`, `invite`, `sendOps`, `api` and `mailLink`.

| Project             | Profile                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `iphone-webkit`     | 390 by 664, scale 3, mobile, touch, WebKit: the phone profile every UI change is checked on |
| `iphone-standalone` | The same at 390 by 797, behaving as the installed Home Screen app                           |
| `iphone-chromium`   | The phone profile in Chromium, for service workers, offline routing, push and passkeys      |
| `android-chromium`  | Pixel 7, 412 by 839, scale 2.625                                                            |
| `reflow-320`        | Chromium at 320 CSS px wide                                                                 |
| `desktop-keyboard`  | Desktop Chromium, 1280 by 800, keyboard only                                                |
| `firefox-policy`    | Desktop Firefox, for the content security policy and header checks                          |

End-to-end tests reach this computer only. Every request to another machine, from any page, context, worker or redirect, is refused and fails the test that made it. The message lists the full address when a page of the test, or of one of its people, asked, and the host and port when the request came as far as the proxy that refuses the rest. After a redirect it lists both. Playwright closes the test's pages before it looks. What still arrives later fails the next test, with `asked for before this test began`, and then the whole run, even when that test passes at a second attempt (a `--reporter=` on the command line takes away the reporter that fails the run, so leave it out with retries): look at the tests that ran before it, or at a `beforeAll`. A test that asks for another machine on purpose compares the `offsite` fixture with what it expects, then empties `offsite.urls` and `offsite.hosts`. Not seen are WebRTC, and WebTransport, which Chromium refuses by itself without a word; Pitchkin has neither. In WebKit a page of `browser.newContext()` cannot reach `[::1]` on this computer: that is refused and fails the test too, so use `localhost`.

For this to hold, import `test` from `e2e/fixtures.ts`, never from `@playwright/test`, and give no context a `proxy` of its own and no browser an option such as `--no-proxy-server`; `npm run lint` refuses all three. The tests in `e2e/failing` have to fail: `harness.spec.ts` runs them by itself and checks what they say.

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
- The build or `check:build` says something about `licenses.txt`, or that a package ships without a license text: read "The texts of the licenses" in [testing.md](testing.md).
- `check:bundle` says a size is above its budget: read "The size of the Worker" in [testing.md](testing.md). For `check:size` read "The size of the app" there.
- `apps/worker/test/inventory` says that a column has no entry: read "What is stored, and why" in [testing.md](testing.md).
- `check:append-only` names a golden case: read "Adding a golden case" in CONTRIBUTING.md. When it names a file under `apps/worker/test/authz/rows`, read "The authorization matrix" in `handbook/testing.md`.
- `npm run dev` says that a port is taken: another `npm run dev` or a run of the end-to-end tests may still go on, or another program uses 5173, 8787 or 9099. Stop it first.
- `npm run test:e2e` says that a port or an address is used already: the same. The line that starts with `[WebServer]` says why it did not start, and `e2e/test-results/stack.log` holds everything the servers said. When a job on GitHub failed, that file is in its `e2e-traces` download.
- `npm run check:bundle` says `Run npm run build first.`: it uploads nothing, but reads the built app beside the Worker.
- The Worker answers 503 `misconfigured`: `.dev.vars` or the database is missing, damaged or does not fit. Run `npm run dev:keys -- --force`, then `npm run db:local`, and start `npm run dev` again.
- The Worker answers 403 `bad_origin`: add the header `Origin: http://localhost:5173`.
- `engine-webkit` cannot start a browser: run `npx --no-install playwright install webkit`.

## Next

[Architecture](architecture.md) explains how the server works and how to add to it, [the app](app.md) how the app does, [translations](translations.md) how to add a text, and [testing](testing.md) how it is tested. [CONTRIBUTING.md](../CONTRIBUTING.md) has the branch, commit and pull request rules.
