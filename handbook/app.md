# The app

How the app on the phone works, for somebody who has never seen its code, and how to add a screen. [Architecture](architecture.md) explains the server, the sync between the two, and the rules of single screens. [Translations](translations.md) is about the texts. Paths that begin with `lib/` are in `apps/web/src`.

The app is one page and its scripts, made with SvelteKit. No server draws a screen. The phone has a full copy of its groups in a database of its own, and every screen of a group reads that copy. So every group on the phone can be read without a network.

## The four layers

| Layer    | Where                                                                                                                                                | What it may know                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Rules    | `lib/sync`, and files such as `lib/groups/view.ts`, `lib/app/banners.ts` and `lib/app/frame.ts`                                                      | Plain values and the ports it is given. No component and no page, so tests run it in Node                                         |
| Adapters | `lib/db` (IndexedDB), `lib/push` (notices), `lib/auth/passkey.ts`, `lib/auth/firebase.ts`, `lib/app/lock.ts` (locks between tabs), `lib/app/wipe.ts` | One part of the browser or one service each                                                                                       |
| The app  | `lib/app/app.svelte.ts`                                                                                                                              | Everything that is one for the whole page: the database, the sync, who is here, and the ways in and out. A page has one `App`     |
| Screens  | `src/routes`, `lib/ui`                                                                                                                               | What to show and what to call. A long screen has its steps in a class beside it, such as `Joining` in `lib/groups/join.svelte.ts` |

Two things keep the layers apart. Only the routes, `hooks.client.ts` and the service worker may import SvelteKit's own modules (`$app/...`), and `npm run lint` refuses it elsewhere. And a component gets the app as a property and names the parts of it that it uses, as in `Pick<App, 'create' | 'canSave'>`, so a test can give it a small object instead.

What has a clock or chance in it takes both as ports (`lib/ports`), so tests can set them.

## From a tap to the server and back

