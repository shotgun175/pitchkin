import { balancesOf, foldOps, type OpRecord } from '@pitchkin/engine';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { GroupScript, scriptArb } from '../src/script';

const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
const E1 = '0199f2a0-0000-7000-8000-000000000001';

describe('GroupScript (spec 12.11)', () => {
  it('numbers ops without gaps and chains each entity by rev and prev_seq', () => {
    const script = new GroupScript(GROUP);
    script.createGroup();
    script.addSeat('s000000001', 'Ana');
    script.putBill(E1, {
      tot: 500,
      split: { m: 'equal', in: { seats: ['s000000001'] } },
      pay: [{ s: 's000000001', a: 500 }],
    });
    const edit = script.putBill(E1, {
      tot: 700,
      split: { m: 'equal', in: { seats: ['s000000001'] } },
      pay: [{ s: 's000000001', a: 700 }],
    });
    expect(script.ops.map((op) => op.seq)).toEqual([1, 2, 3, 4]);
    expect([edit.rev, edit.prev_seq, edit.delta]).toEqual([2, 3, {}]);
    expect(script.ops[0]?.delta).toBeNull();
  });

  it('undoes heads, and declines what cannot be undone', () => {
    const script = new GroupScript(GROUP);
    script.createGroup();
    script.addSeat('s000000001', 'Ana');
    expect(script.undoHead('s000000001')).toBeUndefined();
    expect(script.undoHead(GROUP)).toBeUndefined();
    expect(script.undoHead(E1)).toBeUndefined();
    script.putBill(E1, {
      tot: 500,
      split: { m: 'equal', in: { seats: ['s000000001'] } },
      pay: [{ s: 's000000001', a: 500 }],
    });
    expect(script.undoHead(E1)?.state).toEqual({ del: 1 });
    expect(script.undoHead(E1)?.undoes_seq).toBe(4);
  });

  it('rewrites redacted ops in place, as the server does, and lists their seqs', () => {
    const script = new GroupScript(GROUP);
    script.createGroup();
    script.addSeat('s000000001', 'Ana');
    script.renameSeat('s000000001', 'Ana Lopez');
    const event = script.redact({ id: 's000000001', kind: 'seat' }, { name: 'Former member' });
    expect(event.state).toEqual({
      e: 's000000001',
      ek: 'seat',
      seqs: [2, 3],
      set: { name: 'Former member' },
    });
    expect(script.ops.slice(1, 3).map((op) => [op.state['name'], op.redacted_at !== null])).toEqual(
      [
        ['Former member', true],
        ['Former member', true],
      ],
    );
    expect((script.head('s000000001') as OpRecord).state['name']).toBe('Former member');
    expect(() => script.redact({ id: E1, kind: 'expense' }, { d: 'x' })).toThrow(
      'nothing to redact',
    );
  });

  it('makes scripts whose folds stay zero-sum', () => {
    for (const script of fc.sample(scriptArb, { numRuns: 100, seed: 1 })) {
      const fold = foldOps(script.groupId, script.ops);
      for (const seats of Object.values(balancesOf(fold)))
        expect(Object.values(seats).reduce((a, b) => a + b, 0)).toBe(0);
    }
  });
});
