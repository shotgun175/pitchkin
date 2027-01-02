import { GroupScript } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { redactOp } from '../../src/fold/history';
import type { OpRecord } from '../../src/schemas/op';
import type { RedactState } from '../../src/schemas/states';

const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
const S1 = 's000000001';

/** A rename at seq 3 as the Worker stores it: the whole state, and the patch the phone sent. */
function rename(patch: Record<string, unknown> | null): OpRecord {
  const script = new GroupScript(GROUP);
  script.createGroup();
  script.addSeat(S1, 'Ana');
  const state = { name: 'Priya', st: 'active', hh: 'Maple Street' };
  return { ...script.renameSeat(S1, 'Priya'), state, patch };
}

const REDACTION: RedactState = { e: S1, ek: 'seat', seqs: [2, 3], set: { name: 'Former member' } };

describe('redactOp', () => {
  it('rewrites the name in the state and in the patch, and leaves the op it was given alone', () => {
    const op = rename({ name: 'Priya' });
    const redacted = redactOp(op, REDACTION);
    expect(JSON.stringify(redacted)).not.toContain('Priya');
    expect(redacted).toEqual({
      ...op,
      state: { ...op.state, name: 'Former member' },
      patch: { name: 'Former member' },
    });
    expect(op.patch).toEqual({ name: 'Priya' });
    expect(op.state['name']).toBe('Priya');
  });

  it('keeps a null patch null', () => {
    expect(redactOp(rename(null), REDACTION)).toMatchObject({
      state: { name: 'Former member' },
      patch: null,
    });
  });

  it('adds no key to a patch without the redacted one', () => {
    expect(redactOp(rename({ hh: 'Maple Street' }), REDACTION).patch).toEqual({
      hh: 'Maple Street',
    });
    const both: RedactState = { ...REDACTION, unset: ['hh'] };
    expect(redactOp(rename({ name: 'Priya' }), both).patch).toEqual({ name: 'Former member' });
  });

  it('takes a removed key out of the state and leaves it null in a patch that held it', () => {
    const forget: RedactState = { e: S1, ek: 'seat', seqs: [3], unset: ['hh'] };
    const redacted = redactOp(rename({ hh: 'Maple Street' }), forget);
    expect(redacted.state).toEqual({ name: 'Priya', st: 'active' });
    expect(redacted.patch).toEqual({ hh: null });
  });

  it('leaves a field that the patch removed removed', () => {
    const notes: RedactState = { ...REDACTION, set: { notes: '(erased)' } };
    expect(redactOp(rename({ notes: null }), notes).patch).toEqual({ notes: null });
  });

  it('gives back an op it does not list as it is', () => {
    const op = rename({ name: 'Priya' });
    expect(redactOp(op, { ...REDACTION, seqs: [2, 4] })).toBe(op);
    expect(redactOp(op, { ...REDACTION, e: 's000000002' })).toBe(op);
    expect(redactOp(op, { ...REDACTION, ek: 'comment' })).toBe(op);
  });
});
