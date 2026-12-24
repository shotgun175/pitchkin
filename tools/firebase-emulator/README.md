# The sign-in emulator

Pitchkin signs people in with Firebase Authentication. On a developer's computer this emulator stands in for it: no Firebase account and no real person. It runs for the project `demo-pitchkin`; Firebase treats every name that starts with `demo-` as local only, so nothing here can reach a real project.

`npm run dev` starts it with `CI=1` and `NO_UPDATE_NOTIFIER=1`. Without them it would ask Google for a message and npm for a newer version once a day, and the message can make an old version stop. If you start it yourself, set both.

It has its own `package.json` and lockfile because firebase-tools brings more than 600 packages that nothing else in the repository needs. They are never part of the app or the Worker. No Java is needed: only the other emulators of Firebase use it.

## Install

From the root of the repository, once, and again when the lockfile changes:

```bash
npm ci --ignore-scripts --prefix tools/firebase-emulator
```

## Run

`npm run dev` starts it at `http://127.0.0.1:9099`, together with the Worker. It keeps its logins in memory, so they are gone when it stops. `npm run dev:account` makes a new one. [Getting started](../../handbook/getting-started.md) has the whole way.

The Worker believes the emulator's unsigned tokens only in its `dev` environment.

## Update

Dependabot opens one pull request at a time for it. By hand, use a version that is at least 7 days old, keep it exact, and run the checks that read every lockfile:

```bash
npm install --save-dev --save-exact --ignore-scripts --prefix tools/firebase-emulator firebase-tools@<version>
npm run check:lockfile
npm run dev
```
