# Translations

Every word that a person sees in the app comes from one file for each language, `apps/web/src/lib/i18n/messages/<language>.json`. So far there is English, `en.json`. This page says how to add a text, how to see that it works in other languages, and how to add one. Paths that begin with `lib/` are in `apps/web/src`.

## Adding a text

1. **Add the key to `lib/i18n/messages/en.json`**, at its place in the alphabet:

   ```json
   "you.example": {
     "message": "You have {n, plural, one {# group} other {# groups}}.",
     "note": "A sentence on the screen You. n is the number of groups on this phone."
   },
   ```

   A key is a group and a name, with a dot in between. The group is mostly the screen.

2. **Write the note.** It is for a translator who has only this file and does not see the screen. Say where the text stands, and what each argument is. A note of fewer than 10 characters is refused.

3. **Use it.** In the page itself, use the component `Msg`. For a label, a title or whatever else has to be a string, use the function `t`:

   ```svelte
   <p><Msg key="you.example" args={{ n: groups.length }} /></p>
   <Screen title={t('tab.you')}>
   ```

   `t` comes from `lib/i18n/index.svelte.ts` and `Msg` from `lib/ui/Msg.svelte`. Call `t` where the text is shown, or in a `$derived`, so that it changes with the language.

4. **On a new route**, import `lib/i18n/rest` in its `+page.svelte`. A text on the first page goes into `FIRST` in `lib/i18n/catalog-plugin.ts` instead. [The texts of a screen](architecture.md#the-texts-of-a-screen) says why there are two parts.

5. **Run the check:**

   ```bash
   npm run check:i18n
   ```

   It refuses, among others, a key that nothing uses, a key that does not exist, other arguments than the text takes, a text that is written straight into the code, keys that are not sorted, and a dash that is longer than a hyphen. Each line says where and why.

6. **Look at it in the made-up language**, as the next part says.

## The made-up language

`en-XA` is English with accents, in brackets, and about a third longer. On a screen in `en-XA` you see at once a text that never went through the translation (it looks normal), one that is cut off (its last bracket is missing), and a sentence that was put together from pieces (it has several pairs of brackets).

Run the app with `npm run dev` ([how](getting-started.md#run-it-on-your-computer)), sign in, open "You" and choose "English (Pseudo-Accents)" under "Language". That is the name that browsers have for `en-XA`. You can choose a language only where there is more than one: in the dev server and in test builds, but not in a build for production. A browser that asks for `en-XA` as its language gets it too, also where nobody is signed in.

The [sweep](testing.md#the-sweep-of-the-screens) does the same with every screen. It fails when a text is in plain English there or does not fit, and leaves pictures that end in `.en-XA.png`.

## What a message can hold

Messages are in ICU syntax, of which these parts work:

| Part                                                            | For                                                                                                             |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `{name}`                                                        | An argument: a text or a whole number                                                                           |
| `{n, plural, one {# change} other {# changes}}`                 | A number. `#` stands for it. The branches are those that the language has, and `=0` and the like for one number |
| `{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}` | A place in an order                                                                                             |
| `{who, select, you {You paid} other {They paid}}`               | A choice between words that the code names                                                                      |

- **Never build a sentence from pieces.** Other languages have another order. Write one message for the whole sentence, with a `select` or a `plural` in it.
- **What a person typed goes in as `{ raw: name }`**, such as `args={{ name: { raw: seat.name } }}`. A name can run from right to left, and this keeps it from turning the words around it. A name that stands alone is shown with the component `Name`.
- **Amounts and dates are written by `lib/i18n/intl.ts`** (`formatMoney`, `formatDay`, `formatDayOf`, `formatWhen`) and go in as text. They follow the region of the phone, so give them `i18n.region`. The message itself takes no number or date format.
- **No tags in a message.** For a word in bold, or a link, use two messages or a row of its own.
- **A key that is worked out**, or one from a table, cannot be checked. Write a line above it that says who does: `// i18n-lint key: <reason>`. For a text that nobody reads, such as the name of a kind, it is `// i18n-lint words: <reason>`. In the markup of a component the line is a comment of HTML: `<!-- i18n-lint key: <reason> -->`. A table whose type says that it holds a `MessageKey` needs the line only for texts with arguments; a line that nothing needs is refused.

## Adding a language

Nobody has added a real one yet. These are the places that have to know it, here for German:

1. Copy `en.json` to `lib/i18n/messages/de.json` and translate each `message`. The keys and the arguments stay the same, and each entry keeps its note. A language that has more forms of the plural than English gets all of them.
2. Add `'de'` to the type `Locale` in `lib/i18n/locale.ts`.
3. Add it to `LOADERS` in `lib/i18n/index.svelte.ts`, beside the made-up one, which only some builds have. It is loaded only on phones that use it:

   ```ts
   {
     de: () => import('virtual:catalog/de'),
     ...(__PK_PSEUDO__ ? { 'en-XA': () => import('virtual:catalog/en-XA') } : {}),
   }
   ```

4. Add it to `LANGUAGES` in `apps/web/test/node/i18n/languages.ts`, before the made-up one. Four tests hold the app to that list, so that no language comes or goes unseen.
5. Run `npm run typecheck`, `npm run check:i18n`, `npm run build` and the tests.

The notices of the service worker, and the page for phones that are too old, take the new language from the file by themselves. The choice under "You" appears as soon as there are two.
