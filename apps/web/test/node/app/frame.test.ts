import { describe, expect, it } from 'vitest';
import type { Phase } from '../../../src/lib/app/app.svelte';
import { tabOf, viewOf } from '../../../src/lib/app/frame';

const OPEN = [
  '/g/some-id',
  '/i/owner',
  '/signin',
  '/privacy',
  '/help/safety',
  '/you/about',
  '/nowhere',
];
const NEEDS = ['/', '/new', '/activity', '/friends', '/you', '/you/devices'];

describe('what the frame shows', () => {
  it('is the screen of the route while somebody is here', () => {
    for (const path of [...OPEN, ...NEEDS]) expect(viewOf('ready', path, false)).toBe('route');
  });

  it('is the welcome screen in place of what nobody but a person who is here can use', () => {
    for (const path of NEEDS) expect(viewOf('signed_out', path, false), path).toBe('welcome');
    for (const path of OPEN) expect(viewOf('signed_out', path, false), path).toBe('route');
  });

  it('is still the screen into which somebody was typing when the session ended', () => {
    expect(viewOf('signed_out', '/new', true)).toBe('route');
  });

  it('is the screen with the recovery codes, whatever becomes of the session', () => {
    const phases: Phase[] = ['ready', 'signed_out', 'ending', 'ended', 'broken', 'booting'];
    for (const phase of phases) expect(viewOf(phase, '/i/owner', false, true)).toBe('route');
  });

  it('is a screen of its own in every other phase, wherever the person is', () => {
    const phases: Phase[] = ['booting', 'ending', 'ended', 'broken'];
    for (const phase of phases)
      for (const path of ['/', '/signin']) expect(viewOf(phase, path, true)).toBe(phase);
  });
});

describe('a page that is the same for everybody', () => {
  it('does not wait until the app has started', () => {
    for (const path of ['/privacy', '/help/safety'])
      expect(viewOf('booting', path, false)).toBe('route');
  });
});

describe('the tab of a screen', () => {
  it.each([
    ['/', '/'],
    ['/friends', '/friends'],
    ['/activity', '/activity'],
    ['/you', '/you'],
    ['/g/some-id', '/'],
    ['/g/some-id/settings', null],
    ['/new', null],
    ['/you/about', null],
    ['/signin', null],
  ])('of %s is %s', (path, tab) => {
    expect(tabOf(path)).toBe(tab);
  });
});
