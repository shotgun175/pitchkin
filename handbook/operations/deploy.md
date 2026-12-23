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
