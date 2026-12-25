import { newEntityId, type PhoneOp, type SyncReply } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { OWNER_INVITE } from '../stack';

test.skip(
  () => !['iphone-webkit', 'iphone-chromium'].includes(test.info().project.name),
  'the servers are the same for every project, so two engines are enough',
);

/** A sync that brings nothing. */
const PULL = {
  ...{ tag: null, account: null, cursors: {}, account_seq: null, account_rev: null },
  ...{ client_version: '1.0.0', ops: [], diag: null },
};
const setName = (g: string, name: string, more: { b: number; ep?: number }): PhoneOp => ({
  ...{ id: newEntityId(clock, rng), g, at: clock.now(), k: 'group.set', p: { name } },
  ...more,
});

test('the servers are up, and every path that is no file is the app', async ({ page, request }) => {
  const health = await request.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json()).toMatchObject({ ok: true, env: 'ok', maintenance: false });
  const index = await (await request.get('/')).text();
  const deep = await request.get('/g/some/deep/path');
  expect(deep.status()).toBe(200);
  expect(await deep.text()).toBe(index);
  expect(deep.headers()['x-frame-options']).toBe('DENY');
  // The API answers for its own paths, also for those that it does not have.
  const missing = await request.get('/api/nothing');
  expect(missing.status()).toBe(404);
  expect(await missing.json()).toMatchObject({ code: 'not_found' });

  // The page itself has no heading: only an app that runs shows one, if only to say that it has no such screen.
  await page.goto('/some/deep/path');
  await expect(page.getByRole('heading').first()).toBeVisible();
});

test('a new account is signed in on its phone, in the page too', async ({ account, api, page }) => {
  const robin = await account('Robin');
  const answer = await api(robin.context, 'POST', '/api/sync', PULL);
  expect(answer.status()).toBe(200);
  const { me, account: own } = (await answer.json()) as SyncReply;
  expect(me.account).toBe(robin.id);
  expect(own?.set?.profile).toMatchObject({ name: 'Robin', email: robin.email });

  // The cookie is there for what the page asks, and for nobody else's.
  const pull = (body: unknown): Promise<number> =>
    fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(({ status }) => status);
  await robin.page.goto('/');
  expect(await robin.page.evaluate(pull, PULL)).toBe(200);
  await page.goto('/');
  expect(await page.evaluate(pull, PULL)).toBe(401);
});

test('what the pages of people ask for beyond this machine is refused and recorded', async ({
  account,
  group,
  guest,
  offsite,
}) => {
  const robin = await account('Robin');
  const bo = await guest((await group(robin, { name: 'Trip', seats: ['Bo'] })).path, 'Bo');
  for (const [{ page }, path] of [
    [robin, 'account'],
    [bo, 'guest'],
  ] as const) {
    // The policy of the app would stop a request of its page before anybody hears of it.
    await expect(page.goto(`https://example.com/${path}`)).rejects.toThrow();
  }
  expect(offsite.urls).toEqual(['https://example.com/account', 'https://example.com/guest']);
  offsite.urls.length = 0;
});

test('what one phone does, another one reads', async ({ account, group, guest, api, sendOps }) => {
  const robin = await account('Robin');
  const trip = await group(robin, { name: 'Lake trip', seats: ['Bo', 'Kim'] });
  const bo = await guest(trip.path, 'Bo');
  const newcomer = await guest(trip.path, 'Alex');

  const seen = await sendOps(bo.context, []);
  expect(seen.groups).toMatchObject([{ g: trip.id, name: 'Lake trip', via: 'guest', epoch: 1 }]);
  const loaded = await api(newcomer.context, 'GET', `/api/groups/${trip.id}/bootstrap`);
  const { first } = (await loaded.json()) as { first: { seats: { id: string; name: string }[] } };
  expect(first.seats.map(({ name }) => name).sort()).toEqual(['Alex', 'Bo', 'Kim', 'Robin']);
  // Bo took the name that was there and made no second one.
  expect(first.seats.find(({ name }) => name === 'Bo')?.id).toBe(seen.groups[0]?.seat);
});

