import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { toB64url } from '../../src/ports/b64';
import { configPart, vapidFingerprint } from '../../src/sync/config';
import { ctxOf, person, visitor, type Who } from '../helpers/apply';
import { given, log, sync } from '../helpers/sync';
import { makeDevice } from '../helpers/world';

afterEach(() => overrideDeps(null));

/** The first 16 characters of a text's hash. */
async function short(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toB64url(new Uint8Array(hash)).slice(0, 16);
}

/** An isolate keeps the notice for a minute, so each test has minutes of its own. */
let minutes = 0;
const later = (): number => TEST_EPOCH + (minutes += 2) * 60_000;

/** Stores the owner's notice as it is written, or none. */
async function notice(text: string | null): Promise<void> {
  await env.LEDGER.prepare("DELETE FROM meta WHERE key = 'notice'").run();
  if (text !== null)
    await env.LEDGER.prepare("INSERT INTO meta (key, value) VALUES ('notice', ?1)")
      .bind(text)
      .run();
}

const NOTICE = {
  id: 'n1',
  level: 'info',
  created: TEST_EPOCH - 5,
  expires: TEST_EPOCH + 10 * 86_400_000,
  text: { en: 'Back at noon', de: 'Mittags wieder da', 'pt-BR': 'De volta ao meio-dia' },
};

describe('the settings a sync brings', () => {
  it('are the key for notices, the oldest app version, and whether this phone gets notices', async () => {
    given({}, later());
    await notice(null);
    const { config } = await sync(await visitor());
    const fp = await short(env.VAPID_PUBLIC_KEY);
    expect(config).toEqual({
      vapid: { key: env.VAPID_PUBLIC_KEY, fp },
      push: { fp, subscribed: false, ep: null },
      min_version: env.MIN_CLIENT_VERSION,
      notices: [],
    });
    const endpoint = 'https://push.example/SENTINEL';
    const { id: device, cookie } = await makeDevice({ endpoint });
    const reply = await sync({ device, account: null, cookie });
    expect(reply.config.push).toEqual({ fp, subscribed: true, ep: await short(endpoint) });
    expect(JSON.stringify(reply)).not.toContain('SENTINEL');
    expect(
      await vapidFingerprint({ ...ctxOf(await visitor()).deps.env, vapidPublicKey: 'x' }),
    ).toBe(await short('x'));
  });
});

describe('the notice of the owner', () => {
  /** The notices a phone of a language gets. */
  async function noticesFor(locale: string | null, now: number): Promise<unknown> {
    const ctx = ctxOf(await visitor(), { now });
    if (ctx.session) ctx.session.locale = locale;
    return (await configPart(ctx)).notices;
  }

  it.each([
    ['de', 'Mittags wieder da'],
    ['de-AT', 'Mittags wieder da'],
    ['pt-BR', 'De volta ao meio-dia'],
    ['fr', 'Back at noon'],
    ['constructor', 'Back at noon'],
    [null, 'Back at noon'],
  ])('comes in the language of the phone, or in English: %s', async (locale, text) => {
    await notice(JSON.stringify(NOTICE));
    expect(await noticesFor(locale, later())).toEqual([
      { id: 'n1', code: 'info', since: NOTICE.created, text },
    ]);
  });

  it('goes when it has expired, also between two readings', async () => {
    const now = later();
    await notice(JSON.stringify({ ...NOTICE, expires: now + 1_000 }));
    expect(await noticesFor('en', now)).toHaveLength(1);
    expect(await noticesFor('en', now + 1_000)).toEqual([]);
  });

  it('is read once a minute', async () => {
    const now = later();
    await notice(null);
    const cost = async (at: number): Promise<number> => {
      const ctx = ctxOf(await visitor(), { now: at });
      await configPart(ctx);
      return ctx.deps.db.usage.queries;
    };
    expect(await cost(now)).toBe(1);
    await notice(JSON.stringify(NOTICE));
    expect(await cost(now + 59_999)).toBe(0);
    expect(await noticesFor('en', now + 59_999)).toEqual([]);
    expect(await noticesFor('en', now + 60_000)).toHaveLength(1);
  });

  it.each(['no json', 'null', '[]', '{"id":"n1"}', '{"text":{"en":5},"expires":99999999999999}'])(
    'that cannot be read stops no sync: %s',
    async (text) => {
      await notice(text);
      expect(await noticesFor('en', later())).toEqual([]);
    },
  );
});

