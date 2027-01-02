import { afterEach, describe, expect, it } from 'vitest';
import { groupUrl, opened, parseLink } from '../../../src/lib/app/links';

const HERE = 'https://app.pitchkin.workers.dev';
const OTHER = 'https://staging.pitchkin.workers.dev';
const G = '0199f2a0-0000-7000-a000-000000000001';
const SECRET = 'AbCdEfGhIjKlMnOpQrSt-_';
const LONG = 'x'.repeat(43);
const group = `${HERE}/g/${G}#${SECRET}`;

describe('a link in a text', () => {
  it.each([
    ['of a group', group, { kind: 'group', id: G, secret: SECRET }],
    ['of an invite', `${HERE}/i/${SECRET}#${LONG}`, { kind: 'invite', id: SECRET, secret: LONG }],
    ['of the owner', `${HERE}/i/owner#${LONG}`, { kind: 'invite', id: 'owner', secret: LONG }],
    ['in a message', `Join us: ${group}. See you!`, { kind: 'group', id: G, secret: SECRET }],
    [
      'on two lines',
      `Join Trip on Pitchkin:\n${group}\n`,
      { kind: 'group', id: G, secret: SECRET },
    ],
    ['at the other address of ours', `${OTHER}/g/${G}#${SECRET}`, { kind: 'group', id: G }],
    ['after one that is not whole', `${HERE}/g/${G} ${group}`, { kind: 'group', secret: SECRET }],
  ])('is found: one %s', (_what, text, link) => {
    expect(parseLink(text, [HERE, OTHER])).toMatchObject(link);
  });

  it('gives the first of two', () => {
    const second = `${HERE}/i/owner#${LONG}`;
    expect(parseLink(`${group} ${second}`, [HERE])?.kind).toBe('group');
    expect(parseLink(`${second} ${group}`, [HERE])?.kind).toBe('invite');
  });

  it.each([
    ['nothing', ''],
    ['words', 'Hello there'],
    ['a secret of 21 letters', group.slice(0, -1)],
    ['a secret of 23 letters', `${group}x`],
    ['a secret of 22 letters for an invite', `${HERE}/i/${SECRET}#${SECRET}`],
    ['an invite with 44 letters', `${HERE}/i/owner#${LONG}x`],
    ['an invite with a short id', `${HERE}/i/${SECRET.slice(1)}#${LONG}`],
    ['no fragment', `${HERE}/g/${G}`],
    ['an empty fragment', `${HERE}/g/${G}#`],
    ['an id that is none', `${HERE}/g/${G.slice(1)}#${SECRET}`],
    ['another path', `${HERE}/x/${G}#${SECRET}`],
    ['a longer path', `${HERE}/g/${G}/share#${SECRET}`],
    ['another site that begins like ours', `${HERE}.example.com/g/${G}#${SECRET}`],
    ['another site', `https://example.com/g/${G}#${SECRET}`],
    ['an address without protection', group.replace('https', 'http')],
    ['no site', `/g/${G}#${SECRET}`],
    ['a site with a letter in place of a dot', group.replace('app.', 'appx')],
  ])('is not %s', (_what, text) => {
    expect(parseLink(text, [HERE, OTHER])).toBeNull();
  });
});

describe('the link of a group', () => {
  it('is one that is found again', () => {
    expect(groupUrl(HERE, G, SECRET)).toBe(group);
  });
});

describe('the link that was opened', () => {
  afterEach(() => opened.clear());

  it('is there until another one takes its place, or it is cleared', () => {
    expect(opened.link).toBeNull();
    opened.put({ kind: 'group', id: G, secret: SECRET });
    opened.put({ kind: 'invite', id: 'owner', secret: LONG });
    expect(opened.link).toEqual({ kind: 'invite', id: 'owner', secret: LONG });
    opened.clear();
    expect(opened.link).toBeNull();
  });
});
