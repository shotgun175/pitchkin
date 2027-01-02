import type { PhoneOp } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { stored, type Who } from '../helpers/apply';
import { ANA, askJoin, BO, join, newId, shared } from '../helpers/join';
import { adds, bill, comments, puts } from '../helpers/plan';
import { given, post, send } from '../helpers/sync';

beforeEach(() => given());
afterEach(() => overrideDeps(null));

const TAKEN = { status: 422, code: 'rejected', reason: 'id_taken' };
/** The answer to an op whose id is of the wrong form for its kind. */
const NO_ID = {
  status: 422,
  code: 'rejected',
  reason: 'invalid',
  issues: [{ code: expect.any(String) as string, path: 'e' }],
};

describe('the id that a member chooses for a new thing', () => {
  /** A group with a bill and a comment on it, and a guest in it. */
  async function full(): Promise<{ g: string; phone: Who; e: string; c: string }> {
    const { g } = await shared();
    const { phone } = await join(g, { seat: BO });
    const [e, c] = [newId(), newId()];
    const made = [puts(e, 0, bill(e, [ANA, BO]), { g }), comments(c, e, { g })];
    for (const op of made) expect(await send(phone, [op])).toMatchObject([{ status: 200 }]);
    return { g, phone, e, c };
  }
  const billAs = (g: string, id: string): PhoneOp => puts(id, 0, bill(id, [ANA, BO]), { g });

  it.each<[string, (is: { g: string; e: string; c: string }) => PhoneOp, object]>([
    ['a bill with the id of its group', ({ g }) => billAs(g, g), TAKEN],
    ['a comment with the id of its group', ({ g, e }) => comments(g, e, { g }), TAKEN],
    ['a bill with the id of a comment', ({ g, c }) => billAs(g, c), TAKEN],
    ['a comment with the id of a bill', ({ g, e }) => comments(e, e, { g }), { status: 422 }],
    ['a comment with the id of a comment', ({ g, e, c }) => comments(c, e, { g }), TAKEN],
    // The id of a name has another form than all others, so the two never meet.
    ['a bill with the id of a name', ({ g, e }) => puts(ANA, 0, bill(e, [ANA, BO]), { g }), NO_ID],
    ['a comment with the id of a name', ({ g, e }) => comments(ANA, e, { g }), NO_ID],
    ['a name with the id of its group', ({ g }) => adds(g, 'Eve', { g }), NO_ID],
    ['a name with the id of a bill', ({ g, e }) => adds(e, 'Eve', { g }), NO_ID],
  ])('is refused, and nothing is written: %s', async (_, make, answer) => {
    const { phone, ...is } = await full();
    const before = await stored(is.g);
    const op = make(is);
    expect(await send(phone, [op])).toMatchObject([{ id: op.id, ...answer }]);
    expect(await stored(is.g)).toEqual(before);
  });

  it('is refused with the whole request when two things of one group share it', async () => {
    const { g, phone, e } = await full();
    const id = newId();
    const response = await post(phone, { ops: [billAs(g, id), comments(id, e, { g })] });
    expect(response.status).toBe(400);
  });

  it('is refused by a join for a new name, which cannot have the id of its group or of a bill', async () => {
    const { g, e } = await full();
    const before = await stored(g);
    for (const id of [g, e])
      expect((await askJoin(g, { newSeat: { id, name: 'Eve' } })).status).toBe(400);
    expect(await stored(g)).toEqual(before);
  });

  it('may be that of a thing or a group elsewhere, for every group is by itself', async () => {
    const [{ g, phone }, other] = [await full(), await full()];
    for (const id of [other.e, other.g])
      expect(await send(phone, [billAs(g, id)])).toMatchObject([{ status: 200 }]);
  });
});
