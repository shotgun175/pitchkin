import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { breached, checkPassword } from '../../../src/lib/auth/password';
import { FakeWeb, type Answer } from './web';

const PASSWORD = 'four words nobody knows';
const HASH = createHash('sha1').update(PASSWORD).digest('hex').toUpperCase();
const [PREFIX, REST] = [HASH.slice(0, 5), HASH.slice(5)];
const OTHER = 'A'.repeat(35);

describe('the length of a password', () => {
  it.each([
    [0, 'short'],
    [14, 'short'],
    [15, 'ok'],
    [4_096, 'ok'],
    [4_097, 'long'],
  ])('of %i characters', (length, is) => {
    expect(checkPassword('x'.repeat(length))).toBe(is);
  });

  it('counts a character of two units once where few are too few, and twice where many are too many', () => {
    expect(checkPassword('\u{1f600}'.repeat(14))).toBe('short');
    expect(checkPassword('\u{1f600}'.repeat(15))).toBe('ok');
    expect(checkPassword('\u{1f600}'.repeat(2_049))).toBe('long');
  });

  it('asks for nothing else', () => {
    expect(checkPassword(' '.repeat(15))).toBe('ok');
  });
});

describe('the look for a password that leaked', () => {
  let web: FakeWeb;
  beforeEach(() => {
    web = new FakeWeb().install();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const says = (answer: Answer): void => {
    web.answer = () => answer;
  };

  it.each([
    ['a match', `${OTHER}:7\r\n${REST}:3\r\n`, true],
    ['a match at the end', `${OTHER}:7\r\n${REST}:1`, true],
    ['a match in small letters', `${REST.toLowerCase()}:12`, true],
    ['only a line that fills the list up', `${OTHER}:7\r\n${REST}:0\r\n`, false],
    ['others', `${OTHER}:7`, false],
    ['a line that only begins like it', `${REST}A:7`, false],
    ['nothing', '', false],
    ['no list', null, false],
  ])('finds %s', async (_, range, is) => {
    says({ json: { range } });
    expect(await breached(PASSWORD)).toBe(is);
  });

  it.each<[string, Answer]>([
    ['the network is away', new TypeError('failed')],
    ['the day is used up', { status: 429, json: { code: 'daily_cap' } }],
    ['the answer is something else', { json: 'yes' }],
  ])('lets a password through when %s', async (_, answer) => {
    says(answer);
    expect(await breached(PASSWORD)).toBe(false);
  });

  it('lets a password through when the browser cannot count its sum', async () => {
    vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('no'));
    expect(await breached(PASSWORD)).toBe(false);
    vi.restoreAllMocks();
  });

  it('sends five characters of the sum and nothing else', async () => {
    says({ json: { range: '' } });
    await breached(PASSWORD);
    expect(web.sent.map(({ url, body }) => [url, body])).toEqual([
      ['/api/auth/pwned-range', JSON.stringify({ prefix: PREFIX })],
    ]);
  });
});