test('a change needs the tag and the account of the phone that sends it', async ({
  account,
  group,
  api,
  sendOps,
}) => {
  const robin = await account('Robin');
  const { id } = await group(robin, { name: 'Before', seats: [] });
  const op = setName(id, 'After', { b: 1, ep: 1 });
  const { me, groups } = await sendOps(robin.context, []);
  expect(groups[0]?.rev).toBe(1);
  for (const wrong of [
    { tag: `${me.tag.startsWith('0') ? '1' : '0'}${me.tag.slice(1)}`, account: me.account },
    { tag: null, account: me.account },
    { tag: me.tag, account: null },
  ]) {
    const answer = await api(robin.context, 'POST', '/api/sync', { ...PULL, ...wrong, ops: [op] });
    // The request is fine; what became of the change is in its result.
    expect(answer.status()).toBe(200);
    const { results } = (await answer.json()) as SyncReply;
    expect(results).toEqual([{ id: op.id, status: 409, code: 'busy' }]);
  }
  const { results } = await sendOps(robin.context, [op]);
  expect(results).toMatchObject([{ id: op.id, status: 200, rev: 2 }]);
});

test('a change to a copy needs the epoch of that copy', async ({ account, group, sendOps }) => {
  const robin = await account('Robin');
  const { id } = await group(robin, { name: 'Before', seats: [] });
  const without = await sendOps(robin.context, [setName(id, 'Without', { b: 1 })]);
  expect(without.results).toMatchObject([{ status: 409, code: 'conflict' }]);
  const { results } = await sendOps(robin.context, [setName(id, 'With', { b: 1, ep: 1 })]);
  expect(results).toMatchObject([{ status: 200 }]);
  expect((await sendOps(robin.context, [])).groups[0]?.name).toBe('With');
});

test('a group gets more names than fit in one request', async ({ account, group, guest, api }) => {
  const robin = await account('Robin');
  const seats = Array.from({ length: 60 }, (_, index) => `Person ${index}`);
  const { id, path } = await group(robin, { name: 'Many', seats });
  const late = await guest(path, 'Person 59');
  const loaded = await api(late.context, 'GET', `/api/groups/${id}/bootstrap`);
  const { first } = (await loaded.json()) as { first: { seats: unknown[] } };
  expect(first.seats).toHaveLength(61);
});

test('an invite is good, and each is another one', async ({ invite, api, context }) => {
  const [one, two] = [await invite(), await invite()];
  expect(one.id).not.toBe(two.id);
  for (const { id, secret, path } of [one, two]) {
    expect(path).toBe(`/i/${id}#${secret}`);
    const answer = await api(context, 'POST', '/api/invites/check', { id, secret });
    expect(await answer.json()).toEqual({ state: 'valid' });
  }
  // Looking at the owner's does not use it up. Once a test of this run made the owner, it is used.
  const { id, secret } = OWNER_INVITE;
  const answer = await api(context, 'POST', '/api/invites/check', { id, secret });
  expect(await answer.json()).toEqual({ state: 'valid' });
});

test('the emulator hands over the link of an email', async ({ account, mailLink, api, page }) => {
  const robin = await account('Robin');
  const { context, email } = robin;
  const asked = await api(context, 'POST', '/api/auth/reset', { email, locale: 'en' });
  expect(asked.status()).toBe(200);
  const link = new URL(await mailLink(email, 'PASSWORD_RESET'));
  expect(link.origin).toBe('http://127.0.0.1:9099');
  expect(link.searchParams.get('mode')).toBe('resetPassword');
  // Asked for again, it is the newer one, as soon as that is there.
  await api(context, 'POST', '/api/auth/reset', { email, locale: 'en' });
  await expect.poll(() => mailLink(email, 'PASSWORD_RESET')).not.toBe(link.href);
  await page.goto('/');
  // The page may ask the emulator, which its content policy has to allow.
  const status = await page.evaluate(
    (base) => fetch(`${base}/`).then((answer) => answer.status),
    link.origin,
  );
  expect(status).toBe(200);
});

test('the breached passwords are never asked for', async ({ account, api, page }) => {
  const robin = await account('Robin');
  const ask = (): Promise<unknown> =>
    fetch('/api/auth/pwned-range', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: '00000' }),
    }).then((answer) => answer.json());
  for (const each of [page, robin.page]) {
    await each.goto('/');
    expect(await each.evaluate(ask)).toEqual({ range: null });
  }
  await expect(
    api(robin.context, 'POST', '/api/auth/pwned-range', { prefix: '00000' }),
  ).rejects.toThrow('would leave this machine');
  // A test that wants another answer sets its own route.
  await robin.context.route('**/api/auth/pwned-range', (route) =>
    route.fulfill({ json: { range: 'mine' } }),
  );
  expect(await robin.page.evaluate(ask)).toEqual({ range: 'mine' });
});
