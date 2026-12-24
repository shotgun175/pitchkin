import { GROUP_NAMES, HOSTILE_TEXT, NAMES } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Banner from '../../../src/lib/ui/Banner.svelte';
import Icon from '../../../src/lib/ui/Icon.svelte';
import { FILLED, ICONS, type IconName } from '../../../src/lib/ui/icons.ts';
import Name from '../../../src/lib/ui/Name.svelte';
import Row from '../../../src/lib/ui/Row.svelte';
import Tile from '../../../src/lib/ui/Tile.svelte';
import NameRow from '../fixtures/NameRow.svelte';
import { find, resetPage, THEMES, useTheme, words } from './look.ts';

afterEach(resetPage);

describe('Banner', () => {
  it.each(THEMES)('has an action without a fill in the %s theme', async (theme) => {
    useTheme(theme);
    const run = vi.fn();
    const { container } = await render(Banner, {
      tone: 'warn',
      children: words('Not sent'),
      action: { label: 'Send now', run },
    });
    const button = find(container, 'button');
    const look = getComputedStyle(button);
    expect(look.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(look.borderTopColor).toBe(look.color);
    await userEvent.click(button);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('can be put away only when there is a way to', async () => {
    const ondismiss = vi.fn();
    const props = { tone: 'info', children: words('A notice') } as const;
    const { container } = await render(Banner, { ...props, ondismiss, dismissLabel: 'Dismiss' });
    const button = find(container, 'button');
    expect(button.getAttribute('aria-label')).toBe('Dismiss');
    await userEvent.click(button);
    expect(ondismiss).toHaveBeenCalledTimes(1);
    const plain = await render(Banner, props);
    expect(plain.container.querySelector('button')).toBeNull();
  });

  it('has another sign for each tone, and interrupts only for an error', async () => {
    const seen = [];
    for (const tone of ['info', 'warn', 'danger'] as const) {
      const { container } = await render(Banner, { tone, children: words('A notice') });
      const banner = find(container, '.banner');
      seen.push([banner.getAttribute('role'), find(banner, 'path').getAttribute('d')]);
    }
    expect(seen).toEqual([
      ['status', ICONS.info],
      ['status', ICONS.warning],
      ['alert', ICONS.error],
    ]);
  });
});

describe('Row', () => {
  it('is a link, a button or neither', async () => {
    const onclick = vi.fn();
    const link = await render(Row, { href: '/g/a', children: words('Ana') });
    expect(find(link.container, 'a').getAttribute('href')).toBe('/g/a');
    const button = await render(Row, { onclick, children: words('Ana') });
    await userEvent.click(find(button.container, 'button'));
    expect(onclick).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(find(button.container, 'button'));
    const plain = await render(Row, { children: words('Ana') });
    expect(plain.container.querySelector('a, button')).toBeNull();
  });
});

describe('Name', () => {
  let place = document.createElement('div');
  beforeEach(() => {
    place = document.createElement('div');
    place.style.width = '120px';
    document.body.append(place);
    return () => {
      place.remove();
    };
  });
  const LONG = 'Kraftfahrzeughaftpflichtversicherungsamt';

  it.each([...NAMES, LONG].map((name) => [name]))('keeps %s inside its place', async (name) => {
    for (const lines of [1, 2] as const) {
      const { container, unmount } = await render(Name, { name, lines }, { baseElement: place });
      const shown = find(container, '.name');
      expect(place.scrollWidth).toBe(120);
      expect(shown.scrollWidth).toBeLessThanOrEqual(120);
      const height = Number.parseFloat(getComputedStyle(shown).lineHeight);
      expect(shown.getBoundingClientRect().height).toBeLessThanOrEqual(lines * height + 1);
      expect(find(shown, 'bdi[data-raw]').textContent).toBe(name);
      await unmount();
    }
  });

  it('has 40 letters in its longest word', () => {
    expect([...new Intl.Segmenter().segment(LONG)]).toHaveLength(40);
  });

  it('gets more lines in a row where the text is large', async () => {
    const lines = async (size: string): Promise<number> => {
      document.documentElement.style.fontSize = size;
      const { container, unmount } = await render(NameRow, { name: LONG + LONG + LONG });
      const name = find(container, '.name');
      const count =
        name.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(name).lineHeight);
      await unmount();
      return Math.round(count);
    };
    expect([await lines('100%'), await lines('200%')]).toEqual([2, 4]);
  });

  it('keeps the direction of a name to the name', async () => {
    const { container } = await render(Name, { name: '\u{633}\u{644}\u{645}\u{649}', note: 'You' });
    expect(find(container, 'bdi').matches(':dir(rtl)')).toBe(true);
    expect(getComputedStyle(find(container, '.name')).direction).toBe('ltr');
    expect(find(container, 'small').textContent).toBe('You');
  });
});

describe('Tile', () => {
  const letter = async (name: string): Promise<string> => {
    const { container, unmount } = await render(Tile, { seed: 'a', name });
    const text = find(container, 'bdi').textContent;
    await unmount();
    return text;
  };

  it.each<[string, string]>([
    ...GROUP_NAMES.map((name): [string, string] => [name, name.slice(0, 1)]),
    ['  trip', 't'],
    ['\u{1F468}\u{200D}\u{1F373} cooks', '\u{1F468}\u{200D}\u{1F373}'],
    ['e\u{301}t\u{E9}', 'e\u{301}'],
    ['', ''],
  ])('of %j shows %j', async (name, first) => {
    expect(await letter(name)).toBe(first);
  });

  it.each(HOSTILE_TEXT.map((entry) => [entry.what, entry.text] as const))(
    'keeps its size for %s',
    async (_, name) => {
      const { container } = await render(Tile, { seed: 'a', name });
      const { width, height } = find(container, '.tile').getBoundingClientRect();
      expect([width, height]).toEqual([44, 44]);
    },
  );

  it('looks the same each time for one group, and not the same for all', async () => {
    const turns = [];
    for (const seed of ['a', 'a', 'b', 'c', 'd']) {
      const { container } = await render(Tile, { seed, name: 'Trip' });
      turns.push(find(container, '.tile').dataset['turn']);
    }
    expect(turns[0]).toBe(turns[1]);
    expect(new Set(turns).size).toBe(4);
  });
});

describe('Icon', () => {
  const names = Object.keys(ICONS) as IconName[];

  it.each(names)('%s is drawn inside its square, and hidden from a screen reader', async (name) => {
    for (const filled of [false, name in FILLED]) {
      const { container, unmount } = await render(Icon, { name, filled });
      const svg = find(container, 'svg') as unknown as SVGSVGElement;
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect([svg.clientWidth, svg.clientHeight]).toEqual([24, 24]);
      const path = svg.querySelector('path');
      const box = path?.getBBox();
      if (!box) throw new Error('there is no path');
      expect(box.width).toBeGreaterThan(4);
      // Half of a line stands out on each side.
      const edge = filled ? 0 : 1;
      expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(edge - 0.01);
      expect(Math.max(box.x + box.width, box.y + box.height)).toBeLessThanOrEqual(24.01 - edge);
      await unmount();
    }
  });

  it('has a filled form for each tab', () => {
    expect(Object.keys(FILLED).sort()).toEqual(['activity', 'friends', 'groups', 'you']);
  });
});
