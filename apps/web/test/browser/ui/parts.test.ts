import { GROUP_NAMES, HOSTILE_TEXT, NAMES } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Banner from '../../../src/lib/ui/Banner.svelte';
import Busy from '../../../src/lib/ui/Busy.svelte';
import Icon from '../../../src/lib/ui/Icon.svelte';
import { FILLED, ICONS, type IconName } from '../../../src/lib/ui/icons.ts';
import Name from '../../../src/lib/ui/Name.svelte';
import Row from '../../../src/lib/ui/Row.svelte';
import Tile from '../../../src/lib/ui/Tile.svelte';
import NameRow from '../fixtures/NameRow.svelte';
import EmptyHost from '../fixtures/EmptyHost.svelte';
import { expectNoOverflow, find, resetPage, THEMES, useTheme, words } from './look.ts';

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

  it('has a link in the column of its text for what nobody has to do', async () => {
    const run = vi.fn();
    const { container } = await render(Banner, {
      tone: 'info',
      children: words('A hint'),
      action: { label: 'Show me how', run, isLink: true },
    });
    const link = find(container, 'button');
    const { left, height, width } = link.getBoundingClientRect();
    expect(Math.round(left)).toBe(
      Math.round(find(container, '.words').getBoundingClientRect().left),
    );
    expect(Math.min(height, width)).toBeGreaterThanOrEqual(44);
    expect(getComputedStyle(link).borderTopWidth).toBe('0px');
    await userEvent.click(link);
    expect(run).toHaveBeenCalledOnce();
  });

  it('has a link that is as high as its words when they need two lines', async () => {
    const { container } = await render(Banner, {
      tone: 'info',
      children: words('A hint'),
      action: { label: 'Show me how', run: () => undefined, isLink: true },
    });
    container.style.width = '200px';
    document.documentElement.style.fontSize = '200%';
    const link = find(container, 'button');
    expect(link.scrollHeight).toBeGreaterThan(44);
    expect(link.clientHeight).toBe(link.scrollHeight);
  });

  it('can be put away only when there is a way to', async () => {
    const ondismiss = vi.fn();
    const props = { tone: 'info', children: words('A notice') } as const;
    const { container } = await render(Banner, { ...props, ondismiss, dismissLabel: 'Dismiss' });
    const button = find(container, 'button');
    expect(button.getAttribute('aria-label')).toBe('Dismiss');
    await userEvent.click(button);
    expect(ondismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    const plain = await render(Banner, props);
    expect(plain.container.querySelector('button')).toBeNull();
  });

  it('has another sign for each tone, and interrupts only for an error', async () => {
    const seen = [];
    for (const tone of ['info', 'warn', 'danger'] as const) {
      const { container } = await render(Banner, { tone, children: words('A notice') });
      const live = find(container, '[role]');
      seen.push([live.getAttribute('role'), find(container, 'path').getAttribute('d')]);
    }
    expect(seen).toEqual([
      ['status', ICONS.info],
      ['status', ICONS.warning],
      ['alert', ICONS.error],
    ]);
  });
});

describe('what a screen reader is told', () => {
  it('stands in a place that was there before, without the buttons', async () => {
    const run = vi.fn();
    const { container } = await render(Banner, {
      tone: 'warn',
      children: words('Not sent'),
      action: { label: 'Send now', run },
    });
    const live = find(container, '[role="status"]');
    // Seen at once, and told a moment after its place came.
    expect(live.textContent.trim()).toBe('Not sent');
    expect(live.querySelector('[aria-hidden="true"]')).not.toBeNull();
    await expect.poll(() => live.querySelector('[aria-hidden]')).toBeNull();
    expect(live.querySelector('button')).toBeNull();
  });

  it('is what the app waits for', async () => {
    const { container } = await render(Busy, { label: 'Loading' });
    const live = find(container, '[role="status"]');
    expect(live.textContent.trim()).toBe('Loading');
    await expect.poll(() => live.querySelector('p')?.closest('[aria-hidden]')).toBeNull();
    const dots = await render(Busy, {});
    expect(dots.container.querySelector('[role]')).toBeNull();
  });

  it('is never the tile, whose letter the name begins with', async () => {
    const { container } = await render(Tile, { seed: 'a', name: 'Trip' });
    expect(find(container, '.tile').getAttribute('aria-hidden')).toBe('true');
  });
});

