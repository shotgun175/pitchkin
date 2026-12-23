# Security policy

## Scope

- The production Pitchkin app, once it exists: the Worker named `app` on Pitchkin's workers.dev address, the origin that `wrangler.jsonc` will set as `APP_ORIGIN`.
- This repository.

## How to report

Report a vulnerability privately through GitHub: open the Security tab of this repository and choose "Report a vulnerability" (https://github.com/shotgun175/pitchkin/security/advisories/new). Never report a security problem in a public issue or pull request.

## What happens next

- We acknowledge your report within 7 days.
- We send a fix or a plan within 30 days.
- We publish an advisory after the fix ships, or after 90 days, whichever comes first.

## Good-faith research

Good-faith research is welcome, and we will not pursue it, as long as you:

- test locally or inside a group you created yourself;
- never touch other people's data;
- never deliberately spend the shared daily quotas;
- use no social engineering.

## Out of scope

- Cloudflare, Google and GitHub themselves.
- The Firebase Web API key the app will use, which is public by Firebase's design and will be restricted to Pitchkin's host.
- The daily quotas.
- Denial of service.

## Rewards

There is no bounty. We are glad to credit you in the advisory if you want.
