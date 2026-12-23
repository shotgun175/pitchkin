# Deploys and required checks

This page will become the deploy runbook once there is something to deploy. For now it records how merges to `main` are gated.

## Required checks

- `ci-ok` from GitHub Actions is the one required status check on `main`, with branches kept up to date. It needs every job in `.github/workflows/ci.yml`.
- CodeQL default setup analyzes `main` and every pull request.

## Break glass for a stuck required check

Only when a required check can never report (for example GitHub stops sending a check the ruleset still requires):

1. The owner opens **Settings**, **Rules**, **Rulesets**, `main`, and sets **Enforcement status** to **Disabled**.
2. The owner squash-merges the pull request under its plain-language title.
3. The owner sets **Enforcement status** back to **Active** at once.
4. The owner records the date, the pull request and the reason in the private design log.

Never use this for a check that reports a real failure; fix the failure instead.
