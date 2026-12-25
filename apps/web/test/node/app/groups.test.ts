import type { MembershipRow, PhoneOp } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { groupRows, readGroups, type GroupRow } from '../../../src/lib/app/groups';
import { addBill, createGroup, G, G2, queued, seat, TAG, uuid } from '../sync/helpers/make';
import { type Phone, type, world } from '../sync/helpers/phone';
import type { LedgerServer } from '../sync/helpers/server';

const G3 = uuid('group', 3);
const MINUTE = 60_000;

/** A phone that has two groups, of which the second was made last. */
async function two(): Promise<{ server: LedgerServer; phone: Phone }> {
  const made = world();
  const place = [...(made.server.groups.get(G)?.places ?? [])].map(([who]) => [who, seat(1)]);
  made.server.addGroup(G2, { [seat(1)]: 'Ana' }, Object.fromEntries(place) as never);
  await made.phone.client.sync();
  return made;
}
const rowsOf = ({ memory }: Phone): Promise<GroupRow[]> => groupRows(memory);
const idsOf = async (phone: Phone): Promise<string[]> => (await rowsOf(phone)).map(({ id }) => id);
/** What a bill says that another phone makes. */
const stateOf = (n: number): unknown => (addBill(n, [seat(1)]) as { s?: unknown }).s;
/** Changes what the phone holds of the membership of a group. */
async function change({ memory }: Phone, g: string, more: Partial<MembershipRow>): Promise<void> {
  const local = await memory.group(g);
  if (local === null) throw new Error('there is no such group');
  await memory.commit({ groups: [{ ...local, member: { ...local.member, ...more } }] });
}

describe('the list of groups', () => {
  it('has a row for each, with how many people are in it', async () => {
    const { phone } = await two();
    const row = { name: 'Book club', mark: null, isAway: false };
    const rows = await rowsOf(phone);
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual({ ...row, id: G, people: 2 });
    expect(rows).toContainEqual({ ...row, id: G2, people: 1 });
  });

  it('counts nobody who was removed', async () => {
    const { phone } = await two();
    const [first, ...others] = await phone.memory.seats(G);
    await phone.memory.commit({
      seats: [
        { g: G, rows: [{ ...(first as NonNullable<typeof first>), st: 'removed' }, ...others] },
      ],
    });
    expect((await rowsOf(phone)).find(({ id }) => id === G)?.people).toBe(1);
  });

  it('begins with the group in which something happened last', async () => {
    const { server, phone } = await two();
    expect(await idsOf(phone)).toEqual([G, G2]);
    for (const n of [7, 8, 9]) server.putBill(G2, uuid('thing', n), stateOf(n));
    await phone.client.sync();
    expect(await idsOf(phone)).toEqual([G2, G]);
    // What waits here is the newest of all.
    const item = queued(addBill(1), 1, { queuedAt: TEST_EPOCH + MINUTE });
    await phone.memory.commit({ outboxPut: [item] });
    expect(await idsOf(phone)).toEqual([G, G2]);
  });

  it('has a group that was made here and is not sent yet', async () => {
    const { phone } = await two();
    await type(phone, createGroup(1, G3));
    expect((await rowsOf(phone)).find(({ id }) => id === G3)).toEqual({
      ...{ id: G3, name: 'Book club', people: 1, mark: 'waiting', isAway: false },
    });
  });

  it('says that something waits, or was refused, also for a change of what is here already', async () => {
    const { server, phone } = await two();
    server.putBill(G, uuid('thing', 9), stateOf(9));
    await phone.client.sync();
    const markOf = async (): Promise<GroupRow['mark'] | undefined> =>
      (await rowsOf(phone)).find(({ id }) => id === G)?.mark;
    const op = { ...addBill(1), e: uuid('thing', 9), b: 1, ep: 1 } as PhoneOp;
    await phone.memory.commit({ outboxPut: [queued(op, 1)] });
    expect(await markOf()).toBe('waiting');
    await phone.memory.commit({
      outboxPut: [queued(op, 1, { reason: 'seat_cap' }), queued(addBill(2), 2)],
    });
    expect(await markOf()).toBe('refused');
  });

  it('ends with a group that was put away', async () => {
    const { phone } = await two();
    const at = TEST_EPOCH + MINUTE;
    await change(phone, G, { deleted_at: at, purge_after: at + MINUTE });
    expect((await rowsOf(phone)).map(({ id, isAway }) => [id, isAway])).toEqual([
      [G2, false],
      [G, true],
    ]);
  });

  it('does not know yet how many people are in a group that is on its way', async () => {
    const { phone } = await two();
    const local = await phone.memory.group(G);
    await phone.memory.commit({
      groups: [
        {
          ...(local as NonNullable<typeof local>),
          ...{
            group: null,
            groupAt: null,
            loading: '',
            member: { ...(local as NonNullable<typeof local>).member, name: '' },
          },
        },
      ],
    });
    expect((await rowsOf(phone)).find(({ id }) => id === G)).toMatchObject({
      name: '',
      people: null,
    });
  });
});

describe('what was not sent', () => {
  it('is counted by group for whoever is here, also in one that left', async () => {
    const { phone } = await two();
    const by = { tag: 'other', account: uuid('account', 9), seat: seat(1) };
    await phone.memory.commit({
      outboxPut: [
        queued(addBill(1), 1),
        queued(addBill(2), 2, { reason: 'seat_cap' }),
        queued(addBill(3, undefined, { g: G3 }), 3, { reason: 'removed' }),
        queued(addBill(4, undefined, { g: G3 }), 4, { reason: 'removed', by }),
      ],
    });
    expect([...(await readGroups(phone.memory)).unsent]).toEqual([
      [G, 2],
      [G3, 1],
    ]);
  });

  it("has a guest's in a group that left, but not what was typed before anybody was here", async () => {
    const { phone } = await two();
    await phone.memory.commit({
      meta: { identity: { tag: TAG, account: null } },
      dropGroups: [{ g: G, keepOutbox: true }],
      outboxPut: [
        queued(addBill(1), 1, { by: { tag: TAG, account: null, seat: seat(1) } }),
        queued(addBill(2), 2, { by: { tag: null, account: null, seat: null }, reason: 'identity' }),
      ],
    });
    expect([...(await readGroups(phone.memory)).unsent]).toEqual([[G, 1]]);
  });
});
