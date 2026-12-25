import { TEST_EPOCH } from '@pitchkin/testkit';
import { beforeAll, describe, expect, it } from 'vitest';
import { ROUTES } from '../../src/routes';
import type { Dump } from '../helpers/db';
import { run } from '../helpers/join';
import { makeToken } from '../helpers/tokens';
import { keepLedger, takeChanges } from './ledger';
import { BASE, nameOf } from './matrix';
import { REQUESTS, type Sent, type Setting } from './requests';
import { cookiesOf, outcomeOf, prepare, send, type Answer } from './sending';
import { buildWorld, type World } from './world';

let world: World;
let kept: Dump;

beforeAll(async () => {
  prepare();
  world = await buildWorld();
  kept = await keepLedger();
}, 60_000);

/** The secret of a cookie that is not the one of its device. */
const WRONG_SECRET = 'x'.repeat(43);
/** The device whose sign-in replaced its secret a moment ago. */
const device = (): string => world.people.accountFresh.device ?? '';

/** The plain request of a route, about the group of the device. */
async function plain(route: string): Promise<Sent> {
  const { people, groups } = world;
  const setting: Setting = {
    ...{ world, person: people.accountFresh, group: groups.own, stranger: groups.other },
    config: prepare(),
  };
  const sent = await REQUESTS[`${route}, ${BASE}`]?.(setting);
  if (sent === undefined) throw new Error('no request');
  return sent;
}

/** All of an answer that can tell one cookie from another. */
const whole = ({ status, text, headers }: Answer): unknown => [status, text, [...headers]];

const closed = ROUTES.filter(({ auth }) => auth !== 'none').map(nameOf);
const open = ROUTES.filter(({ auth }) => auth === 'none').map(nameOf);

describe('a cookie that opens nothing, at a route that needs a session', () => {
  it.each(closed)('is refused and stays, also with the secret of before: %s', async (route) => {
    const sent = await plain(route);
    const wrong = await send(sent, `${device()}.${WRONG_SECRET}`);
    expect(outcomeOf(wrong)).toBe('401 signed_out');
    expect(cookiesOf(wrong).names).toEqual([]);
    // Neither the secret that a sign-in replaced nor a device that never was gets another answer.
    for (const cookie of [world.replacedCookie, `${'n'.repeat(22)}.${WRONG_SECRET}`, undefined])
      expect(whole(await send(sent, cookie))).toEqual(whole(wrong));
    expect(await takeChanges()).toEqual([]);
  });

  it.each(closed)('is told nothing of what became of a device: %s', async (route) => {
    const sent = await plain(route);
    const { deviceRevoked, deviceExpired, accountDeactivated } = world.people;
    const wrong = await send(sent, `${device()}.${WRONG_SECRET}`);
    // Only the cookie of the device itself hears that it was signed out.
    for (const { device: id } of [deviceRevoked, deviceExpired, accountDeactivated])
      expect(whole(await send(sent, `${id}.${WRONG_SECRET}`))).toEqual(whole(wrong));
    expect(await takeChanges()).toEqual([]);
  });

  it.each(closed)('is taken away when it holds no session at all: %s', async (route) => {
    const answer = await send(await plain(route), 'no.session');
    expect(outcomeOf(answer)).toBe('401 signed_out');
    expect(cookiesOf(answer).names).toEqual(['no session']);
    expect(answer.headers.get('clear-site-data')).toBeNull();
    expect(await takeChanges()).toEqual([]);
  });
});

describe('the secret that a sign-in replaced, at a route for everybody', () => {
  it.each(open)('is worth no more than no cookie: %s', async (route) => {
    const sent = await plain(route);
    const answer = await send(sent, world.replacedCookie);
    await takeChanges();
    // The ceremony of a passkey belongs to the device of the session, which there is none of here.
    const expected = route.endsWith('/passkey/verify') ? '401 challenge_invalid' : 'ok';
    expect(outcomeOf(answer)).toBe(expected);
    const { session } = cookiesOf(answer);
    if (session !== null) expect(session.split('.')[0]).not.toBe(device());
  });

  /** Signs in as an account with the old secret and gives the device that the answer signs in. */
  async function signIn(as: 'account' | 'accountFresh', at = TEST_EPOCH): Promise<unknown> {
    const { subject, email } = world.people[as];
    if (at !== TEST_EPOCH) await run('UPDATE devices SET auth_at = ?2 WHERE id = ?1', device(), at);
    const base = await plain('POST /api/auth/signin');
    const body = { idToken: await makeToken({ sub: subject, email }), locale: 'en' };
    const answer = await send({ ...base, body }, world.replacedCookie);
    await takeChanges();
    expect(outcomeOf(answer)).toBe('ok');
    return cookiesOf(answer).session?.split('.')[0];
  }

  it('goes on with the device when the same account signs in again within 10 minutes', async () => {
    expect(await signIn('accountFresh')).toBe(device());
  });

  it.each([
    ['another account signs in', 'account', TEST_EPOCH],
    ['the sign-in is more than 10 minutes old', 'accountFresh', TEST_EPOCH - 600_001],
  ] as const)('makes a new device when %s', async (_, as, at) => {
    const id = await signIn(as, at);
    expect(id).toEqual(expect.any(String));
    expect(kept.devices.map((row) => row['id'])).not.toContain(id);
  });
});
