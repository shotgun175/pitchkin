import { describe, expect, it } from 'vitest';
import { failKind } from '../../../src/lib/app/failed';

describe('why a screen is not there', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://app/_app/x.js',
    'Importing a module script failed.',
    'error loading dynamically imported module: https://app/_app/x.js',
    'Failed to load module script: Expected a JavaScript module script',
    "'text/html' is not a valid JavaScript MIME type.",
    'Unable to preload CSS for /_app/x.css',
  ])('is that the page is too old when the browser says: %s', (message) => {
    expect(failKind({ kind: 'unknown', error: new TypeError(message) })).toBe('old');
  });

  it('is that the address leads nowhere when SvelteKit has no such route', () => {
    const none = { status: 404, message: 'Not Found' };
    expect(failKind({ kind: 'framework', error: none })).toBe('nowhere');
    expect(failKind({ kind: 'app', error: none })).toBe('nowhere');
    expect(failKind({ kind: 'framework', error: { status: 500 } })).toBe('failed');
  });

  it('is a fault of ours otherwise', () => {
    for (const error of [new Error('no'), 'no', null])
      expect(failKind({ kind: 'unknown', error })).toBe('failed');
  });
});
