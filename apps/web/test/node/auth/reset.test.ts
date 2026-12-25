import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askReset } from '../../../src/lib/auth/reset';
import { FakeWeb } from './web';

const EMAIL = 'ana@example.com';
let web: FakeWeb;
beforeEach(() => {
  web = new FakeWeb().install();
  web.answer = () => ({ json: {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a request for a reset email', () => {
  it('sends the email without the spaces around it, and the language', async () => {
    expect(await askReset(` ${EMAIL} `, 'en', true)).toBeNull();
    expect(web.sent.map(({ url, body }) => [url, JSON.parse(body) as unknown])).toEqual([
      ['/api/auth/reset', { email: EMAIL, locale: 'en' }],
    ]);
  });

  it('is not sent without a network, nor for what is no email, which is said at the field', async () => {
    expect(await askReset(EMAIL, 'en', false)).toEqual({
      problem: expect.objectContaining({ key: 'auth.error.offline' }) as unknown,
      isField: false,
    });
    expect(await askReset('no email', 'en', false)).toMatchObject({ isField: true });
    expect(web.sent).toEqual([]);
  });
});