This is what happens when somebody adds a person to a group. An **op** is one change, as [architecture](architecture.md#the-parts) says.

1. **The screen makes the op.** `AddPerson.svelte` calls `addSeatOp` in `lib/groups/ops.ts`. The phone makes the id of the op and that of the person itself, so nothing has to wait for the server.
2. **`App.create` puts it in the queue**, the table `outbox`. It refuses when nobody is here, when a question about who is here is open, when a sign-out has begun, and when somebody else came in since. It resolves once the op is on the disk. When it rejects, the form keeps what was typed.
3. **The screen shows it at once.** `viewGroup` in `lib/sync/view.ts` lays the queue over the copy of the group. The person is there, marked "Not sent yet". Nothing told the screen: `live` in `lib/app/live.svelte.ts` asks the database again whenever the rows change that it read, also when another tab changed them.
4. **A round sends it.** `Triggers` starts one as soon as that can be, and `SyncClient.sync` sends what waits, in the order in which it was made, with `POST /api/sync`. What needs something that is still in the queue goes with it or after it, such as a person with their new group.
5. **The answer goes into the database in one step.** `settle` in `lib/sync/settle.ts` takes the op out of the queue, and the same commit puts the server's row into the copy. So the change is never in neither place, also when the app is stopped in the middle. The mark goes away.
6. **If the server refuses it**, it stays in the queue with a [reason](#the-reasons-on-a-queued-change). The screen says so, and the person takes it back or sends it again.

When the answer gets lost, the phone sends the same op again under the same id. The server knows it and gives the old answer.

**What can wait** is only what makes something new: a group, a person, a bill, a comment. Bills and comments have no screen yet. Everything that changes something goes through `App.change`. It needs the network, sends at once, and gives back what came of it (`ChangeAnswer`), because what somebody else did meanwhile may matter.

**When a round starts** (`lib/app/triggers.ts`): when the app opens or is seen again, when the network is back, after a change, after a push message, and by the clock while somebody looks at the app. Two seconds is the least between two rounds, and half a minute between two that only the clock asks for. After rounds that the server could not serve the waits grow from about 5 seconds to about 5 minutes. When nothing comes back at all, the next one comes after half a minute at the latest.

A few screens ask the server directly, because no copy could help: joining, invites, signing in, older entries of Activity. They never call our server with a `fetch` of their own. Older entries come through `App.history`, the others through `call` in `lib/auth/api.ts`.

## What is on the phone, and where

| Where                              | What                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IndexedDB, the database `pitchkin` | `groups`, `seats` (the people), `entities` (bills and comments), `ops` (changes, for Activity) and `events` (the history of the account): the copy                                                                 |
|                                    | `outbox`: the queue                                                                                                                                                                                                |
|                                    | `meta`: who is here, how far the copy goes, and when the next round may start                                                                                                                                      |
|                                    | `settings`: look, language, notices, the groups that left. `signup`: a sign-up that waits for the email, without the password                                                                                      |
| Cache Storage                      | `shell-<build>`: the files of the app. No answer of the server about a person is ever in a cache. The name `receipts` is kept free for pictures that wait to be sent; nothing fills it yet                         |
| `localStorage`                     | `pending_signout`: a sign-out that is not finished. `gave_up`: the ids of changes that somebody gave up to come in. Nothing else                                                                                   |
| `sessionStorage`                   | When the tab last loaded itself again (`updated_at`, `forced_at`, `rescued_at`), and what SvelteKit keeps for each tab, such as how far a page was scrolled                                                        |
| Cookie                             | The session. Scripts cannot read it (`HttpOnly`)                                                                                                                                                                   |
| The browser                        | The service worker and the subscription for notices                                                                                                                                                                |
| Memory only                        | The secret of a link that is open (`opened` in `lib/app/links.ts`), recovery codes, passwords. Right before the page loads again the secret goes back into the address, and the new page takes it out first of all |

The tables are in `lib/db/schema.ts`. A version of the database that was shipped is never changed: a new one gets its number, its upgrade and a fixture in `apps/web/test/browser/fixtures`.

A new place for data is also a new sentence on the page about privacy, and has to go with a sign-out: see [What the fixed pages say](architecture.md#what-the-fixed-pages-say).

## Who comes in

**Every way in goes through `App.enter`**: a join, a sign-in, a sign-up, a recovery code, a passkey. It takes the one request that can change who is here, and nothing that waits for a person: what the passkey asks of them has to be over by then. Until the answer is stored nobody can save anything, no round starts, and no other tab asks the server who is here. That is what keeps the changes of one person from going out under the name of another.

- A sign-out that is not finished comes first. While it cannot be finished, `enter` gives `signing_out` back.
- After an answer that was lost, nobody knows whether it worked. The screen offers the same request again, or calls `App.askWho` when the person leaves it, and the next round finds out.
- `givenUp` are the ids of the changes that the person agreed to lose. They are deleted only when the request has worked.

Never store who is here in another way, and never send such a request without `enter`.

## The two locks

A phone can have the app open in several tabs, and all of them share one database. Web Locks keep them apart. Two matter to whoever writes code that touches the queue; both names are in `lib/sync/ports.ts`:

| Lock              | Who holds it                                                                                                                                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pitchkin-sync`   | Whoever talks to the server about the copy or about who is here: a round, a change that is sent at once, a page of older entries, every way in, and the end of a sign-out. Also whoever takes a change out of the queue, so that it is not just on its way |
| `pitchkin-outbox` | Whoever reads the queue to change it: a new change, "Send again", the commits of a round, a sign-out while it counts what would be lost. Only for a moment, and never while a request is on its way                                                        |

**The order is `pitchkin-sync` first, then `pitchkin-outbox`.** Whoever holds the queue must not ask for the sync: two tabs that wait for each other would stand still for good. A lock is not given twice either, so code that runs under one must not ask for the same one again.

In `App`, `withQueue` takes the second lock alone, and `withBoth` takes both in the right order. Functions of `lib/sync` that need the lock of their caller say so in their comment. A round does not wait for `pitchkin-sync`: when another tab has it, that tab is at work already, and the round ends as `busy`. A sign-out that somebody taps waits for five seconds and then goes on without it, so that a round that hangs cannot keep them signed in.

Where a browser has no Web Locks the app does not start. `floor.js` says so on the screen, and behind it `App` refuses too (`broken`, with the reason `locks`).

There are more locks, each for one thing: `pitchkin-asking` (a tab does not know yet who is here), `pitchkin-leaving` (a tab is signing out), `pitchkin-hold` (a tab would lose something if it loaded again), `pitchkin-codes` (recovery codes are on the screen), `pitchkin-signup` (the one sign-up of this phone is being changed, or a login deleted that it may use) and `pitchkin-push` (the subscription for notices is being changed).

## The reasons on a queued change

A change in the queue has a `reason` (`OutboxReason` in `lib/sync/types.ts`). It is `null` while the change only waits. With a reason it is not sent, and neither is what needs it.

**The server refused it.** "Again" says whether "Send again" is there (`canPass` in `lib/sync/outbox.ts`):

| Reason               | What it means                                                                                        | Again |
| -------------------- | ---------------------------------------------------------------------------------------------------- | ----- |
| `group_deleted`      | Somebody deleted the group. It also waits again by itself when the group left this phone and is back | Yes   |
| `seat_cap`           | The group has no room for another name                                                               | Yes   |
| `currency_cap`       | The group has no room for another currency                                                           | Yes   |
| `balance_cap`        | What somebody owes or gets back would become too large a number                                      | Yes   |
| `seat_unknown`       | It names a person whom the group does not have                                                       | Yes   |
| `target_missing`     | What it is about is not there, such as the bill of a comment                                         | Yes   |
| `file_not_ready`     | It names a picture that the server does not have                                                     | Yes   |
| `seat_inactive`      | It names a person who was taken out of the group                                                     | No    |
| `name_invalid`       | The name is empty, too long or has signs that no name may have                                       | No    |
| `forbidden`          | Whoever made it may not do that, such as a guest who starts a group                                  | No    |
| `not_found`          | The server says that this phone is not in the group. It waits again by itself once the phone is      | No    |
| `conflict`           | Somebody else changed the same thing first                                                           | No    |
| `id_taken`           | Something else has its id                                                                            | No    |
| `kind_not_supported` | The server does not know this kind of change                                                         | No    |
| `invalid`            | The server cannot read it, or it is too large to be sent                                             | No    |

**The group left this phone** (`GoneReason`): `purged` (deleted for good), `removed` (somebody took this person out), `claimed` (somebody with an account took over the name), `link_reset` (the link was changed), `signed_out` (this phone's place in the group was ended), `unknown` (the server does not say more). The change waits again by itself when the group is back on the phone. There is no button for it.

**Nobody can say whose it is:** `identity`. Somebody typed it while the phone was being emptied, or while it did not know for certain who is here. It is never sent, and a banner offers to remove it.

The type has a few more that no queued change gets today. `bulk_running`, `group_not_deleted` and `not_undoable` answer changes that never wait in the queue, and `seat_taken` answers a join. `daily_cap` has its text and its button, but when a limit of the day is reached the change keeps the reason `null` and waits for as long as the server said.

A new reason does not compile until it has a sentence: `REFUSED` and `GONE` in `lib/groups/view.ts` are complete tables.

## What each way out deletes

| What happens                                                                       | The copy of the groups                                                                                  | What was not sent                                                                                                                | Settings, files of the app, notices                                            |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Signing out here** (`App.signOut`)                                               | Deleted                                                                                                 | Deleted. The question before it says how many changes that are; when more would go by then, it asks again                        | Deleted, with the service worker and the subscription                          |
| **Signed out from elsewhere** (the server answers `device_revoked`)                | Deleted                                                                                                 | Deleted. The last screen says how many                                                                                           | Deleted, as above                                                              |
| **The session is over** (`signed_out`: it ran out, or the server does not know it) | Deleted                                                                                                 | **Kept.** A banner says how to send it: the same account, or the link of the group and the same name                             | Kept                                                                           |
| **Somebody else comes in**, after that or while somebody is still here             | Deleted, if it is still there, before theirs is loaded, but for a group that they join and that is here | What belongs to somebody else is deleted once the server has said who is here. The screen asks before it, a banner says it after | Look and language stay. Notices are turned off, and a sign-up that waited goes |
| **A guest gets an account on the same phone**                                      | Kept                                                                                                    | Kept, and sent when the guest's name in the group is still theirs                                                                | Kept                                                                           |
| **A group leaves the phone**                                                       | This group is deleted                                                                                   | Kept, with a [reason](#the-reasons-on-a-queued-change)                                                                           | Kept. The list of groups remembers its name for a while                        |
| **The browser empties its storage**                                                | Gone                                                                                                    | Gone. An open page says so                                                                                                       | Gone                                                                           |

The code is in `lib/app/exits.ts` and `lib/app/wipe.ts` for the first two, and in `SyncClient` (`lib/sync/client.ts`) for the next four.

- **A sign-out survives being interrupted.** It writes `pending_signout` first. When the app is stopped, or has no network to tell the server, the next start finishes it before anything else. Until then nobody comes in on this phone.
- **The other tabs hear of it** on a channel (`lib/app/channel.ts`) and end.
- A wipe tries every step, also when one fails, and says which of them may have left something. `leftovers()` lists what is still there. In test builds the screen About shows that.

## New versions

The service worker (`src/service-worker.ts`) keeps the files of one build. A phone opens the app from them and needs no network. When a new build is there, the browser installs its worker beside the old one, and that one waits. `lib/app/update.svelte.ts` decides when it takes over; then the page loads again.

| When                                                                | What happens                                                                                                                                                                                                  |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Right after a start, or after the app was out of sight for a minute | It comes without a word, if nothing waits to be sent, no link is open, no tab would lose anything, and nobody has touched the screen yet                                                                      |
| At any other time                                                   | The banner "A new version is ready." with "Update". After a tap it still waits until the changes are sent and nothing on this page would be lost                                                              |
| The server takes nothing from this version any more (`refresh`)     | It comes as soon as nothing on the page would be lost. Changes that wait stay in the database for the new version. When there is none to be had, a banner says so, and the app tries again every five minutes |
| This version does not even start                                    | `apps/web/static/floor.js` looks for a newer one. It is a script of its own, so it works when the app does not                                                                                                |

**What would be lost** is what a page holds in memory. Such a screen calls `hold(reason)` and lets go when it is done. The reasons are `codes`, `signup`, `typing`, `session` and `leaving`. Forms with text in them do so by themselves (`lib/app/typing.ts`).

[From one version of the app to the next](testing.md#from-one-version-of-the-app-to-the-next) says how this and the kill switch are tested.

### The kill switch

A broken service worker can keep a broken app on the phones, whatever is deployed after it. For that case there is another worker, `src/service-worker-kill.ts`. The browser fetches it by itself at the next opening, also when no page of the app works. It deletes the kept files, removes itself, and loads the open pages again from the server. The database and the cache `receipts` stay, so nothing that waits is lost. Without a service worker the app opens only with a network, and no notices arrive.

```bash
node scripts/app-build.mjs --env production --kill-switch
```

makes a build with it in place of the normal one. The page of such a build asks for no worker, so it cannot start over. The last line of the build warns of it. The next normal build brings the service worker back.

It reaches the phones as any other version does: the deployment makes its build with `--kill-switch`. No workflow has that option yet, so it has to be added to the build step. A build made by hand has no key for Firebase unless it is given one, and without it nobody can sign in with an email.

The dev server uses this worker too. So `npm run dev` never shows you an old file, and it cannot show the app without a network either; a [build for the end-to-end tests](getting-started.md#end-to-end-tests) can.

## How to add a screen

The example is a page at `/help/example` with a title and a sentence.

1. **Write the texts**, as [Translations](translations.md#adding-a-text) says. The example needs two in `lib/i18n/messages/en.json`, between `error.` and `feed.`:

   ```json
   "example.body": {
     "message": "This is an example.",
     "note": "The only sentence on the example screen."
   },
   "example.title": {
     "message": "An example",
     "note": "The title of the example screen."
   },
   ```

2. **Write the component**, `lib/ui/Example.svelte`. `Screen` brings the title, the arrow back and the room for the notch:

   ```svelte
   <script lang="ts">
     import type { App } from '../app/app.svelte.ts';
     import { backFrom } from '../app/frame.ts';
     import { t } from '../i18n/index.svelte.ts';
     import Msg from './Msg.svelte';
     import Screen from './Screen.svelte';

     const { app }: { app: Pick<App, 'phase'> } = $props();
   </script>

   <Screen title={t('example.title')} back={backFrom(app.phase)}>
     <p><Msg key="example.body" /></p>
   </Screen>
   ```

   `backFrom` is for a page that everybody can read. A screen of a group leads back to the group. Data comes from the database through `live`, as in `GroupList.svelte`, or through `watchGroup` for one group. For colors, sizes and room use the variables of `lib/ui/tokens.ts`, and look into `lib/ui` for a button, a field, a row or a sheet before you make one.

3. **Write the route**, `src/routes/help/example/+page.svelte`. It gives the component the app, and loads the texts that the first page does without:

   ```svelte
   <script lang="ts">
     import { theApp } from '../../../lib/app/app.svelte';
     import '../../../lib/i18n/rest';
     import Example from '../../../lib/ui/Example.svelte';
   </script>

   <Example app={theApp()} />
   ```

4. **Say who can use it**, in `lib/app/frame.ts`. Without a line there everybody can open it, once the app has started. A path that needs somebody signed in goes into `OTHERS`, one with the bar of the tabs into `TABS`, and one that must not wait for the start into `FIXED`. What lies below `/you` needs somebody by itself, but for `/you/about`. `apps/web/test/node/app/frame.test.ts` gets the path too.

5. **Lead to it** from another screen, with a `Row` or a link whose `href` is the path.

6. **Put it into the inventory of screens**, `SCREENS` in `e2e/screens.ts`, with one entry for each state that looks different. The sweep opens every entry on a phone in light and dark and in the made-up language, and looks for what is cut off, too small, not translated or hard to read:

   ```ts
   {
     id: 'example',
     route: '/help/example',
     open: async (w) => openPage(await w.visitor(), '/help/example', 'example.title'),
   },
   ```

   A page without an entry fails the tests. [Testing](testing.md#the-sweep-of-the-screens) explains the fields and the people that `w` gives. Do not mix it up with `inventory.json` in the root, which lists the columns of the server's database.

7. **Look whether something else changes with it.** A screen that stores something, or sends it to somebody new, changes the page about privacy. A new kind of address, such as another kind of link, gets a line in `ADDRESSES` of `e2e/specs-policy/boot.spec.ts`.

8. **Check it.** The first block takes a few minutes. The second needs what [End-to-end tests](getting-started.md#end-to-end-tests) says:

   ```bash
   npm run typecheck
   npm run lint
   npm run check:ui
   npm run check:i18n
   npm run build
   npm run check:build
   npm run check:size
   ```

   ```bash
   node scripts/app-build.mjs --env e2e
   npm run test:e2e -- --project=iphone-webkit screens-complete
   npm run test:e2e -- --project=iphone-webkit sweep -g example
   ```

   Then look at the pictures `example.*.png` in `e2e/__screenshots__`. A pull request needs the sweep in all projects: leave out `--project` and `-g`.
