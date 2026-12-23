import { beforeAll, describe, expect, it } from 'vitest';
import type { GoneRow, MembershipRowDb, SessionRow } from '../src/statements';
import {
  addAccount,
  addDevice,
  addGrant,
  addGroups,
  addOps,
  addSeat,
  NOW,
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
    // Every column of the two rows differs, so none can stand in for another.
    await sql(
      "INSERT INTO accounts (id, display_name, status, role, session_epoch, rev, event_seq, created_at, updated_at) VALUES ('cy', 'Cy', 'deactivated', 'owner', 21, 22, 23, 24, 25)",
    );
    await sql(
      "INSERT INTO devices (id, secret_hash, kind, account_id, session_epoch, auth_at, challenge_hash, label, locale, created_at, last_seen_at, expires_at, revoked_at, push_endpoint, push_p256dh, push_auth, push_failures, ops_day, ops_n, ops_bytes, rows_day, rows_n) VALUES ('cy-phone', x'0102', 'account', 'cy', 1, 2, x'0304', 'Phone', 'en-XA', 3, 4, 5, 6, 'endpoint', 'p256', 'auth', 7, '2026-10-15', 8, 10, '2026-10-16', 9)",
    );
    expect(await read<SessionRow>('sessionRead', 'cy-phone')).toEqual([
      {
        id: 'cy-phone',
        secret_hash: [1, 2],
        kind: 'account',
        account_id: 'cy',
        session_epoch: 1,
        auth_at: 2,
        label: 'Phone',
        locale: 'en-XA',
        last_seen_at: 4,
        expires_at: 5,
        revoked_at: 6,
        push_endpoint: 'endpoint',
        ops_day: '2026-10-15',
        ops_n: 8,
        ops_bytes: 10,
        rows_day: '2026-10-16',
        rows_n: 9,
        status: 'deactivated',
        role: 'owner',
        display_name: 'Cy',
        account_epoch: 21,
        account_rev: 22,
        event_seq: 23,
      },
    ]);
    const [guest] = await read<SessionRow>('sessionRead', 'guest');
    const nobody = { status: null, role: null, display_name: null };
    expect(guest).toMatchObject({ id: 'guest', account_id: null, revoked_at: null, ...nobody });
    expect(guest).toMatchObject({ account_epoch: null, account_rev: null, event_seq: null });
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

  it('reads one group at a cost that grows neither with the other groups of an account nor with its names', async () => {
    await addAccount('busy');
    const ids = Array.from({ length: 40 }, (_, i) => `busy-${i}`);
    await addGroups(...ids);
    await addSeat('busy-0', 's1', { account_id: 'busy' });
    const cost = async (): Promise<number> => {
      const { results, meta } = await run('membershipOne', 'phone', 'busy', 'busy-0');
      expect(results).toHaveLength(1);
      return meta.rows_read;
    };
    // With a second group the search sees where the names of the first one end, which is a row.
    await addSeat('busy-1', 's1', { account_id: 'busy' });
    const alone = await cost();
    for (const id of ids.slice(2)) await addSeat(id, 's1', { account_id: 'busy' });
    for (let i = 0; i < 100; i += 1) await addSeat('busy-0', `other-${i}`);
    expect(await cost()).toBe(alone);
    // Somebody who is not in the group pays no more for asking.
    await addAccount('stranger');
    const refused = await run('membershipOne', 'phone', 'stranger', 'busy-0');
    expect([refused.results, refused.meta.rows_read <= alone]).toEqual([[], true]);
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

  it('gives a new guest a place, whose date moves only with the name', async () => {
    await addGroups('door');
    await run('insertDevice', 'newcomer', 'hash', 'Safari on iPhone', 'en', NOW, NOW + 90);
    const place = async (seat: string, epoch: number, now: number): Promise<unknown> => {
      await run('upsertGrant', 'newcomer', 'door', seat, epoch, now);
      return (await read('grantOf', 'newcomer', 'door'))[0];
    };
    const grant = { device_id: 'newcomer', group_id: 'door', notify: null, revoked_at: null };
    const first = { ...grant, seat_id: 's1', link_epoch: 1, created_at: 10 };
    expect(await place('s1', 1, 10)).toEqual(first);
    await sql("UPDATE guest_grants SET notify = '{}', revoked_at = 15 WHERE group_id = 'door'");
    expect(await place('s1', 2, 20)).toEqual({ ...first, link_epoch: 2, notify: '{}' });
    expect(await place('s2', 2, 30)).toEqual({
      ...grant,
      seat_id: 's2',
      link_epoch: 2,
      created_at: 30,
    });
    await sql("DELETE FROM guest_grants WHERE group_id = 'door'");
    await sql("DELETE FROM devices WHERE id = 'newcomer'");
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
    // One of a link before the last: the reset that ended that link dealt with it.
    await addDevice('long-gone');
    await addGrant('long-gone', 'reset', 's2', 0);
    await sql("UPDATE groups SET link_epoch = 2 WHERE id = 'reset'");
    // Of the five, the one that joined by the new link is as it was, and the old one is not looked at.
    expect((await run('endGrants', ['reset'])).meta.changes).toBe(3);
    // What was ended before is not written again.
    expect((await run('endGrants', ['reset'])).meta.changes).toBe(0);
    await run('clearEndedPush', ['reset']);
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

  it('counts only a grant that lets the guest in as a live one', async () => {
    await addGroups('left', 'there', 'closing');
    await addSeat('left', 's2');
    await addSeat('there', 'open');
    await addSeat('there', 'gone', { status: 'removed' });
    await addSeat('there', 'taken', { account_id: 'bo' });
    await addSeat('closing', 'open');
    await sql("UPDATE groups SET purging_at = 5 WHERE id = 'closing'");
    const elsewhere: [string, string, string, number, number | null][] = [
      ['g-live', 'there', 'open', 1, null],
      ['g-revoked', 'there', 'open', 1, 9],
      ['g-old-link', 'there', 'open', 0, null],
      ['g-removed', 'there', 'gone', 1, null],
      ['g-claimed', 'there', 'taken', 1, null],
      ['g-purging', 'closing', 'open', 1, null],
    ];
    for (const [device, ...grant] of elsewhere) {
      await addDevice(device);
      await addGrant(device, 'left', 's2', 1, 9);
      await addGrant(device, ...grant);
    }
    await run('clearOrphanPush', ['left']);
    const kept = await sql(
      "SELECT id FROM devices WHERE push_endpoint IS NOT NULL AND substr(id, 1, 2) = 'g-'",
    );
    expect(kept.results).toEqual([{ id: 'g-live' }]);
  });
});
