import type { SignupReply } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askInside, call, isLost, refusal, type Api, type Enter } from '../../../src/lib/auth/api';
import { FakeWeb } from './web';

let web: FakeWeb;
beforeEach(() => {
  web = new FakeWeb().install();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a request to our own API', () => {
  it('goes to this page alone, and gives the body', async () => {
    web.answer = () => ({ json: { ok: true } });
    expect(await call('POST', '/api/auth/reset', { email: 'ana@example.com' })).toEqual({
      ok: true,
      body: { ok: true },
    });
    const [{ url, init, body } = { url: '', init: {}, body: '' }] = web.sent;
    expect([url, body]).toEqual(['/api/auth/reset', '{"email":"ana@example.com"}']);
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('has no body when there is none', async () => {
    web.answer = () => ({ json: {} });
    await call('DELETE', '/api/push/subscription');
    expect(web.sent[0]?.init).not.toHaveProperty('body');
  });

  it.each([
    [
      { status: 429, json: { code: 'rate_limited', retry_after: 90 } },
      { code: 'rate_limited', retryAfter: 90, reason: null },
    ],
    [
      { status: 422, json: { code: 'rejected', details: { reason: 'kind_not_supported' } } },
      { code: 'rejected', retryAfter: null, reason: 'kind_not_supported' },
    ],
    [
      { status: 422, json: { code: 'rejected', details: { reason: 7 } } },
      { code: 'rejected', retryAfter: null, reason: null },
    ],
    // A code of a newer server: nobody can say what it means.
    [
      { status: 409, json: { code: 'too_new' } },
      { code: 'internal', retryAfter: null, reason: null },
    ],
    [
      { status: 409, json: { code: 'toString' } },
      { code: 'internal', retryAfter: null, reason: null },
    ],
    [
      { status: 502, text: '<html>', type: 'text/html' },
      { code: 'blocked', retryAfter: null, reason: null },
    ],
    [new TypeError('failed'), { code: 'offline', retryAfter: null, reason: null }],
  ])('that does not work: %j', async (answer, is) => {
    web.answer = () => answer;
    expect(await call('POST', '/api/auth/recovery', {})).toEqual({ ok: false, ...is });
  });

  it('is sent twice by the transport alone, and only where that uses nothing up', async () => {
    web.answer = () => ({ status: 503, text: '<html>', type: 'text/html' });
    await call('POST', '/api/auth/signin', {});
    expect(web.sent).toHaveLength(2);
    await call('POST', '/api/auth/signup', {});
    expect(web.sent).toHaveLength(3);
  });
});

describe('a request that can change who is here', () => {
  /** What the app does when all is well: it waits for the answer and gives it back. */
  const enter: Enter = (ask) => ask();
  const good: Api<SignupReply> = {
    ok: true,
    body: {
      account: { id: 'a', name: 'Ana' },
      fresh: true,
      me: { account: 'a', tag: 't' },
      codes: ['one'],
    },
  };

  it('gives the answer', async () => {
    expect(await askInside(enter, () => Promise.resolve(good))).toEqual(good);
    const no = { ...refusal('rate_limited'), retryAfter: 7 };
    expect(await askInside(enter, () => Promise.resolve(no))).toEqual(no);
  });

  it('gives an answer that the phone could not store', async () => {
    const full: Enter = async (ask) => {
      await ask();
      throw new Error('no room');
    };
    expect(await askInside(full, () => Promise.resolve(good))).toEqual(good);
  });

  it('is lost when the app fails while the request is on its way', async () => {
    const never = (): Promise<never> => new Promise(() => undefined);
    const fails: Enter = async (ask) => {
      void ask();
      return Promise.reject(new Error('the lock is gone'));
    };
    expect(await askInside(fails, never)).toEqual(refusal('offline'));
    const leaves = (async (ask: () => Promise<unknown>) => {
      void ask();
      return Promise.resolve({ ok: false, code: 'signing_out' });
    }) as unknown as Enter;
    expect(await askInside(leaves, never)).toEqual(refusal('offline'));
  });

  it('is refused when the app lets nobody in now', async () => {
    const ask = vi.fn(() => Promise.resolve(good));
    const leaving = (() => Promise.resolve({ ok: false, code: 'signing_out' })) as unknown as Enter;
    expect(await askInside(leaving, ask)).toEqual(refusal('signing_out'));
    const busy: Enter = () => Promise.reject(new Error('busy'));
    expect(await askInside(busy, ask)).toEqual(refusal('busy'));
    expect(ask).not.toHaveBeenCalled();
  });

  it('is refused, and not lost, when it could not even be prepared', async () => {
    const seen = vi.fn();
    const watch: Enter = async (ask) => {
      const answer = await ask();
      seen(answer);
      return answer;
    };
    expect(await askInside(watch, () => Promise.reject(new Error('no room')))).toEqual(
      refusal('busy'),
    );
    expect(seen).toHaveBeenCalledWith(refusal('busy'));
    expect(isLost('busy')).toBe(false);
  });
});
