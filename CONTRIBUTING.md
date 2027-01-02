# Contributing to Pitchkin

Thank you for helping. Pitchkin has one maintainer, so these rules keep reviews quick and the code safe to publish.

## Start with an issue

Open an issue (a bug report or an idea) before you write code, and wait for a reply. Pull requests are welcome after an issue. Security problems never go in an issue: see [SECURITY.md](SECURITY.md). For code of conduct reports, see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md); its private report form is not open yet.

## Set up

1. Install Node.js 24 (the version in `.nvmrc`) and Git. On Windows, use Git Bash for every command.
2. Clone the repository (a folder path with spaces is fine), then run:

   ```bash
   npm ci
   npm run setup
   ```

3. Set your name and email for this repository. A GitHub noreply address keeps your email private:

   ```bash
   git config user.name "Your Name"
   git config user.email "ID+username@users.noreply.github.com"
   ```

[handbook/getting-started.md](handbook/getting-started.md) has the details, and shows how to run the server on your computer. [handbook/architecture.md](handbook/architecture.md) explains how it works and how to add a route, an op kind, a job or a row of the authorization matrix.

## Branches and commits

- Never commit to `main`. Work on a branch named `<type>/<topic>`, for example `feat/split-shares` or `fix/outbox-replay`.
- Write commit messages in Conventional Commits 1.0.0 form, `type(scope): description`, with one of the types build, chore, ci, docs, feat, fix, perf, refactor, revert, style or test.
- Sign off every commit (next section).
- No em or en dashes in commit messages, and no tool or bot attribution: no "Generated with" lines and no `Co-authored-by` for a tool. `Co-authored-by` names people only.
- To bring your branch up to date, rebase it on `main`, or use `git merge --signoff origin/main`.

## Developer Certificate of Origin

