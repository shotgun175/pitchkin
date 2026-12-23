import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/env';
import type { SendAnswer } from '../../src/ports/push-sender';
import { padPayload } from '../../src/push/payload';
import { outcomeStmts, sendWaves, type Target, type WaveResult } from '../../src/push/send';
import { ledger } from './../helpers/db';
import { fakeSender, subscriptionAt } from '../helpers/push';
import { deviceRow, emptyLedger } from '../helpers/signin';
import { makeDevice } from '../helpers/world';

const DAY = 86_400_000;
const APPLE = 'https://web.push.apple.com/';
const GOOGLE = 'https://fcm.googleapis.com/';
const cfg = parseConfig(env);
const body = padPayload({ v: 1, k: 'owner', m: 'csp' });

beforeEach(emptyLedger);

/** Sends to some targets, as a job does. */
const waves = (
  sender: ReturnType<typeof fakeSender>,
  targets: Target[],
  o: { max?: number; rotatedAt?: number | null } = {},
): Promise<WaveResult> =>
  sendWaves(sender, targets, () => Promise.resolve(body), {
    cfg,
    max: 20,
    ttl: 86_400,
    urgency: 'normal',
    scope: 'scope',
    now: TEST_EPOCH,
    rotatedAt: null,
    ...o,
  });

/** A target without a device. */
const copied = (endpoint: string, tries?: number): Target => ({
  deviceId: null,
  sub: subscriptionAt(endpoint),
  ...(tries === undefined ? {} : { tries }),
});

/** A device with a subscription and some failures, as a target. */
async function phone(failures = 0, endpoint = `${APPLE}1`): Promise<Target & { deviceId: string }> {
  const { id } = await makeDevice({ endpoint });
  await env.LEDGER.prepare('UPDATE devices SET push_failures = ?2 WHERE id = ?1')
    .bind(id, failures)
    .run();
  return { deviceId: id, sub: subscriptionAt(endpoint) };
}

/** Sends to one phone, stores what came of it, and gives its row and what is left. */
async function outcome(
  answer: SendAnswer | number,
  o: { failures?: number; rotatedAt?: number | null; tries?: number } = {},
): Promise<{ result: WaveResult; endpoint: unknown; failures: unknown }> {
  const { failures = 0, tries, ...rest } = o;
  const target = { ...(await phone(failures)), ...(tries === undefined ? {} : { tries }) };
  const result = await waves(
    fakeSender(() => answer),
    [target],
    rest,
  );
  const stmts = outcomeStmts(result);
  if (stmts.length > 0) await ledger().batch(stmts);
  const row = await deviceRow(target.deviceId);
  expect([row['push_p256dh'] === null, row['push_auth'] === null]).toEqual(
    Array.from({ length: 2 }, () => row['push_endpoint'] === null),
  );
  return { result, endpoint: row['push_endpoint'], failures: row['push_failures'] };
}
const KEPT = `${APPLE}1`;

