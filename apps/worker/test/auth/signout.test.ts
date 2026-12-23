import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import { problemOf } from '../helpers/request';
import {
  beforeBatch,
  deviceRow,
  emptyLedger,
  eventsOf,
  expectBudget,
  post,
  rowsOf,
  withDb,
} from '../helpers/signin';
import { withTokens } from '../helpers/tokens';
import { makeAccount, makeDevice } from '../helpers/world';

const CLEARED = 'pk_s=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict';
const ENDPOINT = 'https://push.example.com/1';

/** Replaces some parts beside the fixed time. */
const given = (partial: Partial<Deps> = {}): void => {
  withTokens({ clock: testClock(TEST_EPOCH), ...partial });
};
beforeEach(async () => {
  await emptyLedger();
  given();
});
afterEach(() => overrideDeps(null));

/** Signs a device out. */
const signOut = (cookie?: string): Promise<Response> =>
  post('/api/auth/signout', undefined, cookie);

describe('signing out', () => {
  it('ends the session, drops the push subscription and empties the browser', async () => {
    const account = await makeAccount();
    const device = await makeDevice({ account, endpoint: ENDPOINT });
    const other = await makeDevice({ account, endpoint: ENDPOINT });
    const response = await signOut(device.cookie);
    expect(response.headers.get('clear-site-data')).toBe('"cookies", "storage"');
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect([response.status, await response.json()]).toEqual([200, { ok: true }]);
    expect(await deviceRow(device.id)).toMatchObject({
      revoked_at: TEST_EPOCH,
      push_endpoint: null,
      push_p256dh: null,
      push_auth: null,
    });
    expect(await deviceRow(other.id)).toMatchObject({ revoked_at: null, push_endpoint: ENDPOINT });
    expect(await eventsOf(account)).toEqual([
      ['device.signout', device.id, { l: 'Safari on iPhone' }],
    ]);
    // The old cookie says so from now on, and the phone takes that for done.
    expect(await problemOf(await signOut(device.cookie))).toEqual([401, 'device_revoked']);
    expect(await eventsOf(account)).toHaveLength(1);
  });

  it('works for a guest, of whom no history is kept', async () => {
    const guest = await makeDevice({ endpoint: ENDPOINT });
    expect((await signOut(guest.cookie)).status).toBe(200);
    expect(await deviceRow(guest.id)).toMatchObject({
      revoked_at: TEST_EPOCH,
      push_endpoint: null,
    });
    expect(await rowsOf('account_events')).toEqual([]);
  });

  it('needs a session', async () => {
    const response = await signOut();
    expect(response.headers.get('clear-site-data')).toBeNull();
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
  });

  it('leaves alone a device that signed in anew in between', async () => {
    const account = await makeAccount();
    const device = await makeDevice({ account });
    const renew = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE devices SET secret_hash = ?2 WHERE id = ?1')
        .bind(device.id, new Uint8Array(32))
        .run();
    given(withDb(beforeBatch(HOT_STATEMENTS.revokeDevice, renew)));
    const response = await signOut(device.cookie);
    // The new cookie stays.
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
    expect((await deviceRow(device.id))['revoked_at']).toBeNull();
    expect(await eventsOf(account)).toEqual([]);
  });

  it('stays in its budget', async () => {
    const device = await makeDevice({ account: await makeAccount(), endpoint: ENDPOINT });
    await signOut();
    await expectBudget('POST /api/auth/signout#signed-in', given, () => signOut(device.cookie));
  });
});
