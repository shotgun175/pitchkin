# Pitchkin

Pitchkin is a free, open-source app for sharing costs with friends and family. Nobody will need an account to take part: someone will share a group's link, and you will open it, pick your name and be in. Everyone pitches in, and kin are your people.

## Status

Pre-release and invite-only. Pitchkin is built in eight pieces, in order, and nobody uses it until all eight are done. This repository is at piece 1, the foundation.

## What it will do

- Groups for trips, homes, couples or anything else; a private two-person link for a friend outside any group; a personal group for your own spending.
- Add a bill and split it any way: equally (everyone or some), exact amounts, percentages, shares, adjustments, or item by item with tax, tip and discounts. Several people can pay one bill.
- Snap a receipt and Pitchkin will read it, with Cloudflare's AI (which does not train on it) or on your phone when you are offline or over the day's limit; people will claim their own items.
- Balances per person and per currency. "Square up" will record payments people make elsewhere; Pitchkin will never move money. A group will be able to switch on fewest payments.
- Comments, full history, undo, restoring deleted bills, recurring bills, currency conversion, totals and charts, search, a printable summary and exports.
- Import your history from a spreadsheet you export from Splitwise yourself. Pitchkin is not affiliated with or endorsed by Splitwise Inc.
- Push notices that will name the group and who acted, never the amounts Pitchkin works out.
- Installing from the browser, with no app store. Anything new (bills, payments, comments, people, groups) will be addable offline and sent later.
- Light, dark or follow the phone; screen readers and larger text; every word translatable.

## Supported phones

- iPhone and iPad with iOS or iPadOS 16.4 or later (iPhone 8 and newer).
- Android with Chrome 111 or later.

Older phones will see a page asking to update instead of a blank screen.

## Quick start

You need Node.js 24 (the version in `.nvmrc`) and Git. On Windows, use Git Bash. A folder path with spaces is fine.

```bash
npm ci
npm run setup
npx --no-install playwright install chromium firefox webkit
npm test
npm run lint
```

`npm run setup` installs a commit hook in your clone, which adds the sign-off every commit needs (see [CONTRIBUTING.md](CONTRIBUTING.md)). The Playwright line downloads the test browsers; `npm test` needs WebKit. [handbook/getting-started.md](handbook/getting-started.md) explains each step.

To run the app and its server on your computer, with a local database and a local sign-in and without any account:

```bash
npm ci --ignore-scripts --prefix tools/firebase-emulator
npm run dev:keys
npm run db:local
npm run dev
```

Then open <http://localhost:5173>. In a second terminal, `npm run dev:account` makes an account to try it with. The app itself has no screens yet; [getting started](handbook/getting-started.md#run-it-on-your-computer) shows what you can do until then, and how to run the end-to-end tests.

## Handbook

Public documentation lives in [handbook/](handbook/), starting with [getting started](handbook/getting-started.md). [Architecture](handbook/architecture.md) explains how the server works and how to add to it, and [testing](handbook/testing.md) how it is tested. [Deploys and required checks](handbook/operations/deploy.md) explains what gates a merge.

## Contributing

Open an issue first; pull requests are welcome after that. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).

## License

The code is MIT licensed (see [LICENSE](LICENSE)), except the Pitchkin name and icon: the files under [assets/icon/](assets/icon/) are covered by [assets/icon/LICENSE](assets/icon/LICENSE) and may be used only to build and run Pitchkin as published, not for other projects or forks. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists what comes from others.

## Security

Please report security problems privately through GitHub's "Report a vulnerability" on the Security tab, never in an issue. See [SECURITY.md](SECURITY.md).
