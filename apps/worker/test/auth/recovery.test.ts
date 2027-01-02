import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../../src/auth/keys';
import { overrideDeps, type Deps } from '../../src/deps';
import { memoryLogger } from '../helpers/fakes';
import { problemOf } from '../helpers/request';
import {
  beforeBatch,
  cookieOf,
  deviceRow,
  emptyLedger,
  eventsOf,
  expectBudget,
  jobsNow,
  post,
  rowsOf,
  withDb,
  withoutCounters,
} from '../helpers/signin';
import { withTokens } from '../helpers/tokens';
import { makeAccount, makeCode, makeDevice, tagOf } from '../helpers/world';

const CODE = '01AB23CD45EF67GH';
const OTHER = '99ZZ88YY77XX66WW';
const LABEL = 'Browser';
const MISS = [401, 'code_invalid'];

let log = memoryLogger();
let account = '';
/** Replaces some parts beside the fixed time and the log. */
function given(partial: Partial<Deps> = {}): void {
  withTokens({ log, clock: testClock(TEST_EPOCH), ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  await emptyLedger();
  account = await makeAccount();
  await makeCode(account, CODE);
  await makeCode(account, OTHER);
  given();
});
afterEach(() => overrideDeps(null));

/** Signs in with a code. */
const recover = (code: string, cookie?: string): Promise<Response> =>
  post('/api/auth/recovery', { code, locale: 'es' }, cookie);

describe('signing in with a recovery code', () => {
  it('works once for each code and counts as a fresh sign-in', async () => {
    const response = await recover('01AB-23CD-45EF-67GH');
    const [id = ''] = (cookieOf(response) ?? '').split('.');
    expect(await response.clone().json()).toEqual({
      account: { id: account, name: 'Ana' },
      fresh: true,
      me: { account, tag: await tagOf(id) },
    });
    expect(await deviceRow(id)).toMatchObject({
      account_id: account,
      auth_at: TEST_EPOCH,
      session_epoch: 1,
      locale: 'es',
    });
    expect(await eventsOf(account)).toEqual([
      ['code.used', id, { l: LABEL }],
      ['device.signin', id, { m: 'code', f: 1, l: LABEL }],
    ]);
    const used = Array.from(await sha256(CODE));
    for (const row of await rowsOf('recovery_codes'))
      expect(row['used_at']).toBe(String(row['code_hash']) === String(used) ? TEST_EPOCH : null);
    expect(await problemOf(await recover(CODE))).toEqual(MISS);
    expect((await recover(OTHER)).status).toBe(200);
  });

  it.each([
    'o1ab-23cd-45ef-67gh',
    'O1AB-23CD-45EF-67GH',
    '0iab 23cd 45ef 67gh',
    '0LAB23CD45EF67GH',
    ' \t0lAB - 23CD - 45EF - 67GH ',
    '01AB\u201323CD\u201445EF\u221267GH',
  ])('reads %j as it was meant', async (code) => {
    expect((await recover(code)).status).toBe(200);
  });

  it.each(['01AB-23CD-45EF-67G', '01AB-23CD-45EF-67GHJ', '01AB-23CD-45EF-67GU', '----', '0'])(
    'refuses %j',
    async (code) => {
      const before = await withoutCounters();
      const add = vi.fn();
      given({ usage: { add, flushDue: () => false } as never });
      expect(await problemOf(await recover(code))).toEqual(MISS);
      expect(add).toHaveBeenCalledWith('recovery_fail', 1);
      expect(await withoutCounters()).toEqual(before);
    },
  );

  it('tells the other devices, copies no address, and signs none of them out', async () => {
    const other = await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await makeDevice({ account });
    await recover(CODE);
    // They stay signed in, so each is told once, at the address it has when its turn comes.
    expect(await jobsNow()).toEqual([
      { id: `alert:${account}:1`, payload: { e: 'code.used', l: LABEL } },
    ]);
    expect((await rowsOf('accounts'))[0]).toMatchObject({ session_epoch: 1 });
    expect((await deviceRow(other.id))['push_endpoint']).toBe('https://push.example.com/1');
    expect((await post('/api/auth/signout', undefined, other.cookie)).status).toBe(200);
  });

  it('tells them also when it is used on a device that is signed in already', async () => {
    const known = await makeDevice({ account, authAt: TEST_EPOCH });
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await recover(CODE, known.cookie);
    expect(await jobsNow()).toEqual([
      { id: `alert:${account}:1`, payload: { e: 'code.used', l: LABEL } },
    ]);
  });

  it('keeps a known device, and uses no code on a phone of another account', async () => {
    const known = await makeDevice({ account });
    expect((cookieOf(await recover(CODE, known.cookie)) ?? '').split('.')[0]).toBe(known.id);
    const stranger = await makeDevice({ account: await makeAccount() });
    const before = await withoutCounters();
    expect(await problemOf(await recover(OTHER, stranger.cookie))).toEqual([
      409,
      'already_signed_in',
    ]);
    expect(await withoutCounters()).toEqual(before);
  });

  it('opens no account that is not active', async () => {
    const off = await makeAccount({ status: 'deactivated' });
    await makeCode(off, 'AAAABBBBCCCCDDDD');
    const before = await withoutCounters();
    expect(await problemOf(await recover('AAAA-BBBB-CCCC-DDDD'))).toEqual(MISS);
    expect(await withoutCounters()).toEqual(before);
  });

  it('works for the owner, as the last resort', async () => {
    const owner = await makeAccount({ role: 'owner' });
    await makeCode(owner, 'AAAABBBBCCCCDDDD');
    expect((await recover('AAAA-BBBB-CCCC-DDDD')).status).toBe(200);
  });

  it('takes a code used twice in one moment once', async () => {
    let first = 0;
    const twin = async (): Promise<void> => {
      given();
      first = (await recover(CODE)).status;
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardCode, twin)));
    const second = await recover(CODE);
    expect(first).toBe(200);
    expect(await problemOf(second)).toEqual(MISS);
    expect(await rowsOf('devices')).toHaveLength(1);
  });

  it('takes no code that was used while the account stayed as it was', async () => {
    const use = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE recovery_codes SET used_at = 1').run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardCode, use)));
    expect(await problemOf(await recover(CODE))).toEqual(MISS);
    expect(await rowsOf('devices')).toEqual([]);
  });
});

