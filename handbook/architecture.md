# Architecture

How Pitchkin works, on the server and on the phone, and how to add to it. [Getting started](getting-started.md) shows how to run it, [testing](testing.md) how it is tested.

## The parts

| Part              | Folder                  | What it is                                                                                                                                                            |
| ----------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine            | `packages/engine`       | The rules of money and of changes: what a bill makes each person owe, what a change may hold, how changes fold into balances. No I/O, no clock                        |
| Database          | `packages/db`           | The schemas of the ledger and of the receipt databases (migrations), their row types, and every statement that runs often (`src/statements.ts`)                       |
| Worker            | `apps/worker`           | One Cloudflare Worker. It answers every request under `/api` and does background jobs once a minute                                                                   |
| App               | `apps/web`              | The web app, in Svelte: [The app](app.md)                                                                                                                             |
| The ledger        | D1, `LEDGER`            | The one database with groups, changes, accounts, devices and jobs                                                                                                     |
| Receipt databases | D1, `RECEIPTS_1` and up | Photos, as base64 text in parts, apart from the ledger so that they never fill it. A file is known by its owner and its id. The storage is there; nothing uses it yet |
| Firebase          | outside                 | Knows passwords and emails, and nothing else. The Worker checks its token once, at sign-in, and then works with a session of its own                                  |

Phones keep a full copy of their groups and work without a network. The ledger decides what counts: a phone sends what its person did, and the Worker accepts or refuses each change.

Some words that the code uses:

- An **op** is one saved change: a bill put in, a name changed, a comment. Ops of a group are numbered 1, 2, 3 and so on, without a gap; the number is its **seq**, and the last one is the group's **head**.
- An **entity** is what ops are about: a bill, a comment, a seat, the group itself. Its **revision** (`rev`) goes up by one with each op on it.
- A **seat** is a person's place in a group. A seat can belong to a guest, who came by the link, or to an account.
- A **cursor** is the seq up to which a phone has a group.

## The life of a request

`apps/worker/src/routes.ts` lists every route with what it needs. `src/mw/pipeline.ts` reads that and takes each request through the same steps, so a handler cannot forget one. The first step that refuses ends the request.

| Step               | What it refuses                                                             | Answer                               |
| ------------------ | --------------------------------------------------------------------------- | ------------------------------------ |
| Match              | A path or a method that no route has                                        | 404 `not_found`, 405                 |
| `pinHost`          | A host other than that of `APP_ORIGIN`, such as a preview address           | 421 `misdirected`                    |
| `checkFreeze`      | Everything but health while `MAINTENANCE` is on                             | 503 `maintenance`                    |
| `checkOrigin`      | A write that another site made the browser send; a body of the wrong type   | 403 `bad_origin`, 415                |
| `readBody`         | A body over the cap of the route                                            | 413                                  |
| `preFilter`        | Too many requests a minute from one address, on routes that need no session | 429 `rate_limited`                   |
| `checkEnvironment` | Settings that do not fit the database, such as staging's with dev's         | 503 `misconfigured`                  |
| `checkSession`     | No live session, where the route needs one                                  | 401 `signed_out` or `device_revoked` |
| `checkRouteLevel`  | A session that is not enough: a guest, an old sign-in, not the owner        | 403, or 404 for the owner's routes   |
| `checkMember`      | A caller who is not in the group of the path, whatever the reason           | 404 `not_found`                      |
| The schema         | A body or a query of the wrong shape                                        | 400 `invalid`                        |
| The handler        | What only it can know                                                       | its own                              |

The two answers of `checkSession` are not the same to a phone. On `signed_out`, for a session that ran out or is not known, it deletes its copies of the groups and keeps the changes that were not sent yet, for when the person signs in again. On `device_revoked`, for a phone that was signed out from another one, it deletes everything, the unsent changes too.

After the answer the pipeline writes one line to the log. It holds the route, the status, a code and counts, and never a name, an amount, an email, a body or the message of an error.

A handler reaches the world only through `ctx.deps` (`src/deps.ts`): the database, the clock, randomness, Firebase, push. Tests put fakes there. The database is wrapped in `CountingDb`, which refuses more than 45 queries in one request, because the free plan of D1 stops at 50.

## One sync, step by step

