import type { SyncRequest } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { enqueue, retry } from '../../../src/lib/sync/outbox';
import type { OutboxItem } from '../../../src/lib/sync/types';
import { addBill, addSeat, G, OTHER_TAG, queued, seat, uuid } from './helpers/make';
import { edited, type, world, type Phone } from './helpers/phone';

/** What the server writes when somebody else deletes the group. */
const DELETED = {
  id: uuid('op', 91),
  kind: 'group.delete',
  entityKind: 'group',
  entityId: G,
} as const;

describe('sending a refused change again', () => {
  /** A phone whose first round got a bill refused for a reason. */
  async function refused(
    reason: OutboxItem['reason'],
  ): Promise<{ phone: Phone; item: OutboxItem }> {
    const { phone } = world();
    await phone.client.sync();
    const issues = [{ path: 's.d', code: 'too_long' as const }];
    const { by } = await enqueue(phone.memory, addBill(1), 5);
    const item = queued(addBill(1), 1, { by, reason, issues, tries: 1 });
    await phone.memory.commit({ outboxPut: [item] });
    return { phone, item };
  }

  it('gets a bill in once the group that was deleted is back', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2));
    server.write(G, { ...DELETED, state: { ...server.head(G, G)?.state, del: 1 } });
    await phone.client.sync();
    const reasons = async () => (await phone.memory.outbox()).map(({ reason }) => reason);
    expect(await reasons()).toEqual(['group_deleted', 'group_deleted']);

    // As long as the group is gone the answer is the same.
    expect(await retry(phone.memory, uuid('op', 1))).toBe(true);
    await phone.client.sync();
    expect(await reasons()).toEqual(['group_deleted', 'group_deleted']);

    const state = { ...(server.head(G, G)?.state as Record<string, unknown>) };
    delete state['del'];
    server.write(G, { ...DELETED, id: uuid('op', 92), kind: 'group.restore', state });
    await phone.client.sync();
    expect(server.landed.size).toBe(0);
    // The second one is asked for first, and stands behind the first one all the same.
    for (const n of [2, 1]) expect(await retry(phone.memory, uuid('op', n))).toBe(true);
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.syncs.at(-1)?.ops.map(({ id }) => id)).toEqual([uuid('op', 1), uuid('op', 2)]);
    expect(await phone.memory.outbox()).toEqual([]);
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
  });

  it('gets a new person and the bill that waits for them in once there is room', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addSeat(1, seat(3)), addBill(2, [seat(1), seat(3)]));
    phone.before = (r) => {
      const ops = r.path === '/api/sync' ? (r.body as SyncRequest).ops : [];
      if (ops.length === 0) return null;
      const reply = server.handle(
        phone.session,
        { ...r, body: { ...(r.body as object), ops: [] } },
        0,
      );
      return edited(reply, ({ results }) => {
        for (const { id, k } of ops) {
          const reason = k === 'seat.add' ? 'seat_cap' : 'seat_unknown';
          results.push({ id, status: 422, code: 'rejected', reason });
        }
      });
    };
    await phone.client.sync();
    phone.before = () => null;
    await phone.client.sync();
    expect((await phone.memory.outbox()).map(({ reason }) => reason)).toEqual(['seat_cap', null]);
    expect(await retry(phone.memory, uuid('op', 1))).toBe(true);
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect([...server.landed.keys()]).toEqual([uuid('op', 1), uuid('op', 2)]);
  });

  it('gets a bill in once the name on it is back, which a restore of the ledger took away', async () => {
    const { server, phone } = world();
    const past = server.copy();
    server.addName(G, seat(3), 'Cleo');
    await phone.client.sync();
    server.restore(past);
    await type(phone, addBill(1, [seat(1), seat(3)]));
    await phone.client.sync();
    await phone.client.sync();
    expect((await phone.memory.outbox()).map(({ reason }) => reason)).toEqual(['seat_unknown']);

    server.addName(G, seat(3), 'Cleo');
    await phone.client.sync();
    // It does not go out by itself, or it could go round for ever.
    expect(server.landed.size).toBe(0);
    expect(await retry(phone.memory, uuid('op', 1))).toBe(true);
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
  });

  it('changes nothing about it but the refusal', async () => {
    const { phone, item } = await refused('balance_cap');
    expect(await retry(phone.memory, item.id)).toBe(true);
    const { issues, ...rest } = item;
    expect(issues).toHaveLength(1);
    expect(await phone.memory.outbox()).toEqual([{ ...rest, reason: null }]);
  });

  // Every reason is here, so that a new one needs a decision.
  const reasons: Record<NonNullable<OutboxItem['reason']>, boolean> = {
    ...{ group_deleted: true, seat_cap: true, currency_cap: true, balance_cap: true },
    ...{ bulk_running: true, file_not_ready: true, target_missing: true },
    ...{ seat_unknown: true, daily_cap: true },
    ...{ kind_not_supported: false, seat_inactive: false, seat_taken: false },
    ...{ id_taken: false, group_not_deleted: false, not_undoable: false, invalid: false },
    ...{ purged: false, signed_out: false, link_reset: false, claimed: false, removed: false },
    ...{ unknown: false, forbidden: false, not_found: false, name_invalid: false },
    ...{ conflict: false, identity: false },
  };
  it.each(Object.entries(reasons))('after %s: %s', async (reason, isAgain) => {
    const { phone, item } = await refused(reason as OutboxItem['reason']);
    const before = await phone.memory.outbox();
    expect(await retry(phone.memory, item.id)).toBe(isAgain);
    const [after] = await phone.memory.outbox();
    expect(after?.reason).toBe(isAgain ? null : reason);
    if (!isAgain) expect([after]).toEqual(before);
  });

  it('does nothing for what the app does not show', async () => {
    const { phone, item } = await refused('group_deleted');
    // Somebody else's, and one that nobody can tell whose it is.
    const others = [
      { ...item, by: { ...item.by, account: uuid('account', 9) } },
      { ...item, by: { tag: OTHER_TAG, account: null, seat: null } },
      { ...item, by: { tag: null, account: null, seat: null }, reason: 'identity' as const },
      { ...item, by: { ...item.by, account: uuid('account', 9) }, reason: null },
    ];
    for (const other of others) {
      await phone.memory.commit({ outboxPut: [other] });
      const before = phone.commits;
      expect(await retry(phone.store, item.id)).toBe(false);
      expect(phone.commits).toBe(before);
      expect(await phone.memory.outbox()).toEqual([other]);
    }
  });

  it('does nothing for what waits already, and for an id that is not there', async () => {
    const { phone, item } = await refused(null);
    const before = phone.commits;
    expect(await retry(phone.store, item.id)).toBe(true);
    expect(await retry(phone.store, uuid('op', 9))).toBe(false);
    expect(phone.commits).toBe(before);
  });
});