describe('the limits of recovery', () => {
  it('stop a phone at its 11th failure of a day', async () => {
    const guest = await makeDevice();
    for (let i = 0; i < 10; i += 1)
      expect(await problemOf(await recover('AAAABBBBCCCCDDDD', guest.cookie))).toEqual(MISS);
    const refused = await recover('AAAABBBBCCCCDDDD', guest.cookie);
    expect(refused.headers.get('retry-after')).not.toBeNull();
    expect(await problemOf(refused)).toEqual([429, 'rate_limited']);
    // A phone without a cookie is held by the limit of its address alone.
    expect(await problemOf(await recover('AAAABBBBCCCCDDDD'))).toEqual(MISS);
    // A good code still works on the phone that failed so often.
    expect((await recover(CODE, guest.cookie)).status).toBe(200);
  });

  it('let nobody keep the others out: after 200 junk attempts a good code works', async () => {
    const add = vi.fn();
    given({ usage: { add, flushDue: () => false } as never });
    for (let i = 0; i < 200; i += 1)
      expect(await problemOf(await recover('AAAABBBBCCCCDDDD'))).toEqual(MISS);
    expect(await rowsOf('counters')).toEqual([]);
    // The owner still hears of so many failures.
    expect(add.mock.calls.filter(([metric]) => metric === 'recovery_fail')).toHaveLength(200);
    expect((await recover(CODE)).status).toBe(200);
  });

  it('are not touched by a text that cannot be a code, and nothing is read for it', async () => {
    const guest = await makeDevice();
    // The first request of an isolate also checks its settings.
    await recover(CODE);
    log.requests.length = 0;
    for (let i = 0; i < 11; i += 1)
      expect(await problemOf(await recover('01AB-23CD', guest.cookie))).toEqual(MISS);
    expect(await problemOf(await recover('----'))).toEqual(MISS);
    expect(await rowsOf('counters')).toEqual([]);
    // The session of the phone is the one thing asked for.
    expect(new Set(log.requests.map(({ q }) => q))).toEqual(new Set([1, 0]));
    expect(log.requests.at(-1)?.q).toBe(0);
  });

  it('hold the budget, and no code gets into the log', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await recover('AAAABBBBCCCCDDDD');
    await expectBudget('POST /api/auth/recovery#good', given, () => recover(CODE));
    expect(JSON.stringify([log.requests, log.errors])).not.toMatch(/AAAA|01AB/);
  });
});