Every commit carries a sign-off line that certifies the [Developer Certificate of Origin 1.1](https://developercertificate.org/):

```text
Signed-off-by: Your Name <your email>
```

- The name and email must match the commit's author. `npm run setup` copies a hook into your clone's `.git/hooks/` folder that adds the line for you, and `git commit -s` adds it too. There is no CLA.
- Pitchkin is MIT licensed, so by the DCO's own terms your contribution is MIT licensed as well. Two parts are not MIT, and a change to them stays under their own license: the files under `assets/icon/` ([assets/icon/LICENSE](assets/icon/LICENSE)) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) (CC BY-SA 4.0).
- The `dco` job checks every commit in your pull request that `git rev-list --no-merges base..head` lists, so merge commits from updating your branch do not fail it. If it fails, add the missing sign-offs with `git rebase --signoff main` and push your branch again with `git push --force-with-lease`.
- `main` keeps only squash commits whose message is the pull request title. The sign-offs live in your pull request's commits, which GitHub keeps with the merged pull request (`refs/pull/<number>/head`).
- GitHub's web editor signs off commits made in this repository; check yours if you edit in a fork.

## Where ideas and code may come from

- Behavior and ideas come from public documentation, your own use of other apps, and Pitchkin's own feature list.
- No Splitwise code, assets, strings or screenshots, and nothing from Splitwise's help pages, apps or emails. The column and row labels of Splitwise's own export may appear only in the import module and in synthetic test files; a lint will keep them out everywhere else.
- Nobody reads AGPL source code (for example Balancia or Peanut Split) while writing Pitchkin code. If you have read it, say so in your pull request so the reviewer can compare. Nothing is copied from AGPL projects. Peanut Split's CC BY 4.0 documentation may be adapted with attribution.
- No code or text from another project unless its license allows it here, its notices are kept, the file header names the source (`Adapted from <project> at <commit URL>, MIT; see THIRD_PARTY_NOTICES.md`), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists it and your pull request says so.
- You are responsible for everything you submit, however you produced it, and you must be able to certify the DCO for it.

## What a pull request must contain

- A plain-language title with no type prefix, at most 72 characters and no trailing period, for example "Split a bill by shares". It becomes the commit message on `main`, so leave out `[skip ci]` and its like, which would stop the checks there.
- The template filled in: what changed, the linked issue, how it was tested at each layer, and the phone proof for UI changes.
- Every UI string in new words of our own, through the translation layer, with no em or en dash.
- No secrets, real personal data or real receipts. Screenshots come from the demo world only.
- A reason for any new dependency. It must pass the license tiers and cost nothing to run.
- UI changes: phone screenshots in light and dark, plus accessibility notes. Money changes: properties or golden cases. Database migrations: add only, never change or drop (expand-only).

## How CI works

Every pull request runs one workflow, `.github/workflows/ci.yml`. Its jobs run in parallel and the `ci-ok` job sums them up. `app` and `e2e` are summed up from [parts](handbook/testing.md#the-parts-on-github) in the same way; `ci-ok` and CodeQL must be green before a merge. Pull request CI holds no secrets. A flaky test gets one retry on a pull request, and every retried test is listed in the job summary. Run the same checks locally:

| Job                                                      | Locally                                                                                                                                       |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `static`                                                 | `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:scripts` and every `npm run check:*` script but the three of `app` |
| `engine`                                                 | `npm run test:engine` (install WebKit once first: `npx --no-install playwright install webkit`)                                               |
| `worker`                                                 | `npm run test:worker`, then `npm run test:db`                                                                                                 |
| `app`                                                    | `npm run build`, `npm run check:build`, `npm run check:size`, `npm run check:bundle`, `npm run test:app`, `npm run test:policy`               |
| `e2e`                                                    | `npm run build:e2e`, then `npm run test:e2e` ([what to install first](handbook/getting-started.md#end-to-end-tests))                          |
| `windows`                                                | `npm run test:windows`, `npm run build`, then `npm run check:build`                                                                           |
| `dco`, `commit-lint`, `pr-metadata`, `dependency-review` | run on GitHub against your pull request's commits and text                                                                                    |

## Adding a golden case

Golden cases are hand-computed money examples, one JSON file each under `packages/engine/test/golden/cases/`. A case is `{feature, why, seats, steps, owed, effects, balances}`: the steps put, delete or undo bills in a fresh group; `seats` lists the people's ids; `owed`, `effects` and `balances` are what a person should then see; `why` holds the arithmetic done by hand, in at least 80 characters; `feature` is an id from `tests/parity/features.json`. An existing case, such as `shares-ten-dollars-one-cent.json`, is the best template: `tot` and every other amount are whole minor units (1001 for 10.01 USD), shares are thousandths (2000 for 2 shares), and a bill's id is a lower-case UUID.

1. Work out every value by hand from Pitchkin's rounding rule, written out in [handbook/testing.md](handbook/testing.md). Never paste the engine's output and never take a value from another app.
2. Save the case as `packages/engine/test/golden/cases/<name>.json`, import it in `packages/engine/test/golden/cases/index.ts` and add it to `GOLDEN_CASES` under the same name.
3. Run `npx --no-install vitest run --project scripts scripts/test/engine-fixtures.test.ts`, then `npm run test:engine`.

Once a release contains a case, the case is append-only, and `npm run check:append-only` compares it with the last `v*` tag. Never delete a released case. To correct one, change it, add an entry to `packages/engine/test/golden/amendments.json` with the date, the file, the tag the check names and the corrected arithmetic, and explain the change in your pull request. Upcaster fixtures under `packages/engine/test/upcast/` never change; freeze a new one instead.

## Adding a translation key

Every word on screen goes through the translation. [handbook/translations.md](handbook/translations.md) has the details.

1. Add the key to `apps/web/src/lib/i18n/messages/en.json`, at its place in the alphabet, with the `message` and a `note` that tells a translator where it stands and what each argument is.
2. Use it: the component `Msg` in the page, the function `t` for a label or a title. Never build a sentence from pieces, and never put a word straight into a template.
3. Run `npm run check:i18n`.
4. Look at the screen in the made-up language `en-XA`: run `npm run dev` and choose "English (Pseudo-Accents)" under "Language" on the screen You.

## What the maintainer does

The maintainer answers issues, reviews pull requests, squash-merges them under their plain-language title and publishes releases. Every merge bumps the patch version. Once the app exists, every merge will also deploy to staging, and production will deploy only from a release tag the maintainer creates and approves.

## Where to ask

Ask in the issue for your change; Discussions are off. There is no private channel yet for privacy, support or code of conduct matters. A private report form is being set up, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) will carry its link. Until then, keep private details out of issues.
