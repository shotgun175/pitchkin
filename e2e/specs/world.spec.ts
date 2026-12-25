import type { Page } from '@playwright/test';
import type { JoinPeekReply, SyncReply } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import { ORIGIN } from '../people';
import { NAMES } from '../world';

test.skip(
  () => test.info().project.name !== 'iphone-webkit',
  'the servers are the same for every project',
);

/** Asks the API with the session of a page that is still empty. */
async function ask<T>(page: Page, path: string, data: object): Promise<T> {
  const answer = await page
    .context()
    .request.post(`${ORIGIN}${path}`, { data, headers: { Origin: ORIGIN } });
  return (await answer.json()) as T;
}
const whoIs = async (page: Page): Promise<SyncReply> =>
  ask(page, '/api/sync', {
    ...{ tag: null, account: null, cursors: {}, account_seq: null, account_rev: null },
    ...{ client_version: '1.0.0', ops: [], diag: null },
  });

test('the people of a world are made once, and each of their phones is a new one', async ({
  worldIn,
}) => {
  let phones = 0;
  const count = (): void => void (phones += 1);
  const [english, other] = ['en-US', 'en-XA'].map((locale) => worldIn({ locale }, count));
  if (english === undefined || other === undefined) throw new Error('there are two');

  const robin = await english.robin();
  const again = await other.robin();
  expect(again.context()).not.toBe(robin.context());
  expect(await again.evaluate(() => navigator.language)).toBe('en-XA');
  const { me, account } = await whoIs(robin);
  expect(account?.set?.profile.name).toBe(NAMES.robin);
  expect((await whoIs(again)).me).toEqual(me);

  const bo = await english.bo();
  expect((await whoIs(bo)).me.account).toBeNull();
  expect((await whoIs(await other.bo())).me).toEqual((await whoIs(bo)).me);

  const trip = await english.trip();
  expect(await other.trip()).toEqual(trip);
  const { seats } = await ask<JoinPeekReply>(await other.visitor(), '/api/join/peek', {
    group: trip.id,
    secret: trip.secret,
  });
  // The page of the link does not offer a name that belongs to an account.
  expect(seats.map(({ name }) => name).sort()).toEqual([NAMES.bo, ...NAMES.others].sort());

  // Now everything is there, so another phone costs one context and nothing else.
  phones = 0;
  await english.robin();
  expect(phones).toBe(1);
});