`POST /api/sync` is the one call by which a phone and the ledger become the same. It takes what the phone did and brings what others did.

```mermaid
sequenceDiagram
  participant P as Phone
  participant W as Worker
  participant L as Ledger
  P->>W: account, tag, ops, a cursor for each group
  W->>L: session, memberships
  W->>L: read what the ops are about
  Note over W: plan: decide each op, without any I/O
  W->>L: one batch: guards, then writes
  alt a guard refused
    W->>L: read again
    Note over W: plan again, once
    W->>L: one batch: guards, then writes
  end
  W->>L: ops above each cursor, one page
  W->>P: a result for each op, groups, ops, account, settings
```

1. **The phone sends** its queued ops, a cursor for each group it holds, and two things about itself: the `account` it believes to be signed in (null for a guest) and the `tag` of its device. The tag alone does not tell whose the ops are, because a guest who signs in keeps the device and its tag. So both must be those of the session; otherwise the ops are told to come back (409 `busy`), and the rest of the sync goes on. Every answer that can change who a phone is (a join, a sign-in, a sign-up, a recovery code, a passkey) carries `me`, the account and the tag, in the same shape as the answer to a sync. The phone stores it before anybody can type.
2. **The handler** (`src/handlers/sync.ts`) weighs the body before it checks it, since checking a huge one is itself too much work. It adds up what `syncWeight` says of each op, item lines times people, and what `syncNames` says: 20 for the op itself, the people on a bill (200, the most there can be, for an op on a stored bill), one for each item line, and one for each 32 bytes of text (the longest there can be for an undo or a restore). Above `SYNC_LIMITS.weight` or `SYNC_LIMITS.seats` the answer is 413 `too_heavy`. The phone fills its requests by the same two functions; one that counts otherwise sends less and less until it fits. This bounds what the ops bring, not what stands in their groups: 50 ops in 50 groups with 200 names and 20 currencies each still cost more, and only a count after the read can bound that.
3. **Read.** `readInput` (`src/write/read.ts`) loads in few queries what the ops are about: the head of each thing, a row or two for each op. How many queries it takes does not depend on how many ops there are. It reads nothing that grows with a group: not all its names, not the number of its guests, not what happened to a thing since.
4. **Plan.** `planOps` (`src/write/plan.ts`) decides each op in order and gives two things: a result for each op and one `WriteSet`, the list of rows to write. It does no I/O, so tests run it on plain objects. An op that was applied before gets its old answer again, so a phone that never heard the answer can simply send it again. The id alone never proves that: every member has the ids of all ops in the copy of the group and may send anything under them. So an op counts as sent again only when its kind and its revision fit too, and a change of a group or a name only when it has the same fields and values. An op under the id of another one is refused with `id_taken`, as far as the ops since its revision show it. No permission may hang on an id. The id of a new thing must be of nothing else in its group: not of a bill or a comment, whichever of the two it is, and not of the group itself. The id of a name has a form of its own, so it never meets another. When an op gets past every refusal that needs none of the large parts and then needs one, `planOps` says so in `wants`; `readMore` reads those parts and everything is planned again. So an op that is refused costs a few rows, however large or old its group is, and no plan is used that looked at a part which was not read.
5. **Commit.** `commitWrites` (`src/write/commit.ts`) turns the write set into one D1 batch. A batch lands whole or not at all.
6. **If a guard refused**, somebody else wrote in between. `applyOps` reads and plans once more. If that fails too, the ops that would have landed answer 409 `busy`, and the phone sends them again later.
7. **Pull.** `pullPage` (`src/sync/pull.ts`) reads the ops above the cursors, one page over all groups. `more: true` asks the phone to come again. A group for which the phone has no cursor, or one that is too far behind, is marked `boot`: the phone loads it with `GET /api/groups/:group/bootstrap`.
8. **The answer** also names the groups that are gone and why, and brings what changed in the account and in the settings. One sync says so for 50 groups at most, and for 10 once the device has read all the rows of its day. A group without an answer is asked for again in the next round.

A result is 200 for an op that is saved, or the reason why not: 404 `not_found` for a group the caller is not in, 403 `forbidden`, 409 `conflict` with the newer version of the thing, 422 `rejected` with a reason, 429 when a limit of the day is reached. A deleted group refuses with `group_deleted` before it looks at anything else, also an edit that landed earlier and is sent again after somebody changed the same thing. The pull then shows that it landed.

