// The golden cases (spec 12.3): hand-computed from Pitchkin's own rule, never pasted from the
// engine. A case a release already contains changes only with an entry in ../amendments.json
// (scripts/append-only.mjs checks it); a new case gets a file of its own and a line here.
import deleteThenRestore from './delete-then-restore.json';
import dinarRotation from './dinar-rotation.json';
import equalHundredDollars from './equal-hundred-dollars.json';
import equalOverSome from './equal-over-some.json';
import equalTenDollarsFirstId from './equal-ten-dollars-first-id.json';
import equalTenDollarsSecondId from './equal-ten-dollars-second-id.json';
import oneCentThreeWays from './one-cent-three-ways.json';
import remainderThenRotation from './remainder-then-rotation.json';
import severalPayers from './several-payers.json';
import sharesOneAndAHalf from './shares-one-and-a-half.json';
import sharesTenDollarsOneCent from './shares-ten-dollars-one-cent.json';
import sharesTwoOneZero from './shares-two-one-zero.json';
import twoCurrenciesApart from './two-currencies-apart.json';
import undoThenRedo from './undo-then-redo.json';
import yenRotation from './yen-rotation.json';

/** One step of a case: put a bill, delete it, or undo its head. */
export type GoldenStep = {
  readonly do: string;
  readonly bill: string;
  readonly cur?: string;
  readonly tot?: number;
  readonly split?: unknown;
  readonly pay?: readonly { readonly s: string; readonly a: number }[];
};

/** A golden case: its feature id, the hand arithmetic, the seats, the steps and what must come out. */
export type GoldenCase = {
  readonly feature: string;
  readonly why: string;
  readonly seats: readonly string[];
  readonly steps: readonly GoldenStep[];
  readonly owed: unknown;
  readonly effects: unknown;
  readonly balances: unknown;
};

/** Every case by name. golden.test.ts plays them; scripts/test/engine-fixtures.test.ts checks their structure. */
export const GOLDEN_CASES: Readonly<Record<string, unknown>> = {
  'equal-ten-dollars-first-id': equalTenDollarsFirstId,
  'equal-ten-dollars-second-id': equalTenDollarsSecondId,
  'equal-hundred-dollars': equalHundredDollars,
  'shares-ten-dollars-one-cent': sharesTenDollarsOneCent,
  'equal-over-some': equalOverSome,
  'shares-two-one-zero': sharesTwoOneZero,
  'shares-one-and-a-half': sharesOneAndAHalf,
  'several-payers': severalPayers,
  'yen-rotation': yenRotation,
  'dinar-rotation': dinarRotation,
  'one-cent-three-ways': oneCentThreeWays,
  'remainder-then-rotation': remainderThenRotation,
  'two-currencies-apart': twoCurrenciesApart,
  'delete-then-restore': deleteThenRestore,
  'undo-then-redo': undoThenRedo,
};
