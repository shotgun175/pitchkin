import { beforeAll, describe, expect, it } from 'vitest';
import type { GoneRow, MembershipRowDb, SessionRow } from '../src/statements';
import {
  addAccount,
  addDevice,
  addGrant,
  addGroups,
  addOps,
  addSeat,
  read,
  run,
  sql,
} from './ledger';

describe('the reads of groups and their callers', () => {
  beforeAll(async () => {
    await addAccount('ana');
    await addAccount('bo');
    await addDevice('phone', 'ana');
    await addDevice('guest');
    await addDevice('other');
    await addGroups('home', 'trip', 'old', 'purging', 'claimed', 'removed', 'signed-out');
    await addOps('home', 1, 2);
    await addSeat('home', 's1', { account_id: 'ana' });
    await addSeat('home', 's2');
    await addSeat('trip', 's1', { account_id: 'ana' });
    await addSeat('trip', 's2');
    await addSeat('old', 's1', { account_id: 'ana', status: 'removed' });
    await addSeat('old', 's2');
    await addSeat('purging', 's1', { account_id: 'ana' });
    await addSeat('purging', 's2');
    await addSeat('claimed', 's2', { account_id: 'bo' });
    await addSeat('removed', 's2', { status: 'removed' });
    await addSeat('signed-out', 's2');
    await sql("UPDATE groups SET purging_at = 5 WHERE id = 'purging'");
    await sql("UPDATE groups SET link_epoch = 2 WHERE id = 'old'");
    for (const group of ['home', 'old', 'purging', 'claimed', 'removed'])
      await addGrant('guest', group, 's2');
    await addGrant('guest', 'signed-out', 's2', 1, 9);
  });

  it('reads a device with its account, or with none', async () => {
    const [phone] = await read<SessionRow>('sessionRead', 'phone');
    expect(phone).toMatchObject({
      id: 'phone',
      kind: 'account',
      status: 'active',
      role: 'member',
      display_name: 'Name of ana',
      account_epoch: 1,
      account_rev: 1,
      event_seq: 0,
    });
    const [guest] = await read<SessionRow>('sessionRead', 'guest');
    expect(guest).toMatchObject({ id: 'guest', account_id: null, status: null, event_seq: null });
    expect(await read('sessionRead', 'nobody')).toEqual([]);
  });

  it('lists only the groups a caller is in now', async () => {
    const list = async (...caller: (string | null)[]): Promise<unknown> =>
      (await read<MembershipRowDb>('membership', ...caller))
        .map((row) => [row.id, row.seat_id, row.via])
        .sort();
    expect(await list('phone', 'ana')).toEqual([
      ['home', 's1', 'account'],
      ['trip', 's1', 'account'],
    ]);
    expect(await list('guest', null)).toEqual([['home', 's2', 'guest']]);
    expect(await list('other', null)).toEqual([]);
  });

  it('reads one group with the same columns, and the same answer', async () => {
    for (const [device, account] of [
      ['phone', 'ana'],
      ['guest', null],
      ['other', null],
    ] as const) {
      const all = await read<MembershipRowDb>('membership', device, account);
      for (const group of [
        'home',
        'trip',
        'old',
        'purging',
        'claimed',
        'removed',
        'signed-out',
        'x',
      ])
        expect(await read('membershipOne', device, account, group), `${device} ${group}`).toEqual(
          all.filter((row) => row.id === group),
        );
    }
  });

  it('reads one group at a cost that does not grow with the other groups of an account', async () => {
    await addAccount('busy');
    const ids = Array.from({ length: 40 }, (_, i) => `busy-${i}`);
    await addGroups(...ids);
    await addSeat('busy-0', 's1', { account_id: 'busy' });
    const cost = async (): Promise<number> => {
      const { results, meta } = await run('membershipOne', 'phone', 'busy', 'busy-0');
      expect(results).toHaveLength(1);
      return meta.rows_read;
    };
    const alone = await cost();
    for (const id of ids.slice(1)) await addSeat(id, 's1', { account_id: 'busy' });
    expect(await cost()).toBe(alone);
  });

  it('gives one row for each group that is gone, with what tells why', async () => {
    const ids = ['old', 'purging', 'claimed', 'removed', 'signed-out', 'trip', 'nowhere'];
    const facts = async (...caller: (string | null)[]): Promise<Record<string, unknown>> =>
      Object.fromEntries(
        (await read<GoneRow>('goneReasons', ids, ...caller)).map((row) => [row.group_id, row]),
      );
    const none = {
      purging_at: null,
      link_epoch: 1,
      seat_id: null,
      grant_epoch: null,
      revoked_at: null,
      seat_status: null,
      seat_account: null,
      own_status: null,
    };
    const grant = { ...none, seat_id: 's2', grant_epoch: 1, seat_status: 'active' };
    expect(await facts('guest', null)).toEqual({
      old: { ...grant, group_id: 'old', link_epoch: 2 },
      purging: { ...grant, group_id: 'purging', purging_at: 5 },
      claimed: { ...grant, group_id: 'claimed', seat_account: 'bo' },
      removed: { ...grant, group_id: 'removed', seat_status: 'removed' },
      'signed-out': { ...grant, group_id: 'signed-out', revoked_at: 9 },
      trip: { ...none, group_id: 'trip' },
      nowhere: { ...none, group_id: 'nowhere', link_epoch: null },
    });
    expect(await facts('phone', 'ana')).toMatchObject({
      old: { seat_id: null, own_status: 'removed' },
      purging: { seat_id: null, own_status: 'active' },
      claimed: { own_status: null },
    });
  });

  it('gives one row even when the account holds two seats of a group', async () => {
    await addSeat('old', 's3', { account_id: 'ana', status: 'merged' });
    expect(await read('goneReasons', ['old'], 'phone', 'ana')).toHaveLength(1);
  });

  it('names the creator of a group and the op that created it', async () => {
    const rows = await read('groupsByIds', ['home', 'trip', 'nowhere']);
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual({
      id: 'home',
      head_seq: 0,
      rev: 1,
      deleted_at: null,
      purging_at: null,
      created_by: 'creator-home',
      first_op_id: 'home-op-1',
    });
    expect(rows).toContainEqual(expect.objectContaining({ id: 'trip', first_op_id: null }));
  });

  it('counts the live grants of the current link only', async () => {
    await addGrant('other', 'old', 's2', 2);
    await addGrant('other', 'home', 's2');
    await addGrant('phone', 'home', 's2', 1, 9);
    const rows = await read('grantCounts', ['home', 'old', 'signed-out', 'trip', 'nowhere']);
    const counts = Object.fromEntries(rows.map((row) => [row['group_id'], row['n']]));
    expect(counts).toEqual({ home: 2, old: 1, 'signed-out': 0, trip: 0 });
  });

  it('ends the notices of a link reset, and the push of guests left without a group', async () => {
    await addGroups('reset');
    await addSeat('reset', 's2');
    await addDevice('only-here');
    await addDevice('elsewhere-too');
    await addDevice('rejoined');
    for (const device of ['only-here', 'elsewhere-too', 'phone'])
      await addGrant(device, 'reset', 's2');
    await addGrant('elsewhere-too', 'home', 's2');
    await addGrant('rejoined', 'reset', 's2', 2);
    await sql("UPDATE groups SET link_epoch = 2 WHERE id = 'reset'");
    await run('endGrants', ['reset']);
    await run('clearOrphanPush', ['reset']);
    const quiet = await sql(
      "SELECT device_id, group_id FROM guest_grants WHERE notify IS NULL AND group_id IN ('reset', 'home') ORDER BY device_id",
    );
    expect(quiet.results).toEqual(
      ['elsewhere-too', 'only-here', 'phone'].map((device_id) => ({
        device_id,
        group_id: 'reset',
      })),
    );
    const cleared = await sql(
      'SELECT id, push_p256dh, push_auth FROM devices WHERE push_endpoint IS NULL',
    );
    expect(cleared.results).toEqual([{ id: 'only-here', push_p256dh: null, push_auth: null }]);
  });
});