A phone never sends a refused op again by itself. It keeps the op, for the person to take back or, when the refusal can pass, to send again. `retry(store, id)` in `apps/web/src/lib/sync/outbox.ts` does the latter: the op waits again under the same id and at its old place in the queue. The refusals that can pass are listed there: a group was deleted, a limit of the group was reached, a job was running, a file was not ready, the thing was not there, the limit of the day was reached, or a name was unknown, as after the ledger was restored. `canPass(reason)` says it, and the button "Send again" is there for those alone.

When Cloudflare stops a request with a page of its own (500 or 503), the transport of the app asks again once, at once, but only on the three routes that use nothing up: the sign-in, the options of a passkey and the reset mail (`REPEATABLE` in `apps/web/src/lib/sync/transport.ts`). A new route under `/api/auth/` needs a decision in `transport.test.ts`, which knows them all.

The [simulator](testing.md#the-simulator) plays all of this with several phones, lost answers and writes at the same moment, and checks after every step that nothing is lost.

## The write guards

D1 has no transaction that reads, decides and then writes. So each batch starts with statements that check whether what the plan was made on is still true. They insert a 0 into the table `batch_guard`, whose `CHECK` refuses it, exactly when something changed. That error rolls the whole batch back. No guard ever leaves a row.

| Guard                                     | Refuses when                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `guardHeads`                              | A group got another op since it was read, is being erased, or was deleted                              |
| `guardRevs`                               | An entity has another revision                                                                         |
| `guardSeatRevs`                           | A seat has another revision                                                                            |
| `guardNewGroups`, `guardNewAccount`       | The id of a new group is that of an account, or the other way round                                    |
| `guardInvite`, `guardCode`, `guardDevice` | An invite or recovery code was used, or a device changed, in the meantime                              |
| `guardEventSeq`                           | An account got another event since it was read                                                         |
| `guardPurgeStart`                         | A group is not as the purge read it: changed, brought back, not over its days, or being erased already |
| `guardPurging`                            | A group is not marked for erasing                                                                      |
| `guardLease`                              | A job is no longer this run's (see below)                                                              |

`commitWrites` throws `unguarded_write` when a write set touches a group without a guard for its head. A unique key that exists already counts like a refused guard: read again, plan again.

## The frame of the app

[The app](app.md) explains the app as a whole: its layers, what it keeps on the phone, its updates, and how to add a screen. This section and the next ones hold the rules of single parts.

The root layout draws one component, `lib/ui/Frame.svelte`, around the screen of the route. It decides from the phase of the app (`lib/app/app.svelte.ts`) what shows:

- While the app starts: nothing, and after 400 ms a spinner. `/privacy` and `/help/safety` do not wait for it.
- After a sign-out (`ended`) and where the app cannot start (`broken`): a screen of its own.
- When nobody is signed in: the welcome screen in place of the tabs, of `/new` and of what lies below `/you`, except `/you/about`. Every other route shows as it is. A form into which somebody was typing when the session ended stays until it is left.

`viewOf` and `tabOf` in `lib/app/frame.ts` hold these rules. A new route that only a signed-in person can use goes into the lists there, and so does a new screen with the bar of the tabs, which also gives `Screen` the property `tabs`.

Above every screen stand at most two banners. `bannersFor` in `lib/app/banners.ts` is the list, the most important first, with the condition of each. To add one, give it a `kind` and a line in that list, its words in `lib/ui/Banners.svelte`, and a line in the test of the order. A browser spec finds a banner by `data-banner`, which is the same in every language.

What a banner says has to be true at that moment, so three rules hold in the list. Why nothing is sent (an update that is held up, a server at work) comes before what waits. "Connect to the internet" is said only without a network, or when the last round did not reach the server. The hint about the Home Screen shows only above the list of groups, and only when there is nothing else to say. In `Banners.svelte` the promise that something is kept stands only while the app can save, and "Send now" only while a tap would send: `App.nextTry` says until when a round has to wait, and after the outcome `refresh` no tap helps.

The list of groups (`lib/ui/GroupList.svelte`) says "No groups yet" only once the server has listed the groups of whoever is here. The phone keeps that as `listed` in the settings of the sync (`SyncMeta`): an answer to a sync sets it, a sign-in and a wipe take it back. On a phone with a cookie and an empty store the first answer also brings who is here and the names, and the app is `ready` from then on, while the round still loads one group after the other. The app itself starts only once the first screen is drawn (`+layout.svelte`), because Firefox can hold the page for a second and more at the first look into its storage.

### The texts of a screen

[Translations](translations.md) says how to add a text or a language.

The English texts come in two parts, so that a phone does not load the words of every screen before it shows the first one. `FIRST` in `apps/web/src/lib/i18n/catalog-plugin.ts` says which come at once: those of the frame, its banners, the welcome screen and the list of the groups. All the others come with `apps/web/src/lib/i18n/rest.ts`.

- **A new route** imports `lib/i18n/rest` in its `+page.svelte`. So does a file that something loads with `import()` and that shows a text of its own.
- **A new text on the first page** has its key, or its whole group, in `FIRST`.
- `npm run check:build` refuses a build in which a script names a text that does not load with it. For the first page and the error screen it asks for a key in `FIRST`, for any other route or file for the import. It also refuses a first page that loads a text it does not name, so that `FIRST` stays small.
- In a test that mounts a component every text is there. The dev server has the two parts, as the built app does: a route without the import shows the error screen there.
- **Offline** both parts are there: the service worker keeps every script. On a phone with an old page and no worker, a part that the server no longer has leads to the error screen, whose button loads the page again.

## Signing in

`/signin` shows `lib/ui/SignIn.svelte`, and `lib/auth/entrance.svelte.ts` decides what happens on it: a passkey, an email and a password, a recovery code, or a reset email. Every way in ends in `App.enter`, the one place that can change who is on this phone.

- **One try at a time.** While a request is on its way, whatever else could be tapped is turned off. An empty field sends nothing and is named. Enter in the email goes to the password while that is empty, as the key of the phone says (`goesNext` in `lib/app/page.ts`). A password and a recovery code leave their fields when they are sent, and when the page is hidden for good. After an answer that was lost the app holds the login, not the password, for four minutes, so that "Try again" can send the same request. It keeps no refresh token, and it forgets the login with the step, with a question that is put away, and with a hidden page. When the person leaves instead, one round of the sync finds out who is here.
- **What would be lost is asked first.** A guest whose session has ended may have left changes on the phone, which only the link of their group can still send. The screen says how many there are and from which day, and no name, because whoever signs in may be somebody else. They are deleted only when the sign-in has worked, and only those that the question counted. For a guest who is still in a group one round runs first; what is left after it leads to a question of its own. Until a question is settled, what goes wrong is said in its sheet, which covers the screen. A page that was hidden asks again, though somebody had agreed.
- **Each step has its own entry in the history.** The route gives `SignIn` its `steps`: a reset email, a recovery code or a login without an account puts `signin` into `page.state`, so the phone's Back leads to the other ways and not out of the screen. The step for a login without an account gets its entry when the answer comes, and loses it when the login is removed; nothing leads forward to it, because the login is forgotten with it. Once somebody is in, that entry goes first and then `/signin` is replaced. Without `steps`, as on another screen, the steps work and the history stays as it is.
- **Nobody learns who has an account.** A wrong password, an unknown email and an account that was turned off at the sign-in service give the same text, and so does every request for a reset email.
- **Afterwards** the screen says what there is to say (a used recovery code, codes that the person may not have) and offers a passkey when the device can keep one. Then the app goes to where the person came from, and the way back does not lead to `/signin` again. A link that was open, such as an invite, is forgotten then, unless the way leads back to its own screen.
- **A late answer takes nothing from the next person.** The answer to a sign-out, and `401 device_revoked`, tell the browser to delete the cookie and all that the app stores (`Clear-Site-Data`), and a browser obeys that whenever the answer arrives. So every page ends its requests that are under way as soon as it hears that the session is over (`drop` in `lib/app/ask.ts`). Those that need no session go on, because one of them may be letting the next person in: a new route without a session goes into `OPEN` there. A page that stood still may also hear `device_revoked` when another tab has finished the sign-out long ago. The word between the tabs (`lib/app/channel.ts`) names the marker that the wipe ran under: when that is not the marker of its own wipe, the page ends and leaves the phone alone.

A new way in belongs into `Entrance` as one more call of `attempt`, with what it sends going through `wayIn()`: that asks once more, right before the request leaves, whether something would be lost that nobody was asked about. `PasskeyOffer.svelte` and `KeptQuestion.svelte` need nothing of this screen, so another one that lets people in can use them.

## Making an account

`/i/<id>` shows `lib/ui/Invite.svelte`, and `lib/auth/registration.svelte.ts` decides what happens on it. `POST /api/invites/check` says what the invite is worth; then the person makes a passkey, or types an email and a password (`lib/auth/signup.ts`) and confirms the email. The owner's link takes a passkey only. The secret of the link is in `opened` (`lib/app/links.ts`) until the screen is done with it, and never in the address.

- **The recovery codes are shown once.** The server keeps only hashes of them. `Registration` holds the page with `hold('codes')` and takes the lock `CODES_LOCK` right before the one request that makes the account, and lets go of both when the person taps "Done", or when nothing was made. As long as the page is held it loads no new version, `viewOf` keeps the screen even when the phone is signed out from elsewhere, and `guardCodes` asks before any way that leads from it. The codes are on no disk of ours: "Copy", the file and the paper are the person's own.
- **When nobody saw them.** Before the request the phone writes a note into `settings.codesUnseen`; "Done" takes it back. After an answer that was lost, or a page that was closed, the next sign-in or the next start (`lib/auth/unseen.svelte.ts`) says that the person may not have their codes, until they put it away. A session can arrive without its answer. The screen "Sign in to go on" therefore asks at once who is here, since nothing is sent again from it. Then the round that finds an account on a phone that had none writes it into the note (`claimCodes`), and the frame says it at once. `settings.codesAsked` keeps that honest: it names the one sign-up that is open, is empty when another request could have brought somebody too, and is cleared as soon as it is known who is here. A tab that starts while another one shows the codes waits for the lock first.
- **A sign-up waits in the phone.** With a password it goes on after the page was closed: `SignupStore` keeps the invite, the name and the email, never the password or a token, for as long as an invite lives. The banner "Finish signing up" leads back to it, and there "Cancel the sign-up" removes it. It goes on only at the address of its own invite, so nobody who opens another one sees whose it is. It is deleted when the sign-up is done or given up, and as soon as somebody comes in, by whatever way, also when the answer that let them in was lost.
- **What a guest left** is asked about as on the sign-in screen, before the prompt for the passkey and before anything goes to the sign-in service. The yes is only in memory, so a sign-up that goes on later asks again. A guest who is still in a group is asked nothing: a new account has no name in any group, so the phone keeps its places.
- **One way in.** Until there is an email or a `passkey.added` event on the phone, the screen You says that only this passkey opens the account. The server gives the phone no list of passkeys, so these two are all that it can go by.

## What the fixed pages say

`/privacy` and `/help/safety` (`lib/ui/Privacy.svelte`, `Safety.svelte`) say only what the app does today. Whoever changes what is stored, who gets something, or what somebody can do about another person changes the sentence in the same step, together with `inventory.json`. The two keys of `localStorage` are named there, so a third one is a new sentence too, and a line in `OURS` of `lib/app/diagnostics.ts`. The page also says for how many days things are kept: 28 for a backup on GitHub (`retention-days` in `.github/workflows/backup.yml`), 35 for one on the owner's computer (`KEEP` in `scripts/backup-prune.mjs`), and 400 for the history of an account (`HISTORY_MS` in `apps/worker/src/jobs/sweep-simple.ts`). A test holds these numbers to `inventory.json`; whoever changes one there changes the sentence too.

The diagnostics on the screen About exist in test builds only. `__PK_DIAG__` takes them out of a build for people, and `npm run check:build` fails when one holds the class `pk-diagnostics`. Somebody may paste their lines into a public issue, so they never hold a name, an address or an id: what is stored under a name that is not in `OURS` shows as `hidden`.

## The screens of a group

`watchGroup` in `lib/groups/watch.svelte.ts` follows one group for a screen. It says whether to wait, to show the group, or to say that the phone does not have it, and it ends every "Loading": when something is missing it asks for one round more. That one comes at once, or when the wait is over that the last round left behind: two seconds, and up to minutes while the server fails. If it brings no answer, `Triggers` makes it again by itself, as it does for every change that was not sent: after 2.5 to 7.5 seconds at first, and then less and less often: up to every few minutes while the server takes nothing, and every 30 seconds at the least when nothing comes back at all, because then only the network may be bad. Until then the screen says that the group could not be loaded yet. That the phone does not have a group is said only after an answer of the server (`app.heard`), or when there is no network to ask it. All that a screen shows comes from `readGroup` in `lib/groups/view.ts`, read in one transaction.

- **Offline:** a new group and a new person go into the queue with `App.create`, and the screen marks them until the server has them. Everything in the settings needs the server, and goes through `App.change`.
- **A change of the settings is made on what the person saw.** `groupBase(view)` takes the revision and the epoch from one view, when the field is filled or the question is asked. Never take them from `view.member`, which moves before the rows do. A newer state is taken over only while nothing is typed, or after the person was told of it.
- **What is typed is never taken away.** The fields stay on while a change is on its way, so an answer may only replace the text that was sent. "Saved." is said only while the field holds what was saved.
- **The focus never gets lost.** A button that goes away with what it did leaves it nowhere, and a screen reader starts from the top. Call `keepFocus()` of `lib/app/page.ts` after such a change: it leads to the heading of the screen. `Sheet` does so itself when the button that opened it is gone.
- **Every refusal has a sentence.** `refusalKey` and `goneKey` are complete tables, so a new reason does not compile until it has one.
- **Names of people** are shown by `Name`, `Tile` or `Msg` with `{ raw }`. A title that is a name says so with the property `raw` of `Screen` and `Sheet`.

## Joining by a link

`POST /api/join/peek` shows what is behind a link, and `POST /api/join` takes a place there (`src/handlers/join.ts`). Both may be asked without a session, so the only limits on a stranger who has a link are the pre-filter, 30 requests a minute for an address, and what a request costs. That is why neither reads more than it must:

- `openLink` comes first and compares the secret in every request. Only what it opened is looked at further.
- A join reads the name it asks for, the one its phone has and the one its account has. It reads all names only to add a new one, because they count against the 200 of a group.
- The phone makes the id of a new name (`newSeat: { id, name }`), as it does for everything it adds. A phone without a session whose answer was lost sends the join again, and nothing ties the two together but that id: when the group has a name with it, the join goes on as if that name had been picked. It is a new device each time, but one name.
- All names of a group, for a peek and for a new name, are kept in the memory of the isolate for 30 seconds, of 100 groups at most (`src/write/names.ts`). They are kept under the group's `head_seq`, `link_epoch` and `epoch` from the row that `openLink` just read, so a claimed name, a reset link or a deleted group shows at once. Names whose time is over leave the memory with the next look at any group, those of an erased group too. **A write that changes a name must move `head_seq`**, as every op does.

The lines with `full` in `BUDGETS` say what each costs in a group with as many names as one may have.

### On the phone

`OpenedGroup` decides what `/g/[id]` shows: the group to whoever is in it, the screen for joining (`Join`) to whoever opened a link and is not, and `GroupGone` to everybody else. What stands behind the screen for joining is `Joining` in `lib/groups/join.svelte.ts`: one request at a time, one question at a time.

- **The secret of a link** is taken out of the address before the router starts and lives in `opened`, in memory. It goes when the server has said that the person is in, by the answer to the join or by a round (what the phone has of the group proves nothing: the session may be over), when the link turns out to be dead, and when they leave for any screen but `/signin`, `/privacy` and `/help/safety`, from which they come back (`Leave.arrived`). It is in the bodies of the two requests, and on a screen only inside `MaskedLink`, after a tap and for a minute.
- **Nothing is sent before the person knows what they lose.** What a guest made here and never sent belongs to the name it was made under. Another name asks first, and only the ids that the question was about go to `App.enter`, which deletes them once the join has worked. The queue is read once more before the request, and more changes than were asked about ask again.
- **A lost answer** offers the same request again, with the same id for a new name. When the screen is left instead, `App.askWho` has the server say who is here.
- **A group that was put away** comes back only by the question that says so. If it was put away while somebody looked at it, the server answers `conflict`, and the question is asked anew in a sheet of its own.
- **Another link** is made with `link.set`, by anybody in the group. It ends no place in it, and the screen says so. While nobody can say whether a change of the link was made, `ShareGroup` gives no link away.

## Reset emails

`POST /api/auth/reset` must not tell anybody whether an address has an account here. It answers after one question to the database, the same for every address, and does the rest behind the answer (`requestReset` in `src/handlers/auth.ts`). Three daily limits apply:

- 3 for each address. Past them the answer stays the same and no email goes out.
- 50 for all addresses that belong to an account (`CAP_RESET_DAY`; 10 on staging). Once they are used up, everybody gets 429 `reset_busy`, whatever the address.
- Four times as many, 200, for all other addresses together. Past them the answer stays the same, Google is not asked and nothing is written. They are counted apart, so that made-up addresses use up nobody's email.

The log shows the number of queries of each request, so every path takes the same number. A test holds that.

## Jobs

The cron trigger calls the Worker once a minute. `src/jobs/dispatcher.ts` adds the jobs that the clock asks for, leases up to eight that are due for two minutes, at most one heavy one among them, and does as many as its budget of queries and written rows covers. The rest goes back. The table `jobs` is the queue: a row holds a kind, a due time and what the job must remember.

| Job                | When                        | What it does                                                                             |
| ------------------ | --------------------------- | ---------------------------------------------------------------------------------------- |
| `alert`            | An account's security event | Tells the other devices of the account by push                                           |
| `owner_alert`      | A limit or a failure        | Tells the owner by push, once a day for each thing                                       |
| `analytics:hourly` | Every hour                  | Raises the Worker's own counts to Cloudflare's numbers                                   |
| `sweep:alerts`     | Every hour                  | Compares the counts of the day with the limits                                           |
| `sweep:counters`   | Every hour                  | Deletes counters that ran out                                                            |
| `sweep:devices`    | Every day                   | Deletes old sessions                                                                     |
| `sweep:invites`    | Every day                   | Deletes old invites                                                                      |
| `sweep:retention`  | Every day                   | Deletes account history and daily counts after 400 days, and queues purges that got lost |
| `sweep:dormant`    | Every Sunday                | Deletes groups that nobody used for a year; their link brings them back for 90 days      |
| `sweep:refold`     | Every Sunday                | Folds a few groups anew and tells the owner when a balance is not what the ops say       |
| `purge_group`      | 90 days after a deletion    | Erases a group, one step a run                                                           |

Jobs of the clock start 5 minutes past the hour, in UTC. A job stores its writes and its own end in one batch behind `guardLease`, so a run that took too long changes nothing. After a failure it waits 1 minute, then 5, 30 and 120; the fifth failure in a row ends it and tells the owner.

The owner is told when a count of the day passes its limit (`src/jobs/thresholds.ts`), such as `d1_rows_read` at 2,500,000, half of the rows that the free plan lets the database read in a day. One group link that got into the wrong hands is worth up to 1,500,000 rows read a day, 50,000 for each of the 30 places that can be taken through it: find out [which group it is, and have its link reset](operations/deploy.md#too-many-rows-read).

## How to add a route

1. Describe its body in `packages/engine/src/api/` with a schema, and export it from `packages/engine/src/index.ts`. The app will use the same schema.
2. Write the handler in `apps/worker/src/handlers/`. It gets `ctx` and the checked input. It refuses with `fail('<code>')`; a new code goes into `packages/engine/src/api/codes.ts`. Never answer 401 `signed_out` to a session that lives: on that code a phone deletes its copies of the groups. What such a session may not do is 403 `forbidden`, as for a guest without a place in any group who asks for push messages. New statements go into `packages/db/src/statements.ts`, each with its expected plan in `packages/db/test/`.
3. Add it to `ROUTES` in `apps/worker/src/routes.ts`: the method, the path, `auth`, the cap and type of the body, and the `limits` its handler takes. A route with `auth: 'none'` needs a `prefilter`, or anybody can have it called without end; `test/pipeline/order.test.ts` lists them all, and only `GET /api/health` has none. `auth: 'member'` needs `/:group` in the path, and then `ctx.member` is the caller's place in it.
4. Add at least one line to `BUDGETS` in `apps/worker/src/budgets.ts`, `"<METHOD> <path>#<scenario>"`, and a test that measures it. `apps/worker/test/routes/table.test.ts` fails for a route without one.
5. Write its tests in `apps/worker/test/routes/`. `call()` in `apps/worker/test/helpers/request.ts` sends a request through the whole Worker.
6. Add its row to the authorization matrix (below).

## How to add an op kind

1. In the engine, add the kind to `OP_KINDS` and `KIND_ENTITY` in `src/schemas/op.ts`, the shape of its state in `src/schemas/states.ts`, its checks in `src/schemas/validate.ts`, and what it does to balances in `src/fold/`. Then add it to `SUPPORTED_KINDS`.
2. If phones may send it, add it to `PHONE_KINDS` and `PhoneOp` in `src/api/sync.ts`, with its schema and its weight; one that reads a stored bill, or brings a list of names or a new text, also goes into `syncNames` (`src/weight.ts`). A kind that only the Worker writes stays out, and a phone that sends it gets 422 `kind_not_supported`.
3. In the Worker, add its case to `planOne` in `src/write/plan.ts`, and say in `limitOf` which limit it counts against. The compiler names the first when it is missing.
4. Old phones and old rows live on. Never change what a stored op means: a new shape gets a new version and an upcaster (see [testing](testing.md)).
5. Say in `told` of `apps/web/src/lib/activity/feed.ts` what the screen Activity shows for it, with a text in `en.json`, and add it to `feed.test.ts`. Nothing reminds you: until then the screen says only that something changed in the group.
6. Test the plan on plain objects as `apps/worker/test/routes/plan-edits.test.ts` does, the whole way as `sync.test.ts` does, and what the kind does to money by golden cases. Add its row to the matrix.

## How to add a job

1. Write a `JobDef` (`src/jobs/types.ts`) in `src/jobs/`. `run` returns its result (`done`, `again` at a time, `retry`, or `final`) and its writes; it does not store them itself. `worst` is the most that one run costs; the dispatcher starts a job only while its budget covers that. `apps/worker/test/dispatcher/budget.test.ts` fails when not even a fresh run covers it.
2. Split long work into steps: do some, store where you are in `payload`, and return `again`. A step that runs twice must do no harm.
3. Add it to `JOBS` in `src/jobs/registry.ts`. One that the clock starts also goes into a list of `src/jobs/seed.ts`; any other is inserted by the write that causes it, in the same batch.
4. If it can wait on a day with many writes, set `pausable`. A heavy kind (`heavy: true`), of which a run takes only one, is in `HEAVY_KINDS` in `packages/db/src/statements.ts`. The same list is written out in `leaseJobs`, in `noteRun` and in the indexes `jobs_heavy` and `jobs_light`, because SQLite uses an index with a condition only for the very same words. `heavy-schema.test.ts` fails when one of them differs. A new heavy kind so needs new indexes, in a migration.
5. Test it in `apps/worker/test/dispatcher/`, also with a second run that takes over in the middle.

## How to add a row to the authorization matrix

The matrix sends every route as every kind of person, from nobody at all to a removed member and the owner, and compares the answers with a table. It lives in `apps/worker/test/authz/`.

1. Say which level the route must have, in a new `.json` file under `apps/worker/test/authz/rows/levels/`: its `method`, `path` and `level`, and in `lands` what it must write. Take the level from the rules, not from the route: the test fails when the two differ. It gives the expected answers for all actors, so a route whose answers are exactly those needs no row of its own, only the request to send, in `requests.ts`.
2. Anything else is a row in a `.json` file under `apps/worker/test/authz/rows/`: the route, a `case` in words, and who gets which answer, about their own group (`own`) and about one of others (`other`). `as` names the level it starts from. An answer is `ok`, a status with a code such as `404 not_found`, or `result 404 not_found` for an op inside a sync that itself answers 200. A request that writes says in `lands` which tables or columns must change.
3. A new op kind needs a row for `POST /api/sync`.
4. `completeness.test.ts` fails for a route, an op kind or a daily limit that is missing, and for a row whose route is gone. [Testing](testing.md#the-authorization-matrix) says what is checked for each row.

A row that was released changes only with a dated entry in the amendments file, as a golden case does.