describe('Row', () => {
  it.each([['/g/a'], [undefined]])(
    'ignores a tap while it is busy, with the address %s',
    async (href) => {
      const onclick = vi.fn();
      const { container, rerender } = await render(Row, {
        ...(href === undefined ? {} : { href }),
        onclick,
        children: words('Ana'),
      });
      const row = find(container, '.row');
      row.addEventListener('click', (event) => {
        if (!event.defaultPrevented && href !== undefined) event.preventDefault();
      });
      row.focus();
      await rerender({ busy: true });
      expect(find(container, '.row')).toBe(row);
      expect([row.getAttribute('aria-busy'), row.getAttribute('aria-disabled')]).toEqual([
        'true',
        'true',
      ]);
      expect(row.hasAttribute('href')).toBe(false);
      row.click();
      expect(onclick).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(row);
      await rerender({ busy: false });
      row.click();
      expect(onclick).toHaveBeenCalledTimes(1);
    },
  );

  it('turns to the color of the page while it is pressed, on which an amount can be read', async () => {
    const { container } = await render(Row, { href: '/g/a', children: words('Ana') });
    const scope = [...find(container, 'a').classList].find((name) => name.startsWith('svelte-'));
    const pressed = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule) => rule instanceof CSSStyleRule)
      .filter(({ selectorText }) => selectorText.includes(':active'))
      .filter(({ selectorText }) => selectorText.includes(`${scope}`));
    expect(pressed.map(({ style }) => style.getPropertyValue('background').trim())).toEqual([
      'var(--bg)',
    ]);
  });

  it('keeps a sentence at the end in one text, also with a name in it', async () => {
    const { container } = await render(NameRow, { name: 'Maximiliana Rosalind Octavia', by: true });
    const text = find(container, '.trailing small').lastChild;
    if (text === null) throw new Error('there is no text');
    const day = document.createRange();
    day.setStart(text, ' on '.length);
    day.setEnd(text, ' on Monday'.length);
    expect(day.toString()).toBe('Monday');
    expect(day.getClientRects()).toHaveLength(1);
    // Side by side its pieces would be columns.
    expect(getComputedStyle(find(container, '.trailing small')).display).toBe('inline');
  });

  it('keeps an icon and its words at the end on one line', async () => {
    const { container } = await render(NameRow, { name: 'Ana', mark: true });
    const [icon, text] = ['.trailing svg', '.trailing small span'].map((one) =>
      find(container, one).getBoundingClientRect(),
    );
    if (!icon || !text) throw new Error('there is nothing at the end');
    expect(text.left).toBeGreaterThanOrEqual(icon.right);
    expect(Math.abs(text.top + text.height / 2 - icon.top - icon.height / 2)).toBeLessThan(2);
  });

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

  it('gets no more lines where only the place is narrow', async () => {
    // Another font leaves the name more room. A page that may not have this one fails here, and says so.
    await document.fonts.load('17px "Bricolage Grotesque Variable"');
    const { container } = await render(NameRow, { name: LONG + LONG, amount: true, lines: 1 });
    const name = find(container, '.name');
    expect(find(container, '.main').clientWidth).toBeLessThan(153);
    expect(name.clientHeight).toBeLessThan(
      1.5 * Number.parseFloat(getComputedStyle(name).lineHeight),
    );
  });

  it('gives way to an amount, which keeps its line without help', async () => {
    place.innerHTML = `<div style="width:200px;display:flex;align-items:start;overflow-wrap:anywhere"><span>${LONG}</span>
      <span class="amount">you owe $5.00</span></div>`;
    const amount = find(place, '.amount');
    expect(amount.getClientRects()).toHaveLength(1);
    expect(amount.clientHeight).toBeLessThan(40);
    expect(find(place, 'div').scrollWidth).toBe(200);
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

  it('and a name never have a sign that turns the words after it round', async () => {
    const name = '\u{2069}\u{202E}Ana';
    expect(await letter(name)).toBe('A');
    const { container } = await render(Name, { name });
    expect(find(container, '.name').textContent).toBe('Ana');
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

describe('the check for what is too wide', () => {
  const WIDE = '<span style="white-space: nowrap">a line that is much too wide</span>';
  const made: HTMLElement[] = [];
  afterEach(() => {
    for (const one of made.splice(0)) one.remove();
  });
  /** A text that ends after two lines, as a name does. */
  function textOf(lines: string): { container: HTMLElement; text: HTMLElement } {
    const container = document.createElement('div');
    container.innerHTML = `<p style="display: -webkit-box; overflow: hidden; width: 90px; margin: 0;
      -webkit-box-orient: vertical; -webkit-line-clamp: 2">${lines}</p>`;
    document.body.append(container);
    made.push(container);
    return { container, text: find(container, 'p') };
  }

  it('finds each line that people see, and none of those below', () => {
    const { container, text } = textOf(`one<br>two<br>${WIDE}`);
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
    expectNoOverflow(container);
    for (const lines of [`${WIDE}<br>two<br>three`, `one<br>${WIDE}<br>three`])
      expect(() => expectNoOverflow(textOf(lines).container)).toThrow();
  });

  it('finds every line of a text that goes on', () => {
    const { container, text } = textOf(`one<br>two<br>${WIDE}`);
    text.style.webkitLineClamp = 'none';
    expect(() => expectNoOverflow(container)).toThrow();
  });
});

it('Empty holds a button with very long words', async () => {
  await page.viewport(320, 664);
  document.documentElement.style.fontSize = '200%';
  const { container } = await render(EmptyHost, { label: 'Kraftfahrzeug'.repeat(15) });
  expectNoOverflow(container);
  expect(document.documentElement.scrollWidth).toBe(320);
  await page.viewport(414, 896);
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
      // Three dots above one another have a height only.
      expect(Math.max(box.width, box.height)).toBeGreaterThan(4);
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
