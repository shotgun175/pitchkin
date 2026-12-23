import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig, type Config } from '../../src/env';
import { fromB64url } from '../../src/ports/b64';
import { webPush } from '../../src/ports/push-sender';
import type { Send } from '../../src/ports/upstream';
import { padPayload } from '../../src/push/payload';
import { topicFor } from '../../src/push/send';
import { openMessage, RFC, subscriptionAt } from '../helpers/push';

const HOUR = 3_600_000;
const NOTE = { v: 1, k: 'security', e: 'device.signin', l: 'Safari on iPhone' } as const;
const OPTIONS = { ttl: 86_400, urgency: 'normal', topic: 'T'.repeat(32) } as const;
const config: Config = parseConfig(env);

/** What the runtime's fetch would have been given. */
type Call = { url: string; init: RequestInit; headers: Headers };

/** Stands in for the network: keeps each request and answers as a test says. */
function network(
  answer: () => Response | Promise<Response> = () => new Response(null, { status: 201 }),
) {
  const calls: Call[] = [];
  const send: Send = (url, init) => {
    calls.push({ url, init, headers: new Headers(init.headers) });
    return Promise.resolve(answer());
  };
  return { calls, send };
}

/** An address of a push service of its own, so that no test finds another's signature. */
let nth = 0;
const freshSubscription = (): ReturnType<typeof subscriptionAt> =>
  subscriptionAt(`https://s${(nth += 1)}.push.apple.com/QOne`);

/** The parts of the token in a request. */
function tokenOf({ headers }: Call): {
  header: unknown;
  claims: Record<string, unknown>;
  jwt: string;
  key: string;
} {
  const [, jwt = '', key = ''] =
    /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(headers.get('authorization') ?? '') ?? [];
  const [header = '', claims = ''] = jwt.split('.');
  const read = (part: string): unknown => JSON.parse(new TextDecoder().decode(fromB64url(part)));
  return { header: read(header), claims: read(claims) as Record<string, unknown>, jwt, key };
}

describe('a payload', () => {
  it('is always 512 bytes of JSON and spaces', () => {
    const short = padPayload({ v: 1, k: 'owner', m: 'csp' });
    const long = padPayload({ ...NOTE, l: '\u{20ac}'.repeat(100) });
    expect([short.byteLength, long.byteLength]).toEqual([512, 512]);
    expect(new TextDecoder().decode(short)).toBe('{"v":1,"k":"owner","m":"csp"}'.padEnd(512));
    expect(JSON.parse(new TextDecoder().decode(long))).toMatchObject({ e: 'device.signin' });
  });

  it('is refused when it does not fit', () => {
    const room = 512 - JSON.stringify({ ...NOTE, l: '' }).length;
    expect(padPayload({ ...NOTE, l: 'x'.repeat(room) })).toHaveLength(512);
    for (const l of ['x'.repeat(room + 1), '\u{20ac}'.repeat(Math.ceil(room / 2))])
      expect(() => padPayload({ ...NOTE, l })).toThrow('payload_too_large');
  });
});

