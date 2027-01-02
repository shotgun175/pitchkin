import { KnownOpSchema, parseWith } from '@pitchkin/engine';
import { HOSTILE_TEXT, seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it, vi } from 'vitest';
import { groupUrl, parseLink } from '../../../src/lib/app/links';
import { G } from '../sync/helpers/make';

// Node knows no runes, and nothing here changes the language.
vi.hoisted(() => {
  const plain = <T>(value: T): T => value;
  vi.stubGlobal('$state', Object.assign(plain, { raw: plain }));
});
const { changeLinkOp, linkText } = await import('../../../src/lib/groups/links');
const { newLinkSecret } = await import('../../../src/lib/groups/ops');

const clock = testClock(TEST_EPOCH);
const rng = seededRng(1);
const ORIGIN = 'https://pitchkin.example';

describe('a change of the link of a group', () => {
  it.each([
    ['makes a new one', 'A'.repeat(22), newLinkSecret(rng)],
    ['turns it off', 'A'.repeat(22), null],
    ['turns it on', null, newLinkSecret(rng)],
  ])('%s', (_what, from, to) => {
    const op = changeLinkOp(G, from, to, clock, rng);
    expect(parseWith(KnownOpSchema, op)).toMatchObject({ ok: true });
    expect(op).toEqual({ id: op.id, g: G, at: TEST_EPOCH, k: 'link.set', link: { from, to } });
  });

  it('has an id of its own each time, and a secret that nobody can guess', () => {
    const [one, two] = [1, 2].map(() => changeLinkOp(G, null, newLinkSecret(rng), clock, rng));
    expect(one?.id).not.toBe(two?.id);
    const secrets = new Set(Array.from({ length: 50 }, () => newLinkSecret(rng)));
    expect(secrets.size).toBe(50);
    for (const secret of secrets) expect(secret).toMatch(/^[\w-]{22}$/);
  });
});

describe('the text that goes into a chat', () => {
  const secret = newLinkSecret(rng);
  const link = groupUrl(ORIGIN, G, secret);

  it('says what it is and ends with the link', () => {
    expect(linkText('Lakeside trip', link)).toBe(`Join Lakeside trip on Pitchkin: ${link}`);
  });

  // A chat makes a link of the first address that it finds, and a picture of what stands there.
  it.each([
    'https://some-site.example/join',
    'Trip some-site.example',
    'EXAMPLE.COM/join now',
    'www.example.com',
    'bit.ly/3xYz',
    'v2.0 on 2go.to',
    'bo@example.com',
    'http://localhost',
    'pay:// me',
    '例え.テスト',
    'пример.рф',
    'उदा.भारत',
    'xn--e1afmkfd.xn--p1ai',
    '192.168.0.10/join',
    // With a sign inside that nobody sees, or a dot of another kind that a browser takes for one.
    'exa​mple⁠.­com',
    'https:​//example',
    'example．com',
    'example。com',
    'example｡com',
    'example․com',
    'https：／／example',
  ])('goes without a name that a chat may take for an address: %j', (name) => {
    expect(linkText(name, link)).toBe(`Join our group on Pitchkin: ${link}`);
  });

  it.each([
    'Dr. Smith',
    'St. Ives',
    'v2.0',
    'Trip no. 3',
    'Trip no.3',
    'U.S.A. trip',
    'J.R. and Ph.D',
    '24.12.2026',
    '1.234.567',
    'Rent 12.50',
    'Well...okay',
    'Wait…what',
    'Bo & Kim: 50/50',
    'end.',
    '.hidden',
  ])('keeps a name with a dot that no chat takes for an address: %j', (name) => {
    expect(linkText(name, link)).toBe(`Join ${name} on Pitchkin: ${link}`);
  });

  it.each([...HOSTILE_TEXT.slice(0, 40)])(
    'opens the group whatever it is called: %j',
    (hostile) => {
      // The signs that hold the direction of a name would become a part of the address in some chats.
      const text = linkText(hostile.text, link);
      expect(text.endsWith(` ${link}`)).toBe(true);
      expect(text).not.toMatch(/[\u2066-\u2069\u202a-\u202e]/);
      expect(parseLink(text.slice(text.lastIndexOf('https:')), [ORIGIN])).toEqual({
        kind: 'group',
        id: G,
        secret,
      });
    },
  );
});