describe('what a push service answers', () => {
  it.each([201, 202])('%i ends the failures in a row, and is no more than that', async (status) => {
    const { result, endpoint, failures } = await outcome(status, { failures: 3 });
    expect([endpoint, failures]).toEqual([KEPT, 0]);
    expect(result).toMatchObject({ left: [], sent: 1, authErrors: 0, refused: 0 });
    expect(result.done).toHaveLength(1);
  });

  it('201 without failures before writes nothing', async () => {
    const target = await phone();
    const result = await waves(fakeSender(), [target]);
    const [stmt] = outcomeStmts(result);
    const { rowsWritten } = await ledger().run(stmt?.sql ?? '', ...(stmt?.params ?? []));
    expect(rowsWritten).toBe(0);
  });

  it.each([404, 410])('%i drops the subscription at once', async (status) => {
    const { result, endpoint, failures } = await outcome(status);
    expect([endpoint, failures, result.left]).toEqual([null, 0, []]);
  });

  it.each([{ status: 0 } as const, 500, 503, 301])(
    '%j counts a failure and is tried again',
    async (answer) => {
      const { result, endpoint, failures } = await outcome(answer, { failures: 1 });
      expect([endpoint, failures]).toEqual([KEPT, 2]);
      expect(result.left).toHaveLength(1);
      expect(result.limited.size).toBe(0);
    },
  );

  it('the fifth failure in a row drops the subscription', async () => {
    expect(await outcome(500, { failures: 3 })).toMatchObject({ endpoint: KEPT, failures: 4 });
    expect(await outcome(500, { failures: 4 })).toMatchObject({ endpoint: null });
  });

  it('429 counts no failure and says when to come back, in a minute at least', async () => {
    const waits = [
      [null, 60],
      [5, 60],
      [61, 61],
      [600, 600],
      [9_999_999, 86_400],
    ] as const;
    for (const [retryAfter, seconds] of waits) {
      const { result, endpoint, failures } = await outcome({ status: 429, retryAfter });
      expect([endpoint, failures]).toEqual([KEPT, 0]);
      expect(result.limited).toEqual(
        new Map([['https://web.push.apple.com', TEST_EPOCH + seconds * 1_000]]),
      );
      expect(result.left).toMatchObject([{ tries: 1 }]);
    }
  });

  it('429 again on the run after counts a failure', async () => {
    const { result, failures } = await outcome({ status: 429, retryAfter: null }, { tries: 1 });
    expect(failures).toBe(1);
    expect(result.left).toMatchObject([{ tries: 1 }]);
    const last = await outcome({ status: 429, retryAfter: null }, { tries: 1, failures: 4 });
    expect(last.endpoint).toBeNull();
  });

  it('something else between two 429 breaks the row', async () => {
    const { result } = await outcome(500, { tries: 1 });
    expect(result.left[0]).not.toHaveProperty('tries');
  });

  it.each([400, 413, 406])('%i is a fault of ours: no retry, nothing changes', async (status) => {
    const { result, endpoint, failures } = await outcome(status, { failures: 2 });
    expect([endpoint, failures]).toEqual([KEPT, 2]);
    expect(result).toMatchObject({ left: [], refused: 1, authErrors: 0 });
  });

  it.each([401, 403])('%i is counted, and the subscription stays', async (status) => {
    const { result, endpoint, failures } = await outcome(status, { failures: 2 });
    expect([endpoint, failures]).toEqual([KEPT, 2]);
    expect(result).toMatchObject({ left: [], authErrors: 1 });
  });

  it.each([401, 403])('%i in the 30 days after a new key drops it instead', async (status) => {
    const at = (days: number): number => TEST_EPOCH - days * DAY;
    const early = await outcome(status, { rotatedAt: at(29) });
    expect([early.endpoint, early.result.authErrors]).toEqual([null, 0]);
    const late = await outcome(status, { rotatedAt: at(31) });
    expect([late.endpoint, late.result.authErrors]).toEqual([KEPT, 1]);
  });

  it('is not held against a subscription that the phone replaced meanwhile', async () => {
    const targets = [await phone(4), await phone(4), await phone(4)];
    const answers = [410, 500, 201];
    const result = await waves(
      fakeSender((_, nth) => answers[nth - 1] ?? 201),
      targets,
    );
    await env.LEDGER.prepare('UPDATE devices SET push_endpoint = ?1, push_failures = 1')
      .bind(`${APPLE}new`)
      .run();
    await ledger().batch(outcomeStmts(result));
    for (const { deviceId } of targets)
      expect(await deviceRow(deviceId)).toMatchObject({
        push_endpoint: `${APPLE}new`,
        push_failures: 1,
      });
  });
});

describe('the waves', () => {
  it('send to at most as many as they may, 6 side by side', async () => {
    const targets = Array.from({ length: 13 }, (_, i) => copied(`${APPLE}${i}`));
    const few = fakeSender();
    const result = await waves(few, targets, { max: 5 });
    expect([few.sent.length, result.sent, result.left.length]).toEqual([5, 5, 8]);
    expect(result.left).toEqual(targets.slice(5));
    const all = fakeSender();
    expect(await waves(all, targets)).toMatchObject({ sent: 13, left: [] });
    expect(all.most()).toBe(6);
    expect((await waves(fakeSender(), targets, { max: 0 })).left).toHaveLength(13);
  });

  it('give each device a topic of its own, and every send the same options', async () => {
    const sender = fakeSender();
    await waves(sender, [await phone(), await phone(), copied(`${APPLE}a`), copied(`${APPLE}b`)]);
    expect(new Set(sender.sent.map(({ topic }) => topic)).size).toBe(4);
    for (const sent of sender.sent)
      expect(sent).toMatchObject({ ttl: 86_400, urgency: 'normal', bytes: 512 });
  });

  it('stop for a service that asks to wait, and go on with the others', async () => {
    const apple = Array.from({ length: 9 }, (_, i) => copied(`${APPLE}${i}`));
    const google = [copied(`${GOOGLE}1`), copied(`${GOOGLE}2`)];
    const sender = fakeSender(({ endpoint }) =>
      endpoint === `${APPLE}3` ? { status: 429, retryAfter: 90 } : 201,
    );
    const result = await waves(sender, [...apple, ...google]);
    // The first wave was under way already; of the second only the other service is asked.
    expect(sender.sent.map(({ to }) => to.endpoint)).toEqual([
      ...apple.slice(0, 6).map(({ sub }) => sub.endpoint),
      ...google.map(({ sub }) => sub.endpoint),
    ]);
    expect(result.left.map(({ sub, tries }) => [sub.endpoint, tries])).toEqual([
      [`${APPLE}3`, 1],
      [`${APPLE}6`, undefined],
      [`${APPLE}7`, undefined],
      [`${APPLE}8`, undefined],
    ]);
    expect([...result.limited.keys()]).toEqual(['https://web.push.apple.com']);
  });

  it('give up on a copied subscription after 5 tries, since no row counts for it', async () => {
    let left = [copied(`${APPLE}1`)];
    const sender = fakeSender((_, nth) => (nth === 2 ? { status: 429, retryAfter: null } : 500));
    let runs = 0;
    for (; runs < 9 && left.length > 0; runs += 1) left = (await waves(sender, left)).left;
    expect(runs).toBe(5);
    expect(outcomeStmts(await waves(fakeSender(), [copied(`${APPLE}1`)]))).toEqual([]);
  });
});
