# Testing

The engine (`packages/engine`) turns bills into what each person owes. The phone and the Worker run the same engine, so it is tested in three runtimes, and its rounding is checked against a second implementation and against cases worked out by hand. The database package (`packages/db`) holds the ledger's schema and is tested on a local copy of Cloudflare D1. The Worker (`apps/worker`) is tested in Cloudflare's own runtime with such a database, and the app's sync against a small server in memory. This page says what runs where and the rules for changing either.

## What runs where

| Vitest project   | Runs in                             | What it runs                                                                                                                                                                                           |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `engine-node`    | Node                                | Every engine and test kit test: unit tests, the oracle, properties at 1,000 runs, golden cases, upcasters (the code that reads data written by older versions) and vectors, with the coverage gate     |
| `engine-workerd` | workerd, the Worker's runtime       | Golden cases, upcasters, vectors and properties at 100 runs                                                                                                                                            |
| `engine-webkit`  | WebKit, the iPhone's browser engine | Golden cases, upcasters and vectors                                                                                                                                                                    |
| `db`             | workerd with local D1               | The ledger schema, its hot statements and their query plans                                                                                                                                            |
| `worker`         | workerd with local D1               | The Worker's own tests, with the bindings of the `test` environment in `wrangler.jsonc`                                                                                                                |
| `app-node`       | Node                                | The web app's own tests, among them its sync: three phones that lose answers and are stopped half way, against a small server in memory, at 100 runs                                                   |
| `app-browser`    | Chromium and WebKit                 | What needs a real browser: the components and screens, the database of the phone, the start of the app, signing in and push, with stand-ins for the server. The real server is in the end-to-end tests |
| `scripts`        | Node                                | The repository checks, the migration lint and the release comparisons                                                                                                                                  |

`npm run test:engine` runs `engine-node` with coverage, then `engine-workerd` and `engine-webkit` in a second run, because coverage is measured in Node only. Before the first run of it or of `npm test`, install WebKit once with `npx --no-install playwright install webkit`. `npm run test:db` runs the `db` project, `npm run test:scripts` the `scripts` project, and `npm run test:app` both projects of the app. `app-browser` needs Chromium as well as WebKit, and so does `npm test`: `npx --no-install playwright install chromium webkit`.

## The parts on GitHub

`.github/workflows/ci.yml` runs all of it for every pull request. A suite that would take more than about 10 minutes there is split into parts that run side by side, and a job that keeps the name of the suite sums them up:

| Suite | Its jobs                                                                                                                                                                                                                    | Summed up by |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| App   | `app-build` (the build and its checks, the project `app-node`, the content policy, the build for the end-to-end tests) and `app-browser` (the components: Chromium in one part, WebKit in three, because it is much slower) | `app`        |
| E2E   | `e2e-parts`: the sweep of the phone, its other tests in two parts, the phone in Chromium, and the other five projects                                                                                                       | `e2e`        |

- **The sum.** `app` and `e2e` run `scripts/ci-ok.mjs`, as `ci-ok` does for all jobs. They are red when a part failed, was canceled or did not run. One reason not to run is accepted: `e2e-parts` is skipped when the job `changes` says that a pull request touches only the handbook or Markdown files at the root. It says so only for a pull request to `main`: the result belongs to the commit, and a commit on top of another branch holds all the code of that branch.
- **Which test is in which part.** `--shard=2/3` takes the second of three parts. Vitest would give each the same number of files, and most of the slow ones would be in one, so `EvenParts` in `vitest.config.ts` deals them out by size, the largest first. Playwright does it by the number of tests.
- **One more part.** When a part takes more than 10 minutes, add an entry to its `matrix` and count up the second number of each `shard`. `scripts/test/ci-workflow.test.ts` fails when a part, a browser or a project is missing. It also counts the jobs that run at the same time: a free account has 20 for all its pull requests together, and the long jobs of one pull request may take 16 of them. CodeQL's are not counted; they need some of the other four, and a push to `main` at the same time has to wait.
- **A suite that stands still.** Now and then a browser process can hang where the limit of a test does not reach it. On GitHub `globalTimeout` in `e2e/playwright.config.ts` (14 minutes) and `e2e/policy.config.ts` (5 minutes, or 15 with `POLICY_WALK=all`) ends the run red before the job is over. The report then says "Timed out waiting" and how many tests did not run, not which one hung.
- **One suite more in parts.** Give the parts a job whose name begins with that of the suite, let the job of the old name need them as `app` does, and add both to `ci-ok` and to `GATES` in `ci-workflow.test.ts`.

What is too much for every pull request is for the night: `E2E_SCOPE=full npm run test:e2e`, which sweeps every screen, also in the made-up language, and fails for a test that needed a second try.

## Rules for every test

- No test reads the clock or `Math.random`; a lint refuses both. Use `seededRng` and `testClock` from `@pitchkin/testkit`.
- CI runs with `TZ=UTC`, and a `.only` left in a test fails the run.
- Money is compared with the oracle, an invariant or a value worked out by hand, never with a value the test saved from an earlier run.
- People in tests have invented names, such as those in `@pitchkin/testkit`. Emails use only example.com, example.org or example.net, and there are no phone numbers.
- No test reaches the network. In the `worker` project `fetch` refuses every call, and a test fails when a call was made that it did not take from `blockedFetches()` itself. Every run of it prints wrangler's warning that `secrets`, `ai` and `ratelimits` are not on `env.test`; that is intended, because the `test` environment has none of them, but any other warning is worth reading.
- Shipped code never imports `@pitchkin/testkit`, by its name, by a path or with `import()`; a lint enforces it.
- Every SQL statement in `packages` and `apps/worker` is one whole literal: nothing is added to it or put into it, not even a second literal. Bind values, and bind a list as one JSON array read with `json_each`. A lint catches the usual ways to break it.