describe('the push sender', () => {
  it('is checked with a reader that opens the example of RFC 8291', async () => {
    const open = await openMessage(fromB64url(RFC.message));
    expect(new TextDecoder().decode(open)).toBe(RFC.text);
  });

  it('seals a message of exactly 512 bytes that only the subscription opens', async () => {
    const { calls, send } = network();
    const to = freshSubscription();
    const sender = webPush(config, testClock(TEST_EPOCH), send);
    const body = padPayload(NOTE);
    expect(await sender.send(to, body, OPTIONS)).toEqual({ status: 201, retryAfter: null });
    const [call] = calls as [Call];
    expect(call.url).toBe(to.endpoint);
    expect(call.init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(
      Object.fromEntries([...call.headers].filter(([name]) => name !== 'authorization')),
    ).toEqual({
      ttl: '86400',
      urgency: 'normal',
      topic: OPTIONS.topic,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
    });
    const sealed = call.init.body as Uint8Array;
    // 86 bytes of header, 512 of text, 1 that ends the padding and 16 that prove it whole.
    expect(sealed.byteLength).toBe(86 + 512 + 1 + 16);
    expect(await openMessage(sealed)).toEqual(body);
  });

  it('signs for the origin of the push service, for 12 hours', async () => {
    const { calls, send } = network();
    const to = freshSubscription();
    await webPush(config, testClock(TEST_EPOCH), send).send(to, padPayload(NOTE), OPTIONS);
    const { header, claims, jwt, key } = tokenOf(calls[0] as Call);
    expect(header).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(claims).toEqual({
      aud: new URL(to.endpoint).origin,
      exp: TEST_EPOCH / 1_000 + 12 * 3_600,
      sub: 'http://localhost:5173',
    });
    expect(key).toBe(config.vapidPublicKey);
    const [head, body, signature = ''] = jwt.split('.');
    const curve = { name: 'ECDSA', namedCurve: 'P-256' };
    const point = await crypto.subtle.importKey('raw', fromB64url(key), curve, false, ['verify']);
    const signed = new TextEncoder().encode(`${head}.${body}`);
    const how = { name: 'ECDSA', hash: 'SHA-256' };
    expect(await crypto.subtle.verify(how, point, fromB64url(signature), signed)).toBe(true);
  });

  it('signs once for an origin, also for sends side by side, until an hour before the end', async () => {
    const { calls, send } = network();
    const clock = testClock(TEST_EPOCH);
    const to = freshSubscription();
    const sign = vi.spyOn(crypto.subtle, 'sign');
    // HMAC signs too, while a message is sealed.
    const signatures = (): number =>
      sign.mock.calls.filter(([how]) => typeof how === 'object' && how.name === 'ECDSA').length;
    const body = padPayload(NOTE);
    // Another request makes a sender of its own.
    const ten = Array.from({ length: 10 }, (_, i) =>
      webPush(config, clock, send).send({ ...to, endpoint: `${to.endpoint}${i}` }, body, OPTIONS),
    );
    await Promise.all(ten);
    expect(signatures()).toBe(1);
    clock.advance(11 * HOUR - 1);
    await webPush(config, clock, send).send(to, body, OPTIONS);
    expect(signatures()).toBe(1);
    clock.advance(1);
    await webPush(config, clock, send).send(to, body, OPTIONS);
    expect(signatures()).toBe(2);
    await webPush(config, clock, send).send(freshSubscription(), body, OPTIONS);
    expect(signatures()).toBe(3);
    sign.mockRestore();
    expect(new Set(calls.slice(0, 11).map((call) => tokenOf(call).jwt)).size).toBe(1);
  });

  it('tries again after a signature that failed, and never takes that for the phone', async () => {
    const { calls, send } = network();
    const to = freshSubscription();
    const broken = { ...config, vapidPrivateKey: '{"kty":"EC"}' };
    const failing = webPush(broken, testClock(TEST_EPOCH), send);
    for (let i = 0; i < 2; i += 1)
      await expect(failing.send(to, padPayload(NOTE), OPTIONS)).rejects.toThrow('vapid_key');
    expect(calls).toEqual([]);
    const working = webPush(config, testClock(TEST_EPOCH), send);
    expect(await working.send(to, padPayload(NOTE), OPTIONS)).toMatchObject({ status: 201 });
  });

  it.each([
    ['120', 120],
    ['0', 0],
    ['Thu, 15 Oct 2026 00:05:00 GMT', 300],
    ['soon', null],
    ['-5', null],
    ['', null],
  ])('reads how long to wait from "%s"', async (header, retryAfter) => {
    const { send } = network(
      () => new Response('SENTINEL', { status: 429, headers: { 'Retry-After': header } }),
    );
    const sender = webPush(config, testClock(TEST_EPOCH), send);
    expect(await sender.send(freshSubscription(), padPayload(NOTE), OPTIONS)).toEqual({
      status: 429,
      retryAfter,
    });
  });

  it('answers 0 when the service cannot be reached or a key is no point of the curve', async () => {
    const { send } = network(() => Promise.reject(new Error('SENTINEL')));
    const sender = webPush(config, testClock(TEST_EPOCH), send);
    expect(await sender.send(freshSubscription(), padPayload(NOTE), OPTIONS)).toEqual({
      status: 0,
    });
    const bad = { ...freshSubscription(), p256dh: `BA${'A'.repeat(85)}` };
    const reached = network();
    const other = webPush(config, testClock(TEST_EPOCH), reached.send);
    expect(await other.send(bad, padPayload(NOTE), OPTIONS)).toEqual({ status: 0 });
    expect(reached.calls).toEqual([]);
  });
});

describe('a topic', () => {
  it('is 32 characters, the same for a device and a scope, and tells no two apart to others', async () => {
    const of = (scope: string, device: string): Promise<string> => topicFor(config, scope, device);
    const topic = await of('group', 'one');
    expect(topic).toMatch(/^[\w-]{32}$/);
    expect(await of('group', 'one')).toBe(topic);
    const others = [await of('group', 'two'), await of('other', 'one')];
    expect(new Set([topic, ...others]).size).toBe(3);
    const elsewhere = { ...config, serverKey: 'A'.repeat(43) };
    expect(await topicFor(elsewhere, 'group', 'one')).not.toBe(topic);
  });
});
