import { describe, expect, it } from 'vitest';
import type { Actor } from './actors';
import type { Change } from './ledger';
import { keyOf, MATRIX } from './matrix';
import { missingChanges, wrongChanges, type Checked } from './whose';

const GROUP = 'group-1';
const HOST = 'host-1';
const INVITE = { id: 'invite-1', created_by: HOST };
const PHONE = { id: 'phone-of-a-guest', account_id: null };

/** One check of a stored row for an actor, in a world of one group with one guest and one invite. */
function checkedOf(key: string, actor: Actor): Checked {
  const row = MATRIX.find((each) => keyOf(each) === key);
  if (row === undefined) throw new Error('no such row');
  const before = {
    ...{ groups: [{ id: GROUP }], invites: [INVITE], accounts: [{ id: HOST }], devices: [PHONE] },
    guest_grants: [{ device_id: PHONE.id, group_id: GROUP }],
  };
  const person = { device: `device-of-${actor}`, account: `account-of-${actor}` };
  return {
    ...{ row, half: 'own', actor, expected: row.own[actor], place: 'own', g: GROUP, before },
    world: { people: { [actor]: person } },
    sent: { path: '/', method: 'POST', body: { invite: INVITE }, writes: true },
  } as unknown as Checked;
}

/** A row in which some columns changed. */
const changed = (
  table: Change['table'],
  row: Record<string, unknown>,
  ...columns: string[]
): Change => ({ table, before: row, after: row, columns });

const RESET = 'POST /api/sync, link.reset';
const SIGNUP = 'POST /api/auth/signup, base';
const COPIED = 'POST /api/auth/passkey/verify, a passkey whose count went back';

/** What the words of these rows let a granted request write to the rows of others. */
const NOTICES = changed('guest_grants', { device_id: PHONE.id, group_id: GROUP }, 'notify');
const SILENCED = changed('devices', PHONE, 'push_endpoint');
const SPENT = changed('invites', INVITE, 'used_at');

describe('what a request writes to the rows of others', () => {
  it('is allowed by the words of its row when it is granted', () => {
    expect(wrongChanges([NOTICES, SILENCED], checkedOf(RESET, 'account'))).toEqual([]);
    expect(wrongChanges([SPENT], checkedOf(SIGNUP, 'anonymous'))).toEqual([]);
  });

  it('is wrong when it is refused, whatever the row allows to somebody else', () => {
    const wrong = ['guest_grants.notify', 'devices.push_endpoint'];
    for (const stranger of ['guestOther', 'accountOther', 'accountRemoved'] as const)
      expect(wrongChanges([NOTICES, SILENCED], checkedOf(RESET, stranger))).toEqual(wrong);
    expect(wrongChanges([SPENT], checkedOf(SIGNUP, 'account'))).toEqual(['invites.used_at']);
  });

  it('is allowed to a refusal, and missed, in a row that grants nobody anything', () => {
    const alert = { id: 'owner_alert:wa_counter_regression:1' };
    const queued: Change = { table: 'jobs', before: null, after: alert, columns: [] };
    const checked = checkedOf(COPIED, 'guest');
    expect(wrongChanges([queued], checked)).toEqual([]);
    expect(missingChanges([], checked)).toContain('nothing in jobs');
  });
});

describe('the meters of a refused sync', () => {
  it('may move on the phone of the caller, and nothing beside them or of another phone', () => {
    const checked = checkedOf(RESET, 'accountOther');
    const own = { id: 'device-of-accountOther', account_id: 'account-of-accountOther' };
    expect(wrongChanges([changed('devices', own, 'rows_day', 'rows_n')], checked)).toEqual([]);
    expect(wrongChanges([changed('devices', own, 'rows_n', 'push_endpoint')], checked)).toEqual([
      'devices.push_endpoint',
    ]);
    expect(wrongChanges([changed('devices', PHONE, 'rows_n')], checked)).toEqual([
      'devices.rows_n',
    ]);
  });
});