## The rounding rule

Amounts are whole minor units (cents for USD, yen for JPY, thousandths for KWD), and every amount carries its currency. When a bill is split:

1. Each person's exact share is a fraction of the total: equal parts, or the total times their shares over the sum of all shares.
2. Everyone first gets their exact share rounded down.
3. The units left over go one each to the people with the largest remainders.
4. When remainders tie, a rotation decides. Sort everyone the split lists by seat id, people with zero shares included. Start at the FNV-1a 32-bit hash of the bill's id (its 16 bytes) modulo the number of people, and walk forward, wrapping around; tied people get a unit in the order the walk meets them.

Example: 10.01 USD over shares 2, 1, 1. The exact shares are 500.5, 250.25 and 250.25 cents. Rounded down they are 500, 250 and 250, which leaves 1 cent. It goes to the first person, whose remainder of 0.5 is the largest: 501, 250 and 250. No remainders tied, so the rotation never ran.

## The oracle and the properties

`packages/engine/test/oracle` is a second implementation written only from the rule's text: slow on purpose, sharing no code with the engine. The property tests in `packages/engine/test/properties` generate bills, splits and whole change logs with fast-check and require the engine's owed amounts to equal the oracle's and every invariant to hold: each bill's owed amounts add up to its total, each group's balances add up to zero in every currency, and folding gives the same result when sync pages overlap, repeat or arrive late.

Runs use the seed 20261016. To repeat a failure, put the seed it printed in place of 20261016; to run deeper, raise the number of runs:

```bash
PITCHKIN_FC_SEED=20261016 PITCHKIN_FC_RUNS=10000 npx --no-install vitest run --project engine-node packages/engine/test/properties
```

When a property finds a real bug, add its smallest failing input as a permanent test in `packages/engine/test/regressions/` (the first one creates the folder). All three engine projects run that folder.

## Replaying a seed

Every random test takes its randomness from one number, the seed, so a failure can be had again exactly. When a property fails, fast-check prints the seed, the path to the smallest failing case and the case itself:

```text
Property failed after 12 tests
{ seed: 20261016, path: "11:3:0", endOnFailure: true }
Counterexample: [...]
```

