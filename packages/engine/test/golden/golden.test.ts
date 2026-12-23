import { GroupScript, parity } from '@pitchkin/testkit';
import { describe, expect } from 'vitest';
import { expenseEffect } from '../../src/fold/effects';
import { balancesOf, foldOps } from '../../src/fold/fold';
import type { ExpenseState, Split } from '../../src/schemas/expense';
import { GOLDEN_CASES, type GoldenCase } from './cases/index';

const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';

/** Plays a case's steps in a fresh group and folds the ops, as a phone would, then reads what a person sees. */
function play(golden: GoldenCase): { owed: unknown; effects: unknown; balances: unknown } {
  const script = new GroupScript(GROUP);
  script.createGroup();
  golden.seats.forEach((seat, index) => script.addSeat(seat, `Person ${index + 1}`));
  for (const step of golden.steps) {
    if (step.do === 'put') {
      script.putBill(step.bill, {
        tot: step.tot as number,
        split: step.split as Split,
        pay: step.pay ?? [],
        cur: step.cur as string,
      });
    } else if (step.do === 'delete') {
      script.deleteBill(step.bill);
    } else {
      script.undoHead(step.bill);
    }
  }
  const fold = foldOps(GROUP, script.ops);
  const live = [...fold.entities].filter(([, head]) => !head.deleted);
  return {
    owed: Object.fromEntries(live.map(([id, head]) => [id, (head.state as ExpenseState).owed])),
    effects: Object.fromEntries(
      live.map(([id, head]) => [id, expenseEffect(head.state as ExpenseState)]),
    ),
    balances: balancesOf(fold),
  };
}

describe('golden cases (spec 12.3)', () => {
  for (const [name, value] of Object.entries(GOLDEN_CASES)) {
    const golden = value as GoldenCase;
    parity(golden.feature, name, () => {
      expect(play(golden)).toEqual({
        owed: golden.owed,
        effects: golden.effects,
        balances: golden.balances,
      });
    });
  }
});