describe('the account part', () => {
  /** Gives an account some events and gives its numbers. */
  async function withEvents(n: number): Promise<{ ana: Who; id: string }> {
    const ana = await person();
    const id = ana.account as string;
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        `INSERT INTO account_events (account_id, seq, kind, payload, created_at)
        SELECT ?1, value, 'device.signin', CASE value WHEN 1 THEN NULL ELSE '{"n":' || value || '}' END, ?2 + value
        FROM json_each(?3)`,
      ).bind(id, TEST_EPOCH, JSON.stringify(Array.from({ length: n }, (_, i) => i + 1))),
      env.LEDGER.prepare('UPDATE accounts SET event_seq = ?2, rev = 4 WHERE id = ?1').bind(id, n),
    ]);
    return { ana, id };
  }

  it('is the events since the last sync, 100 a page, and the account when it changed', async () => {
    given({}, later());
    const { ana, id } = await withEvents(150);
    const first = (await sync(ana)).account;
    expect(first).toMatchObject({ seq: 100, rev: 4, more: true });
    expect(first?.events).toHaveLength(100);
    expect(first?.events.slice(0, 2)).toEqual([
      { seq: 1, kind: 'device.signin', payload: null, at: TEST_EPOCH + 1 },
      { seq: 2, kind: 'device.signin', payload: { n: 2 }, at: TEST_EPOCH + 2 },
    ]);
    expect(first?.set).toEqual({
      profile: {
        id,
        name: 'Ana',
        email: null,
        role: 'member',
        currency: 'USD',
        locale: 'en',
        time_zone: null,
      },
      contacts: [],
      contact_seats: [],
      blocks: [],
      invites: [],
    });
    const second = (await sync(ana, { account_seq: 100, account_rev: 4 })).account;
    expect(second).toMatchObject({ seq: 150, rev: 4, more: false, set: null });
    expect(second?.events.map(({ seq }) => seq).slice(-1)).toEqual([150]);
    await sync(ana, { account_seq: 150, account_rev: 4 });
    const { q = 0 } = log.requests.at(-1) ?? {};
    // An account that did not change costs no statement, and neither does a part that did not.
    expect((await sync(ana, { account_seq: 150, account_rev: 4 })).account).toBeNull();
    await sync(ana, { account_seq: 150, account_rev: 3 });
    expect(log.requests.at(-1)?.q).toBe(q + 1);
  });

  it('says that there are more events only when there are', async () => {
    given({}, later());
    const { ana } = await withEvents(100);
    const { account } = await sync(ana);
    expect(account).toMatchObject({ seq: 100, more: false });
    expect(account?.events).toHaveLength(100);
  });

  it('brings what belongs to the account, each part in its place', async () => {
    given({}, later());
    const { ana, id } = await withEvents(1);
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        "INSERT INTO contacts (id, account_id, name, created_at, updated_at) VALUES ('c1', ?1, 'Cy', 1, 2)",
      ).bind(id),
      env.LEDGER.prepare(
        "INSERT INTO contact_seats (account_id, group_id, seat_id, contact_id, created_at) VALUES (?1, 'g1', 's1', 'c1', 3)",
      ).bind(id),
      env.LEDGER.prepare(
        "INSERT INTO blocks (account_id, blocked_id, created_at) VALUES (?1, 'b1', 4)",
      ).bind(id),
    ]);
    const set = (await sync(ana, { account_seq: 1, account_rev: 1 })).account?.set;
    expect(set).toMatchObject({
      profile: { id },
      contacts: [{ id: 'c1', name: 'Cy' }],
      contact_seats: [{ group_id: 'g1', seat_id: 's1', contact_id: 'c1' }],
      blocks: [{ blocked_id: 'b1' }],
      invites: [],
    });
  });

  it('starts over from the end when the phone is ahead, as after a restore', async () => {
    given({}, later());
    const { ana } = await withEvents(3);
    expect((await sync(ana, { account_seq: 9, account_rev: 4 })).account).toEqual({
      seq: 3,
      rev: 4,
      events: [],
      more: false,
      set: null,
    });
  });
});
