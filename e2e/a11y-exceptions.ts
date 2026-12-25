/** A rule of axe that a screen does not keep, and why. */
export type A11yException = {
  /** The id of the screen in screens.ts. */
  screen: string;
  /** The id of the rule, as axe names it. */
  rule: string;
  reason: string;
  /** The day it was added, as 2027-01-31. */
  added: string;
};

/** What the sweep lets pass. Keep it empty: mend the screen instead. */
export const A11Y_EXCEPTIONS: readonly A11yException[] = [];

/** Elements whose contrast axe cannot tell, and the test that holds it instead. */
export const UNSURE: readonly { selector: string; reason: string }[] = [
  {
    selector: '.tile',
    reason: 'the letter stands on a gradient; tokens.test.ts holds its colors',
  },
];
