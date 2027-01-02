import { expect, it } from 'vitest';
import { cspDiag } from '../../../src/lib/app/diag';

it('gives what is new since it was last asked, by the names the browser gave', () => {
  const counts: Record<string, number> = { 'script-src-elem': 2, 'style-src-attr': 1 };
  const diag = cspDiag(counts);
  expect(diag()).toEqual({ csp: 3, dirs: { 'script-src-elem': 2, 'style-src-attr': 1 } });
  expect(diag()).toBeNull();
  counts['style-src-attr'] = 4;
  counts['img-src'] = 1;
  expect(diag()).toEqual({ csp: 4, dirs: { 'style-src-attr': 3, 'img-src': 1 } });
  expect(diag()).toBeNull();
});

it('gives nothing when nothing was violated', () => {
  expect(cspDiag({})()).toBeNull();
});