1. Run only that file with the seed it printed: `PITCHKIN_FC_SEED=<seed> npx --no-install vitest run --project <project> <file>`. The seed reaches every project with random tests: the three engine projects, `app-node` and `worker`. Only the simulator has a seed of its own ([below](#the-simulator)).
2. To look for more, use other seeds and more runs: `PITCHKIN_FC_SEED=1 PITCHKIN_FC_RUNS=10000`. Only `engine-node` and `app-node` take a number of runs; the others always make 100.
3. Once you found the reason, keep the counterexample as a plain test, so that it is tried on every run.

## The Worker's tests

`npm run test:worker` starts the Worker in workerd with a fresh local database for each test file. Most tests send a request through the whole pipeline with `call()` from `apps/worker/test/helpers/request.ts`; the plan of a write is tested on plain objects, without a database.

- **Other services** are fakes, put in with `overrideDeps`. `test/helpers/fakes.ts` has them.
- **Cost.** `apps/worker/src/budgets.ts` says how many queries, rows read and rows written each scenario of each route may cost, and tests measure them. When you raise a number, say why in your pull request: the free plan of D1 has 5 million rows read and 100,000 written a day for everybody together.
- **A whole day.** `npm run test:cost` plays the days of 30 and of 300 people with the real phone client and the dispatcher in every minute, and holds the rows they cost; it takes about 3 minutes. `COST_FULL=1` does the same in any other run of the `worker` project. Every ordinary run plays a tenth of a day. When a limit fails, the message lists what each kind of request, run and statement cost. Find the statement that costs more; do not make the day smaller.
- **Routes.** `test/routes/table.test.ts` fails when a route lacks an auth level, a cap for its body or a budget.

## The simulator

The simulator plays groups of people who use Pitchkin at the same time. Its phones run the app's real sync client, its server is the real Worker with a real local database, and only the network, the clock and the other services are made up. A **story** is a list of steps, such as "phone 2 types a bill", "phone 0 loses its network" or "the group is erased", some of them at the same moment. Every story opens in the same way, with a few people in two groups. The network loses requests and answers, cuts answers short, lets a request arrive twice, or lets it arrive only after a later one. After each step the rules are checked, for example that no phone loses what was typed and that every phone shows the balances of the log; at the end all phones must come to rest with the same picture.

What it does not tell: two tabs that share no lock. The tabs of a simulated phone take turns, as those of every supported browser do through Web Locks, and the app does not sync where `navigator.locks` is missing. Without that lock a late answer to one tab could settle whose a change of the other one is.

| Where                                  | What                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `packages/testkit/sync-sim`            | The parts: `phone.ts`, `network.ts`, the steps in `commands.ts`, the rules in `invariants.ts`, the random stories in `story.ts` |
| `apps/worker/test/sim/model.test.ts`   | Random stories of four fixed seeds, the same in every run                                                                       |
| `apps/worker/test/sim/stories.test.ts` | Named stories that are always told, random stories of a new seed in each run, and faults put there on purpose                   |
| `apps/worker/test/sim/scenarios`       | Single cases that are written out, such as a phone that two people share                                                        |

`npm run test:worker` tells 100 random stories. So a run can turn red because of a story that nobody told before, and not because of your change. Three variables change what is told:

- `SIM_SEED`: the seed of the new stories. Without it each run draws one, and the test's name says which.
- `SIM_RUNS`: how many random stories in all, 100 by default. The four fixed seeds and the new one share them.
- `SIM_PHONES`: the most phones of a story, 6 by default and at least 3.

`npm run test:sim:nightly` tells 20,000 stories with up to 12 phones, which takes hours. `SIM_RUNS=1000 npm run test:sim:nightly` is a good look after a change to sync, to the write path or to the purge; it takes about 10 to 20 minutes.

A story that breaks a rule is made as short as possible, and the failure prints the rule, the command that tells it again, and the short story:

```text
Error: nothing lands in a group that is being erased: [8,9]
To tell this story again: SIM_SEED=1 SIM_PHONES=6 SIM_RUNS=25 npm run test:worker -- apps/worker/test/sim/stories.test.ts -t "new stories"
The shortest story that breaks the same rule, ready for STORIES in stories.test.ts:
[6, [{"do":"reprieve","p":8,"a":0,"b":0}]]
```

1. Run the printed command on the same commit. It fails in the same way each time, within a minute.
2. Look whether it fails without your change too: `git stash`, or a second clone on `main`. If it does, the fault was there before. Open an issue with the printed text; you need not fix it in your pull request.
3. Put the short story into `STORIES` in `stories.test.ts`, under a name that says what happens in it. The first number is that of the phones; each step names its command, a phone `p` and two numbers that choose the rest. It must fail there.
4. Find out who is wrong. Mostly it is the app or the Worker; now and then a rule in `invariants.ts` expects too much. Fix that one, never by making the story tamer or the rule weaker than what a person may count on.
5. Leave the story in the list for good, so that every run tells it.

## The sweep of the screens

`e2e/screens.ts` lists every screen of the app in each of its states, and `e2e/specs/sweep.spec.ts` holds each of them to the same rules, which `e2e/sweep.ts` puts together. [getting-started.md](getting-started.md#end-to-end-tests) says how to run the end-to-end tests.

| Project                                  | What the sweep checks                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iphone-webkit`, `android-chromium`      | The page is as wide as the phone. No text and no control is cut off, also with letters twice as large and with the text spacing of WCAG 1.4.12. A finger can hit every control (44 by 44 px; links in a sentence are free). axe finds nothing, light and dark. Nothing moves after a tap for a person who asked for less movement |
| `iphone-webkit`, in the made-up language | Every text has gone through the translation and still fits when it is longer                                                                                                                                                                                                                                                      |
| `reflow-320`                             | The layout and the controls at 320 px                                                                                                                                                                                                                                                                                             |
| `desktop-keyboard`                       | Tab reaches every control in the order of the page, and nothing hides what shows the focus                                                                                                                                                                                                                                        |
| `iphone-standalone`, core screens only   | No text and no control lies under the notch, the home bar or the bar of the tabs                                                                                                                                                                                                                                                  |

In all of them the title is `Pitchkin`, the console has no error and the content policy refused nothing. `iphone-webkit` leaves pictures in `e2e/__screenshots__/`, named `<id>.<theme>.<language>.png`; on GitHub they are the download `phone-screens`.

A run by hand sweeps every screen. For a pull request CI sets `E2E_ROUTES`, and the sweep takes the core screens and those whose route it touches. A pull request that touches what every screen is made of (`lib/ui`, `app.html`, `app.css`, `static/`, the messages) or anything in `e2e/` sweeps them all. `E2E_SCOPE=full` sweeps every screen whatever `E2E_ROUTES` says.

To add a screen:

1. Add an entry to `SCREENS`: an `id` of small letters and hyphens, the `route` as the folder of its `+page.svelte` says it (`/g/[id]`), `core: true` for the few that every pull request checks, and `open`. A page without an entry fails `screens-complete.spec.ts`.
2. `open` gets a world (`e2e/world.ts`): `visitor()`, `robin()` and `bo()` give a new phone with an empty page, and `trip()` the link to the group they share. Go to the screen, wait for something that only the finished screen shows, and return the page. When that is its title, `heading(page, 'privacy.title')` of `e2e/texts.ts` knows it in every language; any `main h1` would do for the error screen too, which the sweep refuses for every screen but `error`. Never wait for a time. A screen whose phone has no network says `isOffline: true`; only there may the browser write that a request to the API did not arrive.
3. Robin, Bo and the trip are shared by all the screens of a run. A screen that changes them makes people of its own with `w.people`. The sweep taps the first link or button of the screen, or of the dialog in front, so that counts as a change too. It holds links back. When that control loads a new page on purpose, as "Continue" does after a sign-out, `loadsAnew` says why, and the next one is tapped instead.
4. Run `npm run build:e2e`, then `npm run test:e2e -- sweep screens-complete`, and look at the pictures.

A text that is no message of ours, such as a name, an amount or a date, needs `data-raw` around it. When axe is wrong about a screen, `e2e/a11y-exceptions.ts` can let one rule pass there, with a reason and a date; the other checks have no exceptions. What axe is not sure of about contrast, such as text on a picture or a gradient, counts as a fault, but for the elements that `UNSURE` in the same file names with the test that holds them. `e2e/specs/page-checks.spec.ts` shows for each check what it finds and what it lets pass, and `sweep-problems.spec.ts` that the sweep makes all of them.

So that the checks can tell a fault from a plan:

- A link in a sentence may be as low as its line. Words above it in a paragraph of their own make no sentence.
- A list may cut off what it can be scrolled to. Sideways that is only a strip, which has nothing to scroll in height. Its texts still count as cut off, and a list that scrolls inside a sheet still counts as covered at its end, so look for another way first.
- A field for text is large itself. For a box to tick or a file, the label counts too, and it counts alone when the box cannot be seen.

What the sweep does not see, and what you have to look at in the pictures or try by hand:

- text under a box or under other text, and a control that something covers, such as a round button over the last row or a bar that stays at the top;
- the value of a field, the options of a `select`, words from the `content` of a style, and text that stands directly in an element with `display: contents`;
- anything in a shadow root, except by axe;
- an order that only runs from right to left, such as `row-reverse`, when Tab goes through it, and something to tap that has no role;
- movement after any control but the first, which on most screens is the arrow back. The tap follows no link, so nothing is said about the way to another screen;
- a control that loads a new page only after the look for movement is over.

## The content policy

The page carries a content security policy, which says what a browser may load, run and ask for, and the server adds headers to every answer. A policy that is too strict leaves a white screen, and one that is too loose protects nobody. So `npm run test:policy` starts the app as it is deployed, in Chromium, WebKit and Firefox:

```bash
npm run build
npm run test:policy
npm run test:policy -- --project=webkit boot
POLICY_WALK=all npm run test:policy
```

It takes the production build, unlike `test:e2e`, and serves it with the real Worker, the real `_headers` and databases of its own ([getting-started.md](getting-started.md#end-to-end-tests) says what has to be installed and which ports must be free). Nothing is tried a second time.

The last command is for the night, and for a change of the policy itself: `POLICY_WALK=all` opens every screen of the inventory and takes the walk in the three engines. Without it, as for a pull request, Chromium takes the walk and no engine opens the inventory. It takes about four minutes on a developer's computer.

| Tests in `e2e/specs-policy` | What they check                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boot.spec.ts`              | Each kind of address opens its screen, from the server and then from the service worker, as every later start does. The policy refuses nothing, the console has no error and no warning, the API refuses exactly what it must (nobody is signed in, and nobody made the link of the group or the invite), the address loses the secret of a link, and the title is `Pitchkin` |
| `walk.spec.ts`              | One person goes through the app: an account with a passkey and its recovery codes, a group with a second person and its link, every fixed page, another look, a new version of the app, and the end of the session. In WebKit and Firefox, which cannot play a passkey, the person is signed in already                                                                       |
| `inventory.spec.ts`         | Every screen of `e2e/screens.ts`, only with `POLICY_WALK=all`                                                                                                                                                                                                                                                                                                                 |
| `proof.spec.ts`             | `boot.spec.ts` can fail: a script, a style, a string for `innerHTML` and a request to another site are put into the page. None of them does anything, each is counted once, and the browser names its directive. A directive that no browser knows is heard as well, and so is what a page was refused that is gone by the time of the look                                   |
| `headers.spec.ts`           | One answer of each kind has exactly the headers written there, each of them once. The cookies of a sign-in are out of reach of scripts. A group and an invite get the same page as the start, byte for byte, whether they exist or not. In Chromium only, because the server is the same for all three                                                                        |

`static/tt.js` counts what the policy refuses, by directive, in `window.__pkCsp`. When `boot.spec.ts` finds something there, the message of the console says what was refused. Mend the code that needed it; the policy in `apps/web/config/csp.ts` stays as strict as it is.

- **A new kind of address** gets a line in `ADDRESSES` of `boot.spec.ts`, with the heading of its finished screen.
- **A new screen** comes into the inventory with its entry in `e2e/screens.ts`. When it cannot be opened that way in the build for people, `OPEN` in `inventory.spec.ts` has another one. No screen is left out but the two behind an email of the sign-in service, `signin-reset-sent` and `invite-verify`, and those only while the build has no key for that service.
- **A new thing to do**, such as an export, gets a step in `walk.spec.ts`: a policy may refuse something only after a tap.
- **A new header** goes into `apps/web/static/_headers`, into `HEADERS` in `apps/web/config/csp.ts` and into `headers.spec.ts`. That is three times on purpose: the last one is what the server must send, whatever it makes of the file. A rule that changes a header of an earlier rule takes it away first (`! Cache-Control`), or the answer has both values.
- **A feature in `Permissions-Policy`** that a browser does not know is heard in Chromium only; WebKit and Firefox say nothing of it. Chromium on Linux does not know `bluetooth`, which stays in the header for the systems that do: `e2e/console.ts` lets that one sentence pass there, and no other.
- **A style attribute in a component** is counted in Chromium and Firefox only. WebKit lets it pass when it comes out of a template, as the elements of Svelte do, and shows it. So a green run in WebKit alone proves nothing about styles.

The local server stands in for Cloudflare here. What Cloudflare adds or changes on the way shows only at the real address.

## From one version of the app to the next

`e2e/specs/service-worker.spec.ts` gives a phone one build and then another, as a deployment does. `npm run build:e2e` makes the builds: `apps/web/build-e2e`, which all other tests use, `build-e2e-b`, the same code under another build id, and `build-e2e-kill`, which has the kill switch. For anything else the first is enough, and `node scripts/app-build.mjs --env e2e` makes only that one. On GitHub only the part with the project `iphone-chromium` makes all three (`builds: all` in `ci.yml`), because only that project looks at a service worker.

`startSite` in `e2e/two-builds.ts` gives a test an address of its own, where `serve('b')` puts the next build in the place of the last one. The files come from there with the headers of `_headers`; requests to `/api` go on to the Worker of the stack. The stack itself always serves the same build: a new one there would reach the phones of the tests that run beside it. The browser keeps nothing of one address for another, but the cookies hold for all of `localhost`, so the phones of `account` and `guest` are signed in there too.

- A new version comes by itself only in the first 3 seconds of a page that nobody has touched. A test that wants the button presses a key first.
- Call `endWorkers` before a new worker has to take over. Playwright is a debugger, and with one Chromium now and then keeps the old worker alive after it was told to make room.
- Only `iphone-chromium` runs this file, `offline.spec.ts` and `push.spec.ts`: Playwright has its tools for service workers in Chromium alone.

`e2e/specs/push.spec.ts` hands messages to the service worker with the browser's own tools. No push service is asked: a stand-in gives the page an address, which the Worker stores and never writes to, because the local environments have no scheduled job. It needs the full Chromium, which `playwright install chromium` brings along, because the small one that the other tests use shows no notices. That browser asks its maker for things by itself, and the options at the top of the file keep it from that.

`e2e/specs/timing.spec.ts` measures how long a slow phone takes to show 20 groups. It runs only with `E2E_SCOPE=full`, writes a line to the summary of the job, and never fails a run.

## What is left on a phone, and names that mean harm

`e2e/specs/wipes.spec.ts` holds what a sign-out leaves, however it came about. `storedOn` in `e2e/stored.ts` reads the places where a page can keep something: the databases and their tables, the caches, the service workers and both kinds of storage. No test there turns notices on, so that the address for messages, the notices on the screen and the badge go is held only by `apps/web/test/browser/app/wipe.test.ts`. After a sign-out the app starts again at once and fills some of them anew, so the first look has to come before that: the test then gets an empty page in the place of the app, from a server of its own (`withSite`), which works in WebKit too. A new place where the app keeps something belongs into `storedOn`.

`e2e/specs/comes-back.spec.ts` lets Chromium keep a page in its memory, which Playwright turns off, and holds that such a page is covered until it has looked who is here, and shows nothing of before after a sign-out in another tab. It has a file of its own because only the whole Chromium has such a memory, not the smaller one of the other tests. That one asks Google for things of its own, which the proxy refuses as always; this file alone does not count them.

`e2e/specs/hostile.spec.ts` opens every screen of `e2e/screens.ts` twice, with plain names and with names made of markup and code, and holds both to the same elements. A new screen that shows the name of a person or a group fails there until it stands in `WITH_NAMES`. For that every screen takes its names from the world (`w.names`), never from a text of its own: a name that stands in `e2e/screens.ts` itself is not seen. Not on any screen of the list are the invite for somebody who is signed in, a group that is gone but whose name is known, the sheet for removing a person, two names at once in the settings, and the text to copy for changes whose name was taken. One more test takes each entry of `HOSTILE_TEXT` through a group, its settings, its link, the message with the link and the screen for joining.

A journey that proves something of `tests/parity/features.json` with the layer `e2e` ends its title in the id, as in `[group.create]`.

## Golden cases and frozen fixtures

Golden cases under `packages/engine/test/golden/cases/` are worked out by hand, with the arithmetic in each case's `why`; CONTRIBUTING.md says how to add one. If the engine and a golden case disagree, find which one breaks the rule before changing either, and never paste the engine's answer into a case.

`packages/engine/test/upcast/v1/` holds version 1 ops (the saved changes a group is built from) and `packages/engine/test/upcast/eng/1/` engine version 1 states. They are frozen when first committed, because data an old version wrote must stay readable forever: a new version gets new files beside them, each imported and listed in `packages/engine/test/upcast/fixtures.ts`.

The tests read the lists in that file and in `packages/engine/test/golden/cases/index.ts`, not the folders. So `npm run check:append-only` always fails when a `.json` file is not both imported and listed there, and when an import names a file that is gone.

Once a release contains them, both are append-only, and so are the rows of the authorization matrix below. `npm run check:append-only` compares them with the last `v*` tag: a released fixture may never disappear, a released upcaster fixture may never change, and a released golden case or file of rows changes only with an entry in `packages/engine/test/golden/amendments.json` that names the file, the tag and the corrected arithmetic or the changed rule.

## The authorization matrix

`apps/worker/test/authz` holds who may do what. It sends every request of the API as each of 22 kinds of people (nobody, guests in eight states, accounts in eleven, and the owner with an old and a new sign-in), about their own group and about a group of others, on a small world that `world.ts` builds.

For each of them it checks:

- the exact answer and its cookies, and that the answer holds no name, text or id of a group or person the caller may not see;
- that everything out of reach gets the answer of what never was: all of a sync is compared, not only the result of the op. Only why a group is gone may differ, and the row says it (`gone`);
- that a refusal writes nothing but the counts and meters of the caller, whatever the same row allows to somebody who is granted it. Only a row that grants nobody anything may say more, such as the alert about a passkey that may have been copied;
- that what is granted writes what its row says it must (`lands`), touches only what the request is about, and carries the caller's own name.

That is a table of answers to one request at a time. It proves nothing about what changes between the read and the write of a request, about how far a limit goes, about the address a request comes from, or about jobs and what a push message says. Those have tests of their own: `routes/` holds the races and the limits of a sync, `pipeline/` the origin, the body and the order of the checks, `auth/` two sign-ins in one moment, `dispatcher/` and `push/` the jobs and the messages. `together.test.ts` holds a sync about several groups.

- The level that each route must have is in `rows/levels/`, written from the rules and never copied from `apps/worker/src/routes.ts`. A route that is missing there, that is gone, or whose level differs fails. The plain row of a route follows from it by the table in `matrix.ts`.
- Where a route answers otherwise, and for every further case, `rows/` holds a JSON file that says which level to start from (`as`) and who gets something else (`own`, `other`). `writes` names what the request changes beyond the usual, whose row that is (`caller`, `group`, `invite` for the invite in the request and who made it, `owner` for an alert), and why.
- Write a row from the rule it stands for, before running it. When a row and the Worker disagree, find out which of them breaks the rule, and never copy the Worker's answer into the row.
- A new route or kind of op needs a request in `requests.ts`, rows in a new file under `rows/`, and a route also its level in a new file under `rows/levels/`. `completeness.test.ts` fails until every route, every kind of op a phone sends and every daily limit is covered.
- A new kind of thing, such as a file somebody can open, brings its own things to `world.ts`, with the rows that say who may see and change them.
- A released file of rows or levels changes only with an entry in the amendments file, as a golden case does.

Run it alone with `npm run test:worker -- apps/worker/test/authz`; it takes one to three minutes.

## Hostile text

`HOSTILE_TEXT` in `packages/testkit/src/hostile-text.ts` is a list of texts that somebody might send to do harm: markup, the ends of statements, control and direction characters, halves of surrogate pairs, text that shows nothing, and far too long ones. `apps/worker/test/routes/hostile-text.test.ts` sends each of them into every field that takes typed text. The Worker must refuse what the engine refuses, and store the rest as the engine cleans it.

The test reads the schemas of the routes and of the ops, and finds every place that takes more than a fixed form, such as an id or a word of a list. A new one makes it fail until the schema cleans it, with `text()` of the engine, and `FIELDS` in the test says which request carries it, how long it may be, and which columns hold it. A text that is taken as it is, such as a token, stands in `OPEN` with the reason why that does no harm. An op of a new kind goes into `STATES`. To add a text, append it to the list with what is left of it in one line, or `null` when nothing is left to see.

## What the log may hold

The log of the Worker is one line of JSON for each request, one for each run of the jobs, and one for each failure with its name and a code of a fixed list. It never holds what was sent, what is stored, or the message of an error. `apps/worker/test/logs/hygiene.test.ts` sends every request of the authorization matrix and has handlers, validators, later work and jobs throw errors that quote all they know. It looks for each secret whole and in pieces: its first 8 characters, in any case, in base64, in base64url and with percent signs. A new route needs nothing there: its rows in the matrix bring it in. A new code goes into the list in `apps/worker/src/ports/logger.ts`.

## What is stored, and why

`inventory.json` in the root has an entry for every column of the database, with four texts: `purpose` (what it is for), `seen_by`, `kept` (how long) and `deleted_by`. A fifth part, `statements`, names the statements of `packages/db/src/statements.ts` that delete the row or empty the column; for the receipt databases they are in `BLOB_STATEMENTS` in `apps/worker/src/ports/blob-store.ts`. The privacy notice is written from this file. `apps/worker/test/inventory/inventory.test.ts` compares it with the migrated database and fails for a column without an entry, an entry without a column, an empty text, and a list of statements that is not what the statements do. What nothing deletes yet says with which piece of the app that comes. So a migration that adds a column needs an entry in the same pull request. Write it for somebody who wants to know what Pitchkin has about them, and say so when it holds an id, a name or an address. An index needs no entry.

## The SQL of the owner's routes

The owner of a server sees counts and settings, never the bills of others. Every statement that a route with `auth: 'owner'` may run stands in one list, `packages/db/src/owner-statements.ts`: its name, its SQL, and what its answer shows, as `table.column`, or `table.count` for a count of rows. The route names the statements it uses in `ownerStatements`. The database that its handler gets runs those and answers any other with an error, wherever the text comes from (`apps/worker/src/db/owner.ts`). So such a route takes no caps, which are counted in a table of their own, and gets no receipts.

`npm run check:owner-sql` holds that list against what the owner may see:

- `MAY_SHOW` in `scripts/owner-sql-check.mjs` is the closed list of columns; seats and guest grants may be counted and not shown. SQLite itself says which column each part of an answer comes from. An answer that is worked out, such as `max(value)`, counts as showing every column that the statement reads; only a plain `count(*)` does not.
- A change may set only the columns of `MAY_SET`, add rows only to the tables of `MAY_ADD`, and delete only from those of `MAY_DELETE`. It may take nothing from seats or guest grants, not even a count: a later answer could show what it kept. For the same reason a change that adds a row, or sets something outside `devices` and `guest_grants`, may not read which phone belongs to whom (`NEVER_KEPT`), not even to find its rows.
- A statement that the check cannot read is refused: one with `*` for all columns, a comment, a name in quotes, a `UNION`, or a table of SQLite's own.
- The email of an account, the id of a device and the time it was last seen may be shown only masked, as a hash and to the day. Nothing does that yet, so for now they are refused. The first route that needs one brings the step, in the owner's database, and a rule for it here.
- `WORDS` counts, file by file, where the Worker asks who the owner is or opens a database. When a number changes, look whether a handler does the owner's work under another level, or goes round its database, before you write the new number.

A longer `MAY_SHOW` changes what the privacy notice promises, and a longer `MAY_SET` what the owner can do to others. It needs the maintainer's word first.

## The size of the Worker

`npm run check:bundle` builds the Worker as a deploy to production would, with wrangler's dry run, into a temporary folder. A deploy uploads the built app too, so run `npm run build` first. It needs no Cloudflare account and sends nothing. It compares the size of the upload, and the size after gzip, with `workerUpload` and `workerGzip` in `size-budgets.json`, in bytes. It also fails when the bundle holds code that only tests or the local sign-in emulator use.

When a size is above its budget, first look at what made it grow: `npx wrangler deploy --dry-run --env="" --outdir=<a folder> --metafile=<a file>` in `apps/worker` writes the size of every module. A budget rises only in a pull request that says why. Cloudflare's free plan takes at most 3 MiB after gzip.

## The size of the app

`npm run check:size` measures the app that `npm run build` made and compares it with `size-budgets.json`. It prints one line for each figure:

- `shellJsGzip`: the scripts that a phone loads before it shows the first page. These are the ones that `index.html` names, the root layout, the error page and the page `/`, and every script that one of them imports. A script that they load later, with `import()`, does not count.
- `routeChunkGzip`: what a route adds to that. The line shows the route that adds most.
- `cssGzip`: every style sheet of the build together.
- `serviceWorkerGzip`: the service worker.
- `precache`: every file that the service worker keeps on the phone, not compressed.
- `fontFiles` and `fontFile`: how many font files there are, and the bytes of the largest.

The names that end in `Gzip` are bytes after gzip at its highest level, each file by itself. When a figure is above its budget, look in `apps/web/.svelte-kit/output/client/.vite/manifest.json` which script a page imports, and load what the first page does not need with `import()`. A budget rises only in a pull request that says why.

## The texts of the licenses

Every build of the app writes `licenses.txt` (`scripts/licenses-txt.mjs`): our own license, the license and notice texts of each package whose code ships, the font, and the note that the name and the icon are not covered. Nobody keeps that list by hand. Vite writes down which files the app is made of (`apps/web/config/modules-plugin.ts`), and wrangler's dry run does so for the Worker. The versions come from `package-lock.json`. Vite and Rolldown are in the list when they put code of their own into the app, such as the helper that loads a script later.

Every file at the top of a package counts whose name says license, copying, notice or third party. The build stops when a package that ships has no license text, is not in the lockfile, has another version there than in `node_modules`, or is there as a tool of development. In the first case ask its author for the text or use another package; in the last one move it from `devDependencies` to `dependencies`. `npm run check:build` compares the file with the packages of the build once more. Which ones these are is in `apps/web/.svelte-kit/shipped/`, which is not part of the build. So `check:build` works only in the clone that made the build: a workflow builds and checks in one job, and only then hands the build on.

## Vectors across runtimes

`packages/engine/test/vectors/vectors.test.ts` runs the same text normalization, grapheme counts, hashes, amounts, splits and weights in Node, workerd and WebKit. If one runtime answers differently, do not edit the vector: it means the phone and the Worker would disagree. Record the vector, the runtime and both answers in your pull request and ask the maintainer.

## Coverage

`engine-node` requires 100% of lines, branches, functions and statements in `packages/engine/src/money`, `packages/engine/src/splits` and `packages/engine/src/fold`, and 95% of each across `packages/engine/src` as a whole. The report is written to `coverage/engine/`, which git ignores.

## The database schema

Migrations live in `packages/db/migrations/ledger/` and, for the databases that hold the bytes of receipts, in `packages/db/migrations/receipts/`. Each folder is numbered `0001`, `0002` and so on with no gap. The rules:

- Expand only: add tables, columns and indexes, and never rename anything. A table, column or index is dropped only by name in a contract migration (`*_contract.sql`) of a later release, once no released code uses it. A released migration is frozen; change the schema with a new file. So is every migration on `main` once `packages/db/d1-facts.json` says `"stagingApplied": true`, because the staging database never runs a file twice.
- Key columns are declared `NOT NULL`. A new column on an existing table is nullable or has a plain value as its `DEFAULT`, and it carries no `CHECK`, because anything else can fail once the table has rows. A `UNIQUE` index on a table that an earlier file created needs a contract migration, because it fails on rows that repeat a value. A table built again in a contract migration keeps its constraints and options.
- Every migration of the ledger ends by writing its own number to `meta.schema_version`. A receipt database has no `meta`, so its migrations do not.
- No transactions and no triggers, and nothing else the lint cannot read.
- D1 applies a migration file all or nothing: a file with an invalid last statement left nothing behind on Cloudflare, and the files after it did not run. `packages/db/d1-facts.json` records that as `"migrationApply": "atomic"`, so `ALTER TABLE` is allowed. With any other value there, the lint asks that every statement be safe to run twice.
- A migration does not change data without a plan. Every statement of these kinds needs a dated comment in the same file, `-- write-plan: YYYY-MM-DD <the rows it touches, and how the day's write headroom was checked>`, in contract migrations too:
  - every `UPDATE`, `DELETE` and `DROP TABLE`, whatever its `WHERE` says, and every `REPLACE`, `INSERT OR REPLACE` and `UPDATE OR REPLACE`, because a replaced or deleted row can take rows of other tables with it (deleting an account deletes its devices and passkeys);
  - every `INSERT` into a table that the same file does not create;
  - on a busy table (`ops`, `entities`, `files`, `blobs`, `seats`, `devices`), a new index (unless the same file first creates the table), a dropped column, and an `INSERT` that copies rows into or out of the table.
- The `meta` table is the exception: an insert that is safe to run twice and an `UPDATE` whose whole `WHERE` is `key = '<name>'` need no plan. A `DELETE` from it does.
- The lint cannot tell how many rows a `WHERE` matches: whoever writes a backfill states the number in the write plan, and the reviewer checks it.
- Allowed values and ranges are checked by the engine and the Worker, not by `CHECK` constraints, which could never be relaxed without rebuilding the table.

After adding a migration, describe its tables and columns in `packages/db/src/rows.ts`, update what the tests in `packages/db/test/` expect (one of them runs every statement twice, so a file with a statement that cannot, such as `ALTER TABLE`, needs an exception there), then run:

```bash
npm run db:snapshot
npm run check:migrations
npm run test:db
```

A new table also has to be named in these places. A test or `npm run typecheck` fails until it is, so you can let them lead you:

- `inventory.json`, with an entry for each column (above, "What is stored, and why").
- For a table of the ledger, `EVERY_TABLE` in `apps/worker/test/helpers/db.ts`, `KEYS` in `apps/worker/test/authz/ledger.ts` and `ADDED` in `packages/db/test/additive.test.ts`.
- The purge, when the table has a column `group_id`, `owner_id` or `account_id`. A deleted group is erased completely, and the purge (`apps/worker/src/jobs/purge-group.ts`) knows its tables by name. A table whose key starts with the group goes into `CHILDREN`, and into the statement `purgeLeft`, which counts what is left of it; one that names a group in any other way goes into `MENTIONS`, with a statement that finds it page by page. `apps/worker/test/dispatcher/purge-schema.test.ts` fails for a table that is in neither. If the purge has no business with it, say why in `OTHERWISE` in that test. The test then wants a row of the table in the group that it erases: add one to `mentions` in `apps/worker/test/helpers/purge.ts`.

Always call the column that holds the id of a group `group_id`, or `owner_id` when it may be an account as well: the test finds a table by these names. Nothing finds an id inside a text, such as the `payload` of a job.

Three lists are not checked: the statements that empty and copy the database between tests, in `apps/worker/test/helpers/signin.ts`, `apps/worker/test/authz/ledger.ts` (`COPIES`) and `packages/testkit/sync-sim/ledger.ts`. Add the table there once requests write to it.

Commit `packages/db/schema.snapshot.sql` in the same commit as the migration; never edit it by hand. `npm run test:db` checks the schema on local D1: column types and nullability, foreign keys, indexes, the query plans of the hot statements, and that every migration runs a second time without an error or a change.

## A release on the migrations of today

Migrations reach the database before the code that needs them, and they stay when the code is rolled back. So the last release has to work on the tables of today. `npm run test:compat -- v1.2.3` checks that: it checks the release out into a new folder under the runner's folder for temporary files, or your computer's, installs its packages without their scripts, puts the migrations of your working copy in the place of its own, committed or not, and runs the Worker tests of the release. It takes 5 to 10 minutes and needs the npm registry. CI runs it with the last `v*` tag when a pull request can matter for it.

Two kinds of tests are left out, since a migration that only adds makes them fail and breaks nothing. The command prints every one of them:

- The tests that hold a release to its own schema, which a new column changes, and the budgets. They are the files whose path under `apps/worker/test` has the word `schema`, `inventory`, `snapshot`, `lint` or `budgets`.
- The tests that hold the number of rows written, which a new index makes more. They are those with the word `budget` or `budgets` in their name or in that of their `describe`. A test that calls `expectBudget` or compares `rw` with a number other than 0 has to have that word: `scripts/test/compat.test.ts` looks for it.

The budgets alone would notice that an index is gone, so the command also compares the indexes. One more is fine. One that the release has and today has not, or has in another form, ends the run at once. Only a contract migration may drop an index, and then the run names it: look yourself whether the release, after a rollback, can live without it.

Every other Worker test has to pass with one more column, table or index: read rows through `dumpAll`, `rowsOf` or `stored` in `apps/worker/test/helpers`, which drop columns that the code does not know, and take the number of the schema from the migrations. For the same reason no statement in `packages/db/src/statements.ts` gives `*`; `packages/db/test/additive.test.ts` adds a column to every table and checks that.

To try a new migration before there is a release, run `npm run test:compat -- HEAD`: that is the last commit on the migrations of your working copy. When it fails, the release would break as soon as the migration runs. Change the migration so that it only adds, or ship first a release that can live with both.

The command removes its folder at the end, also when a step fails or you stop it with Ctrl+C. When it is killed, the next run removes what it left. If it says that something could not be deleted, delete that folder by hand and run `git worktree prune`.

## The release checks

`npm run check:migrations` and `npm run check:append-only` compare the repository with the last `v*` tag: the schema only grows (apart from what a new contract migration drops), released migrations and fixtures stay as they were, and a released golden case or file of matrix rows changes only with an amendment. Before the first release they pass and say "no v* tag yet". In a shallow clone they refuse to run, because there a missing tag cannot be told from no release: run `git fetch --unshallow --tags` and try again. Once `scripts/first-release.json` records the first release, a clone without any `v*` tag is refused in the same way: run `git fetch --tags`. While that file still says null, every commit after the first release is refused too, and the message names the version to put in; the released commit itself passes. CI checks out the whole history for them.

`npm run check:migrations` also compares the migrations with those of `main`, once `stagingApplied` in `packages/db/d1-facts.json` is true: it takes the commit where your branch left `origin/main` (on `main` itself, the commit before) and refuses a migration file that changed or is gone since, and a `stagingApplied` that went back to false. The maintainer sets it to true when the staging database first applies the migrations; until then the check prints one line saying so. It needs `origin/main`: if your clone has none, run `git fetch origin main:refs/remotes/origin/main`.
