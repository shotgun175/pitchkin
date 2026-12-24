# Deploys and required checks

This page will become the deploy runbook once there is something to deploy. For now it records how merges to `main` are gated.

## Required checks

- `ci-ok` from GitHub Actions is the one required status check on `main`, with branches kept up to date. It needs every job in `.github/workflows/ci.yml`.
- CodeQL default setup analyzes `main` and every pull request. An alert rated high or higher blocks the merge.

## Break glass for a stuck required check

Only when a required check can never report (for example GitHub stops sending a check the ruleset still requires):

1. The owner opens **Settings**, **Rules**, **Rulesets**, `main`, and sets **Enforcement status** to **Disabled**.
2. The owner squash-merges the pull request under its plain-language title.
3. The owner sets **Enforcement status** back to **Active** at once.
4. The owner records the date, the pull request and the reason in the private design log.

Never use this for a check that reports a real failure; fix the failure instead.

## CodeQL merge rule

Observed on 2026-12-23: with "Require code scanning results" (CodeQL, high or higher) on, a documentation pull request (Markdown plus the version bump) stayed ready to merge. The rule stays required.

## The owner's recovery codes were never shown

The answer to the sign-up holds the ten recovery codes, and nothing else ever does. If it got lost on its way, the account exists all the same, and `scripts/owner-invite.mjs` says that the owner account already exists: the row `owner_setup_done` in the table `meta` holds its id. The passkey may still sign in, but nothing makes new codes yet, so start over before you use the account; its groups would stay with it.

1. Make the old account an ordinary one, sign its devices out, and take away the rows about the owner. This is for staging. For production write `--env=""`, and on your own computer `--env=dev --local` in the place of `--env=staging --remote`:

   ```bash
   npx wrangler d1 execute pitchkin-ledger --env=staging --remote --command "UPDATE accounts SET role = 'member', session_epoch = session_epoch + 1 WHERE role = 'owner'; DELETE FROM meta WHERE key IN ('owner_setup_done', 'owner_invite_hash', 'owner_invite_until')"
   ```

2. Run `node scripts/owner-invite.mjs --env staging` (or `production`, or `local`), open the link within the hour, and add a new passkey. Write the codes down before you leave the page.
3. Delete the first passkey from your phone or password manager. It still opens the old account, which has no rights of the owner any more.
