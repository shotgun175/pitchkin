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

## After a copy of the database came back

A phone knows by a group's `epoch` whether its copy still belongs to the ledger. So after every restore, and also after one that is undone, run the statement `epochBump` (`packages/db/src/epoch.ts`) before phones sync again. Give it every group that was there before the restore, with its epoch, and the time in ms. It moves every group, and each phone then loads its groups again.

Mark a group as the `same` only when you compared both copies of it row by row and found no difference. The same number of changes proves nothing: a change that was typed again after the first restore has the number of the one that was lost. A load too many is cheap, and a phone that keeps the wrong copy shows wrong bills without a sign.
