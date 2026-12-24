import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import light from '../../../../../assets/icon/pitchkin-mark-light.svg?raw';
import dark from '../../../../../assets/icon/pitchkin-mark.svg?raw';
import Mark from '../../../src/lib/ui/Mark.svelte';
import { expectNoAxe } from './axe.ts';
import { find, resetPage, useTheme } from './look.ts';

afterEach(resetPage);
const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;

describe('Mark', () => {
  it.each([
    ['light', light],
    ['dark', dark],
  ] as const)('is the one for a %s page', async (theme, file) => {
    useTheme(theme);
    const { container } = await render(Mark, { size: 96 });
    const shown = [...container.querySelectorAll('path')].map((path) => [
      getComputedStyle(path).fill,
      path.getAttribute('d'),
    ]);
    const wanted = [...file.matchAll(/<path fill="([^"]+)" d="([^"]+)"/g)];
    expect(wanted).toHaveLength(5);
    expect(shown).toEqual(wanted.map(([, fill = '', d]) => [rgb(fill), d]));
    await expectNoAxe(container);
  });

  it('is a picture with the name of the app, as high as it is asked to be, and cut nowhere', async () => {
    const { container } = await render(Mark, { size: 96 });
    const svg = find(container, 'svg') as unknown as SVGSVGElement;
    expect([svg.getAttribute('role'), svg.getAttribute('aria-label')]).toEqual(['img', 'Pitchkin']);
    const place = svg.getBoundingClientRect();
    expect([place.width, place.height]).toEqual([96, 96]);
    for (const path of svg.querySelectorAll('path')) {
      const box = path.getBoundingClientRect();
      expect(Math.min(box.left - place.left, box.top - place.top)).toBeGreaterThanOrEqual(0);
      expect(Math.min(place.right - box.right, place.bottom - box.bottom)).toBeGreaterThanOrEqual(
        0,
      );
    }
  });
});
