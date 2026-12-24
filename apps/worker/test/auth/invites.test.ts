import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import { memoryLogger } from '../helpers/fakes';
import { problemOf } from '../helpers/request';
import { emptyLedger, expectBudget, post, rowsOf, withoutCounters } from '../helpers/signin';
import { withTokens } from '../helpers/tokens';
import {
  makeAccount,
  makeDevice,
  makeGroup,
  makeInvite,
  makeOwnerInvite,
  makeSeat,
  type Invite,
} from '../helpers/world';

let log = memoryLogger();
let ana = '';
/** Replaces some parts beside the fixed time and the log. */
const given = (partial: Partial<Deps> = {}): void => {
  withTokens({ log, clock: testClock(TEST_EPOCH), ...partial });
};
beforeEach(async () => {
  log = memoryLogger();
  await emptyLedger();
  ana = await makeAccount();
  given();
});
afterEach(() => overrideDeps(null));

/** Asks what an invite is worth. */
const check = (invite: Invite, cookie?: string): Promise<Response> =>
  post('/api/invites/check', invite, cookie);
/** What the answer to a check says. */
const stateOf = async (invite: Invite): Promise<unknown> => (await check(invite)).json();

describe('checking an invite', () => {
  it('tells the holder what it is worth, and writes nothing', async () => {
    const day = 86_400_000;
    const good = await makeInvite(ana);
    const last = await makeInvite(ana, { expiresAt: TEST_EPOCH + 1 });
    const expired = await makeInvite(ana, { expiresAt: TEST_EPOCH });
    const used = await makeInvite(ana, { usedAt: TEST_EPOCH - 1, expiresAt: TEST_EPOCH - day });
    const revoked = await makeInvite(ana, { revokedAt: TEST_EPOCH - 1 });
    const gone = await makeInvite(await makeAccount({ status: 'deactivated' }));
    const before = await withoutCounters();
    expect(await stateOf(good)).toEqual({ state: 'valid' });
    expect(await stateOf(last)).toEqual({ state: 'valid' });
    expect(await stateOf(expired)).toEqual({ state: 'expired' });
    expect(await stateOf(used)).toEqual({ state: 'used' });
    expect(await stateOf(revoked)).toEqual({ state: 'revoked' });
    expect(await stateOf(gone)).toEqual({ state: 'revoked' });
    expect(await withoutCounters()).toEqual(before);
    expect(await rowsOf('counters')).toEqual([]);
  });

  it('names the place it is for, while it is good', async () => {
    const group = await makeGroup({ name: 'Lakeside cabin' });
    const seat = await makeSeat(group, { name: 'Bo' });
    expect(await stateOf(await makeInvite(ana, { group, seat }))).toEqual({
      state: 'valid',
      seat: 'Bo',
      group: 'Lakeside cabin',
    });
    const over = await makeInvite(ana, { group, seat, expiresAt: TEST_EPOCH });
    expect(await stateOf(over)).toEqual({ state: 'expired' });
  });

  it('answers a wrong secret and an unknown id alike', async () => {
    const good = await makeInvite(ana);
    const other = await makeInvite(ana);
    // The first request of an isolate also checks its settings.
    await check(good);
    const answers = [];
    for (const invite of [
      { id: good.id, secret: other.secret },
      { id: 'A'.repeat(22), secret: good.secret },
      { id: 'owner', secret: good.secret },
    ]) {
      const response = await check(invite);
      answers.push([response.status, [...response.headers], await response.text()]);
    }
    expect(answers[0]).toMatchObject([404, expect.anything(), expect.stringContaining('invite_')]);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(log.requests.map(({ q }) => q).slice(1)).toEqual([1, 1, 1]);
  });

  it('answers for a name of a group that is being erased as for an invite nobody made', async () => {
    const group = await makeGroup({ deletedAt: TEST_EPOCH - 2, purgingAt: TEST_EPOCH - 1 });
    const seat = await makeSeat(group);
    const invites = [
      { ...(await makeInvite(ana)), id: 'A'.repeat(22) },
      await makeInvite(ana, { group, seat }),
      await makeInvite(ana, { group, seat, usedAt: TEST_EPOCH - 1 }),
    ];
    const options = (invite: Invite): Promise<Response> =>
      post('/api/auth/passkey/options', { purpose: 'signup', invite });
    await check(await makeInvite(ana));
    for (const ask of [check, options]) {
      const answers = [];
      for (const invite of invites) {
        const response = await ask(invite);
        answers.push([response.status, [...response.headers], await response.text()]);
      }
      expect(answers[0]).toMatchObject([
        404,
        expect.anything(),
        expect.stringContaining('invite_'),
      ]);
      expect(answers).toEqual([answers[0], answers[0], answers[0]]);
    }
    expect(new Set(log.requests.map(({ q }) => q).slice(1))).toEqual(new Set([1]));
  });

  it('lets a phone fail 10 times a day', async () => {
    const good = await makeInvite(ana);
    const wrong = { ...good, secret: 'A'.repeat(43) };
    const device = await makeDevice();
    for (let i = 0; i < 10; i += 1)
      expect(await problemOf(await check(wrong, device.cookie))).toEqual([404, 'invite_invalid']);
    const refused = await check(wrong, device.cookie);
    expect(refused.headers.get('retry-after')).not.toBeNull();
    expect(await problemOf(refused)).toEqual([429, 'rate_limited']);
    expect(await rowsOf('counters')).toMatchObject([{ bucket: `invite_fail:${device.id}`, n: 10 }]);
  });

  it('knows the link of the owner until the owner exists', async () => {
    const owner = await makeOwnerInvite();
    expect(await stateOf(owner)).toEqual({ state: 'valid' });
    expect(await problemOf(await check({ ...owner, secret: 'A'.repeat(43) }))).toEqual([
      404,
      'invite_invalid',
    ]);
  });

  it('keeps ids and secrets out of the log and stays in its budget', async () => {
    const good = await makeInvite(ana);
    await check(good);
    await check({ ...good, secret: 'A'.repeat(43) });
    const lines = JSON.stringify([log.requests, log.errors]);
    expect(lines).not.toContain(good.id);
    expect(lines).not.toContain(good.secret);
    await expectBudget('POST /api/invites/check#good', given, () => check(good));
  });
});
