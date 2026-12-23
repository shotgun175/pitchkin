## Summary

<!-- What changed and why, in plain words. -->

## Linked issue

Closes #

## How it was tested

- Static (types, lints, repository checks):
- Engine:
- Worker:
- Sync simulation:
- Components and local storage:
- End to end:
- By hand:

## Phone proof

<!-- UI changes only. Link the phone-screens artifact of this pull request's latest run and list the screens checked. -->

- Phone-screens artifact:
- Screens checked, light and dark:

## Accessibility by hand

<!-- UI changes only. -->

| Check                                                         | Result | Device and OS |
| ------------------------------------------------------------- | ------ | ------------- |
| VoiceOver through the changed flows                           |        |               |
| Larger Text at the largest size, and Safari text zoom at 200% |        |               |
| Landscape                                                     |        |               |
| Focus not hidden by the tab bar                               |        |               |
| A tap alternative for every drag                              |        |               |

## Checklist

- [ ] An issue came first, and the change stays inside what the issue agreed.
- [ ] Tests sit at the lowest layer that proves the behavior; no `test.only`, no unexplained skip, no new flaky test.
- [ ] `ci-ok` is green. CodeQL will also scan every pull request once it is turned on.
- [ ] UI changes: light and dark screenshots of every new or changed screen on the phone profile (390 by 664, device scale 3), in en and en-XA, with `scrollWidth` equal to `innerWidth`.
- [ ] Accessibility: axe is clean in both color schemes; the 44 px, 200% text, text spacing, reflow and reduced motion checks pass; the hand checks above are filled in.
- [ ] Every UI string goes through the translation layer, and new keys have a translator note.
- [ ] Docs: the README and the handbook are updated, and every new command, variable or secret is documented by name only.
- [ ] Performance: route and size budgets are met, and budgets were updated from measurements when routes changed.
- [ ] Hygiene: no em or en dashes, no tool or AI attribution, no Splitwise code, strings, assets or screenshots, no real personal data, licenses in their tier, migrations expand-only.
- [ ] Every commit is signed off (DCO).
- [ ] If hono, jose, `@simplewebauthn/server`, `@block65/webcrypto-web-push`, valibot or `compatibility_date` changed: the staging CPU probe is rerun before the next production tag.
- [ ] If you have read AGPL source related to this change, you say so here so the reviewer can compare.
