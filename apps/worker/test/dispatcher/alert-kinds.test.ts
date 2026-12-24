import { SECURITY_ALERT_KINDS } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { beforeEach, describe, expect, it } from 'vitest';
import { ALERT_KINDS, type AlertKind } from '../../src/auth/alert-kinds';
import { queueAlert } from '../../src/auth/sign-in';
import { ledger } from '../helpers/db';
import { emptyLedger, rowsOf } from '../helpers/signin';
import { makeAccount, makeDevice } from '../helpers/world';

const NOW = TEST_EPOCH + 60_000;
const APPLE = 'https://web.push.apple.com/';

/**
 * Every kind of alert: its rank among the alerts of its account, whether it takes the addresses of the
 * devices along, and how many minutes after the one before it it is due. Rank 0 goes before all others
 * and is for what ends the other sessions, and for nothing else: whoever adds a kind here chooses.
 */
const TABLE: Record<
  AlertKind | 'device.signin, device taken over',
  [number, 'copies' | '', number]
> = {
  'device.signin': [2, '', 1],
  'device.signin, device taken over': [2, 'copies', 1],
  'password.changed': [0, 'copies', 0],
  'code.used': [2, '', 1],
  'passkey.added': [2, '', 1],
  'passkey.removed': [2, '', 1],
  'codes.regenerated': [2, '', 1],
  'email.changed': [2, '', 1],
  'email.removed': [2, '', 1],
  'devices.signout_all': [0, 'copies', 0],
  merge: [2, '', 1],
  'delete.started': [2, '', 1],
  'email.revealed': [2, '', 1],
  deactivated: [0, 'copies', 0],
};

let account = '';
let acting = '';
beforeEach(async () => {
  await emptyLedger();
  account = await makeAccount();
  for (const name of ['one', 'two']) await makeDevice({ account, endpoint: `${APPLE}${name}` });
  acting = (await makeDevice({ account, endpoint: `${APPLE}acting` })).id;
});

/** Queues an alert of a kind behind one that waits, and gives what the table says of it. */
async function queued(kind: AlertKind, own: boolean): Promise<[number, string, number]> {
  const alert = { accountId: account, deviceId: acting, label: 'x', own };
  await ledger().batch([
    queueAlert({ now: NOW }, { ...alert, kind: 'device.signin', own: false, seq: 1 }),
    queueAlert({ now: NOW }, { ...alert, kind, seq: 2 }),
  ]);
  const row = (await rowsOf('jobs')).find(({ id }) => id === `alert:${account}:2`);
  const { e, subs } = JSON.parse(String(row?.['payload'])) as { e: string; subs?: unknown[] };
  expect(e).toBe(kind);
  // A device that was taken over is told as well; otherwise the one that acts is left out.
  if (subs !== undefined) expect(subs).toHaveLength(own ? 3 : 2);
  const minutes = (Number(row?.['due_at']) - NOW) / 60_000;
  return [Number(row?.['rank']), subs === undefined ? '' : 'copies', minutes];
}

describe('the kinds of alerts', () => {
  it('are all in the table, each with its rank, its copy and its time', async () => {
    const kinds = Object.keys(TABLE).filter((key) => !key.includes(','));
    expect(kinds.sort()).toEqual([...SECURITY_ALERT_KINDS].sort());
    expect(Object.keys(ALERT_KINDS).sort()).toEqual(kinds);
    for (const [key, row] of Object.entries(TABLE)) {
      const [kind] = key.split(',') as [AlertKind];
      await ledger().run('DELETE FROM jobs');
      expect([key, ...(await queued(kind, key.includes(',')))]).toEqual([key, ...row]);
    }
  });

  it('have rank 0 only for what ends the other sessions', () => {
    const first = Object.entries(TABLE).flatMap(([kind, [rank]]) => (rank === 0 ? [kind] : []));
    expect(first).toEqual(['password.changed', 'devices.signout_all', 'deactivated']);
    // A device taken over while the password is a new one is told at the front all the same.
    const alert = { accountId: account, deviceId: acting, label: 'x', seq: 1 };
    const { params } = queueAlert({ now: NOW }, { ...alert, kind: 'password.changed', own: true });
    expect(params.at(-1)).toBe(1);
  });
});
