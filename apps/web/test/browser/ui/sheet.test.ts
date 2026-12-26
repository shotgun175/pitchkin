import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cdp, page, server, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import SheetHost from '../fixtures/SheetHost.svelte';
import { expectNoAxe } from './axe.ts';
import { expectNoOverflow, find, resetPage, smallTargets, THEMES, useTheme } from './look.ts';

const root = document.documentElement;
afterEach(async () => {
  vi.useRealTimers();
  resetPage();
  scrollTo(0, 0);
  await page.viewport(414, 896);
});

type Props = { long?: boolean; allow?: boolean; allowInner?: boolean; title?: string };
/** For how long a sheet does not listen. */
const DEAF = 400;
const pause = (time: number): Promise<void> => new Promise((done) => setTimeout(done, time));

/** Opens the sheet of the fixture by a tap and waits until it listens. */
async function openSheet(props: Props = {}) {
  const onclose = vi.fn();
  const { container, rerender } = await render(SheetHost, { onclose, ...props });
  const opener = find(container, 'button');
  const [outer, inner] = [...container.querySelectorAll('dialog')];
  if (outer === undefined || inner === undefined) throw new Error('there are no sheets');
  expect(outer.open).toBe(false);
  await userEvent.click(opener);
  await expect.poll(() => outer.open).toBe(true);
  await Promise.all(outer.getAnimations().map((one) => one.finished));
  await pause(DEAF + 50);
  return { container, rerender, onclose, opener, dialog: outer, inner };
}
const cross = (dialog: Element): HTMLElement =>
  find(dialog, ':scope > .inside > button[aria-label="Close"]');
/** Taps the page behind the sheet. */
const tapBehind = (): Promise<void> =>
  userEvent.click(root, { position: { x: 20, y: 20 }, force: true });

type Color = [red: number, green: number, blue: number];
/** Takes a picture of an element, and gives the colors down one line of it, x px from its left edge. */
async function colors(element: Element, x: number): Promise<Color[]> {
  const base64 = await page.elementLocator(element).screenshot({ save: false });
  const picture = new Image();
  picture.src = `data:image/png;base64,${base64}`;
  await picture.decode();
  const box = element.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [Math.round(box.width), Math.round(box.height)];
  const paint = canvas.getContext('2d');
  if (paint === null) throw new Error('there is no canvas');
  paint.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const { data } = paint.getImageData(x, 0, 1, canvas.height);
  return Array.from({ length: canvas.height }, (_, y) => [
    ...data.slice(4 * y, 4 * y + 3),
  ]) as Color[];
}
/** How far two colors stand apart, as WCAG counts it. */
function contrast(one: Color | undefined, other: Color | undefined): number {
  const light = (color: Color = [0, 0, 0]): number => {
    const [red = 0, green = 0, blue = 0] = color.map((part) =>
      part <= 10 ? part / 3294.6 : ((part / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05;
  };
  const [a, b] = [light(one), light(other)];
  return Math.max(a, b) / Math.min(a, b);
}

describe('Sheet', () => {
  it.each(THEMES)('can be used by everybody in the %s theme', async (theme) => {
    useTheme(theme);
    const { container, dialog } = await openSheet();
    expect(dialog.matches(':modal')).toBe(true);
    await expect.element(dialog).toHaveAccessibleName('Join as Ana?');
    await expectNoAxe(container);
    expect(smallTargets(container)).toEqual([]);
    expectNoOverflow(dialog);
  });

  it('starts at its title, keeps the focus inside and gives it back', async () => {
    const { opener, dialog, onclose } = await openSheet();
    expect(document.activeElement).toBe(find(dialog, 'h2'));
    for (let step = 0; step < 8; step += 1) {
      await userEvent.tab();
      const active = document.activeElement;
      // Between the last control and the first the focus may be on the browser itself, never on the page.
      expect(active === document.body || dialog.contains(active)).toBe(true);
      expect(active).not.toBe(opener);
    }
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => dialog.open).toBe(false);
    expect(onclose.mock.calls).toEqual([['outer']]);
    expect(document.activeElement).toBe(opener);
  });

  it('closes by its cross, and by a tap on the page behind, once each', async () => {
    const { opener, dialog, onclose } = await openSheet();
    await userEvent.click(cross(dialog));
    await expect.poll(() => dialog.open).toBe(false);
    expect(onclose).toHaveBeenCalledTimes(1);
    await userEvent.click(opener);
    await expect.poll(() => dialog.open).toBe(true);
    await pause(DEAF + 50);
    await tapBehind();
    await expect.poll(() => dialog.open).toBe(false);
    expect(onclose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(opener);
  });

  describe('whose opener is gone', () => {
    let screen: HTMLElement;
    beforeEach(() => {
      screen = document.createElement('main');
      const heading = document.createElement('h1');
      heading.tabIndex = -1;
      screen.append(heading);
      document.body.append(screen);
    });
    afterEach(() => screen.remove());

    it('gives the focus to the heading', async () => {
      const heading = find(screen, 'h1');
      const { opener, dialog } = await openSheet();
      opener.remove();
      await userEvent.click(cross(dialog));
      await expect.poll(() => document.activeElement).toBe(heading);
    });

    it('gives it there when the opener goes a moment later', async () => {
      const { opener, dialog } = await openSheet();
      await userEvent.click(cross(dialog));
      await expect.poll(() => dialog.open).toBe(false);
      expect(document.activeElement).toBe(opener);
      await pause(20);
      opener.remove();
      await expect.poll(() => document.activeElement).toBe(find(screen, 'h1'));
    });

    it('leaves the focus where the person took it since', async () => {
      const other = document.createElement('button');
      screen.append(other);
      const { opener, dialog } = await openSheet();
      await userEvent.click(cross(dialog));
      await expect.poll(() => dialog.open).toBe(false);
      other.focus();
      opener.remove();
      await pause(20);
      expect(document.activeElement).toBe(other);
      other.remove();
      await pause(20);
      expect(document.activeElement).not.toBe(find(screen, 'h1'));
    });

    it('gives it there when the sheet is taken off the page as well', async () => {
      const { container } = await render(SheetHost, { onclose: vi.fn(), drops: true });
      const opener = find(container, 'button');
      await userEvent.click(opener);
      await pause(DEAF + 50);
      opener.remove();
      await userEvent.click(cross(find(container, 'dialog')));
      await expect.poll(() => document.activeElement).toBe(find(screen, 'h1'));
    });
  });

  it('has a title whose name cannot turn the words after it round', async () => {
    const { dialog } = await openSheet({ title: 'Join as \u{2068}Ana\u{2069}\u{2069}\u{202E}?' });
    expect(find(dialog, 'h2').textContent).toBe('Join as \u{2068}Ana\u{2069}?');
  });

  it('stays open for a tap inside, and for one that only ends on the page behind', async () => {
    const { dialog, onclose } = await openSheet();
    await userEvent.click(find(dialog, 'p'));
    find(dialog, 'p').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onclose).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
  });

  it('says nothing when the caller closes it', async () => {
    const { dialog, onclose, opener } = await openSheet();
    await userEvent.click(find(dialog, ':scope > .inside > .actions button:last-child'));
    await expect.poll(() => dialog.open).toBe(false);
    await pause(20);
    expect(onclose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });

  describe('right after it opened', () => {
    /** Has the time stand still, but for what a test lets pass. */
    const stopTime = (): void =>
      void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    // eslint-disable-next-line no-restricted-properties -- events carry this clock, not the time of day
    const now = (): number => performance.now();
    /** Sends an event that the browser took note of at a time, by the clock of the test. */
    const send = (to: Element, event: Event, at = now()): void => {
      Object.defineProperty(event, 'timeStamp', { value: at });
      to.dispatchEvent(event);
    };
    /** Taps a point as a finger does, and says what it hit. */
    const tap = (x: number, y: number, at?: number): Element => {
      const hit = document.elementFromPoint(x, y) ?? document.body;
      const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 };
      send(hit, new PointerEvent('pointerdown', init), at);
      send(hit, new MouseEvent('mousedown', init), at);
      send(hit, new MouseEvent('click', init), at);
      return hit;
    };
    /**
     * Opens the sheet, waits and taps once more on the middle of what the selector names. With `busy` the tap
     * came so much later still, but the page was too busy for its timers.
     */
    const tapAgain = async (after: number, selector: string | null, busy = 0) => {
      stopTime();
      const onclose = vi.fn();
      const { container } = await render(SheetHost, { onclose });
      find(container, 'button').click();
      const dialog = find<HTMLDialogElement>(container, 'dialog');
      // Not `vi.waitFor`, which lets time pass by itself.
      await vi.advanceTimersByTimeAsync(0);
      expect(dialog.open).toBe(true);
      for (const one of dialog.getAnimations()) one.finish();
      await vi.advanceTimersByTimeAsync(after);
      const box = selector === null ? null : find(dialog, selector).getBoundingClientRect();
      const at = now() + busy;
      const hit = box ? tap(box.x + box.width / 2, box.y + box.height / 2, at) : tap(20, 20, at);
      expect(hit === dialog).toBe(selector === null);
      await vi.advanceTimersByTimeAsync(0);
      return { dialog, onclose };
    };
    const CANCEL = ':scope > .inside > .actions button:last-child';

    it.each([80, 200, 300])('does not hear a second tap after %i ms', async (after) => {
      const inside = await tapAgain(after, CANCEL);
      expect(inside.dialog.open).toBe(true);
      const behind = await tapAgain(after, null);
      expect(behind.onclose).not.toHaveBeenCalled();
      expect(behind.dialog.open).toBe(true);
    });

    it('hears the keyboard at once', async () => {
      stopTime();
      const { container } = await render(SheetHost, { onclose: vi.fn() });
      find(container, 'button').click();
      const dialog = find<HTMLDialogElement>(container, 'dialog');
      await vi.waitFor(() => {
        expect(dialog.open).toBe(true);
      });
      find(dialog, CANCEL).focus();
      await userEvent.keyboard('{Enter}');
      await vi.waitFor(() => {
        expect(dialog.open).toBe(false);
      });
    });

    it('counts anew each time it opens', async () => {
      const { dialog } = await tapAgain(300, CANCEL);
      const opener = find(document.body, 'button');
      const cancel = find(dialog, CANCEL);
      const wait = (time: number) => vi.advanceTimersByTimeAsync(time);
      cancel.click();
      await wait(0);
      expect(dialog.open).toBe(false);
      opener.click();
      await wait(0);
      expect(dialog.open).toBe(true);
      const again = (): void =>
        send(cancel, new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      await wait(300);
      again();
      await wait(0);
      expect(dialog.open).toBe(true);
      await wait(100);
      again();
      await wait(0);
      expect(dialog.open).toBe(false);
    });

    it('hears one after 400 ms also on a phone that is too busy to have seen them pass', async () => {
      expect((await tapAgain(0, CANCEL, DEAF)).dialog.open).toBe(false);
      expect((await tapAgain(0, null, DEAF)).onclose).toHaveBeenCalledTimes(1);
      expect((await tapAgain(0, CANCEL, DEAF - 1)).dialog.open).toBe(true);
    });

    it('hears one after 400 ms also in a browser that does not say when it was', async () => {
      expect((await tapAgain(DEAF, CANCEL, -DEAF)).dialog.open).toBe(false);
    });

    it('hears one after 400 ms', async () => {
      expect((await tapAgain(DEAF, CANCEL)).dialog.open).toBe(false);
      expect((await tapAgain(DEAF, null)).onclose).toHaveBeenCalledTimes(1);
    });
  });

  describe.each([false, true])('that its caller takes off the page: %s', (drops) => {
    const WAYS: [string, (dialog: HTMLDialogElement) => unknown][] = [
      ['Escape', () => userEvent.keyboard('{Escape}')],
      ['the cross', (dialog) => userEvent.click(cross(dialog))],
      ['a tap behind', tapBehind],
      ['the browser', (dialog) => dialog.close()],
    ];
    it.each(WAYS)('gives the focus back after %s', async (_, leave) => {
      const onclose = vi.fn();
      const { container } = await render(SheetHost, { onclose, drops });
      const opener = find(container, 'button');
      for (const times of [1, 2]) {
        await userEvent.click(opener);
        await expect.poll(() => container.querySelector('dialog')?.matches(':modal')).toBe(true);
        await pause(DEAF + 50);
        await leave(find<HTMLDialogElement>(container, 'dialog'));
        // The browser tells of a closed dialog a moment later.
        await expect.poll(() => onclose.mock.calls.length).toBe(times);
        await expect.poll(() => container.querySelector('dialog[open]')).toBeNull();
        await expect.poll(() => document.activeElement).toBe(opener);
        expect(container.querySelector('dialog') === null).toBe(drops);
        expect(onclose).toHaveBeenCalledTimes(times);
      }
    });
  });

  it('that opens again shows the sheet inside it on top, if that one is still open', async () => {
    const { dialog, inner, opener } = await openSheet({ allowInner: false });
    await userEvent.click(find(dialog, '[data-kind="danger"]'));
    await expect.poll(() => inner.matches(':modal')).toBe(true);
    await pause(DEAF + 50);
    await userEvent.click(find(inner, '.actions button'));
    await expect.poll(() => [dialog.open, inner.open]).toEqual([false, false]);
    await userEvent.click(opener);
    await expect.poll(() => [dialog.open, inner.open]).toEqual([true, true]);
    await Promise.all(
      [dialog, inner].flatMap((one) => one.getAnimations()).map((one) => one.finished),
    );
    const { x, y } = cross(inner).getBoundingClientRect();
    expect(cross(inner).contains(document.elementFromPoint(x + 22, y + 22))).toBe(true);
  });

  describe('whose caller refuses to close', () => {
    it('stays open for the cross, a tap behind and Escape, and tells each', async () => {
      const { dialog, onclose, rerender, opener } = await openSheet({ allow: false });
      await userEvent.click(cross(dialog));
      await tapBehind();
      expect(onclose).toHaveBeenCalledTimes(2);
      expect(dialog.open).toBe(true);
      // Chromium closes a dialog for the second Escape, whatever the page says.
      for (const times of [3, 4, 5]) {
        await userEvent.keyboard('{Escape}');
        await expect.poll(() => onclose.mock.calls.length).toBe(times);
        await expect.poll(() => dialog.open).toBe(true);
        expect(dialog.matches(':modal')).toBe(true);
      }
      await rerender({ allow: true });
      await userEvent.click(cross(dialog));
      await expect.poll(() => dialog.open).toBe(false);
      expect(document.activeElement).toBe(opener);
    });

    it('shows itself again when the browser closed it', async () => {
      const { dialog, onclose } = await openSheet({ allow: false });
      dialog.close();
      await expect.poll(() => onclose.mock.calls.length).toBe(1);
      await expect.poll(() => dialog.matches(':modal')).toBe(true);
    });
  });

  it('that closes takes the sheet inside it along, and leaves the page free', async () => {
    const { container, dialog, inner, onclose, opener } = await openSheet();
    await userEvent.click(find(dialog, '[data-kind="danger"]'));
    await expect.poll(() => inner.matches(':modal')).toBe(true);
    await pause(DEAF + 50);
    const order: string[] = [];
    inner.addEventListener('close', () => order.push('inner'));
    dialog.addEventListener('close', () => order.push('outer'));
    await userEvent.click(find(inner, '.actions button'));
    await expect.poll(() => order).toEqual(['inner', 'outer']);
    expect([dialog.open, inner.open]).toEqual([false, false]);
    expect(onclose.mock.calls).toEqual([['inner']]);
    expect(find(container, 'output').textContent).toBe('false false');
    expect(document.activeElement).toBe(opener);
    await userEvent.click(opener);
    await expect.poll(() => dialog.open).toBe(true);
    expect(inner.open).toBe(false);
  });

  it('closes only the inner one of two for Escape', async () => {
    const { dialog, inner, onclose } = await openSheet();
    await userEvent.click(find(dialog, '[data-kind="danger"]'));
    await expect.poll(() => inner.open).toBe(true);
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => inner.open).toBe(false);
    expect(dialog.open).toBe(true);
    expect(onclose.mock.calls).toEqual([['inner']]);
  });

  it('dims the page behind, which does not scroll', async () => {
    const { dialog } = await openSheet({ long: true });
    expect(getComputedStyle(root).overflowY).toBe('hidden');
    const [, spread = ''] = /0px 0px 0px (\d+)/.exec(getComputedStyle(dialog).boxShadow) ?? [];
    expect(Number.parseInt(spread, 10)).toBeGreaterThan(innerHeight);
    const color = /(?:rgba?|color)\([^)]+\)/.exec(getComputedStyle(dialog).boxShadow)?.[0] ?? '';
    const paint = document.createElement('canvas').getContext('2d');
    if (paint === null) throw new Error('there is no canvas');
    paint.fillStyle = color;
    paint.fillRect(0, 0, 1, 1);
    const [red = 255, , , alpha = 0] = paint.getImageData(0, 0, 1, 1).data;
    expect(red).toBeLessThan(60);
    expect(alpha).toBeGreaterThan(100);
    expect(alpha).toBeLessThan(200);
  });

  describe('that is longer than the phone', () => {
    const shade = (dialog: Element): Element | null =>
      dialog.querySelector(':scope > .inside > .below');

    it.each(THEMES)(
      'shows in the %s theme that it goes on, until its end is there',
      async (theme) => {
        useTheme(theme);
        const { container, dialog } = await openSheet({ long: true });
        await expect.poll(() => shade(dialog)).not.toBeNull();
        const { bottom, width, height } = find(
          dialog,
          ':scope > .inside > .below',
        ).getBoundingClientRect();
        expect([bottom, width]).toEqual([innerHeight, dialog.clientWidth]);
        expect(height).toBeGreaterThan(20);
        // The empty strip beside the text. The last px may be mixed with what is around the picture.
        const strip = await colors(dialog, 6);
        expect(contrast(strip.at(-4), strip.at(-60))).toBeGreaterThan(1.2);
        await expectNoAxe(container);

        dialog.scrollTop = dialog.scrollHeight;
        await expect.poll(() => shade(dialog)).toBeNull();
        const end = await colors(dialog, 6);
        expect(contrast(end.at(-4), end.at(-60))).toBeLessThan(1.02);
        dialog.scrollTop = 0;
        await expect.poll(() => shade(dialog)).not.toBeNull();
      },
    );

    it.each(THEMES)('can be read down to its edge in the %s theme', async (theme) => {
      useTheme(theme);
      const { dialog } = await openSheet({ long: true });
      await expect.poll(() => shade(dialog)).not.toBeNull();
      // A strip in the color of secondary text, beside one that is empty.
      const ink = document.createElement('div');
      ink.style.cssText =
        'position: absolute; inset: 0 auto 0 0; width: 8px; background: var(--text2)';
      find(dialog, ':scope > .inside').append(ink);
      const [text, back] = [await colors(dialog, 3), await colors(dialog, 12)];
      for (const y of [-60, -24, -12, -4])
        expect(contrast(text.at(y), back.at(y)), `${-y} px above the edge`).toBeGreaterThan(4.5);
    });

    it('scrolls a field that gets the focus to above the shade', async () => {
      const { dialog } = await openSheet({ long: true });
      const fields = [...dialog.querySelectorAll('input')];
      expect(fields).toHaveLength(12);
      for (const field of fields) {
        dialog.scrollTop = 0;
        field.focus();
        await expect
          .poll(() => {
            const top = shade(dialog)?.getBoundingClientRect().top ?? innerHeight;
            return top - field.getBoundingClientRect().bottom;
          })
          // Safari does not scroll for a few px, and the shade begins with nothing.
          .toBeGreaterThanOrEqual(-8);
      }
    });

    // WebKit has no such setting.
    it.runIf(server.browser === 'chromium')(
      'has a line there for whoever chooses the colors, since the browser then drops the shade',
      async () => {
        const { dialog } = await openSheet({ long: true });
        await expect.poll(() => shade(dialog)).not.toBeNull();
        const border = (): string => getComputedStyle(find(dialog, '.below')).borderBottomWidth;
        expect(border()).toBe('0px');
        const media = (value: string): Promise<unknown> =>
          (cdp() as { send: (what: string, params: object) => Promise<unknown> }).send(
            'Emulation.setEmulatedMedia',
            { features: [{ name: 'forced-colors', value }] },
          );
        await media('active');
        try {
          expect(matchMedia('(forced-colors: active)').matches).toBe(true);
          expect(border()).toBe('2px');
          const strip = await colors(dialog, 6);
          expect(contrast(strip.at(-2), strip.at(-20))).toBeGreaterThan(3);
        } finally {
          await media('none');
        }
      },
    );

    it('can be tapped also under the shade, which takes no room', async () => {
      const { dialog } = await openSheet({ long: true });
      await expect.poll(() => shade(dialog)).not.toBeNull();
      const { scrollHeight } = dialog;
      const hit = document.elementFromPoint(innerWidth / 2, innerHeight - 4);
      expect(dialog.contains(hit)).toBe(true);
      expect(hit).not.toBe(shade(dialog));
      dialog.scrollTop = scrollHeight;
      await expect.poll(() => shade(dialog)).toBeNull();
      expect(dialog.scrollHeight).toBe(scrollHeight);
      // Nor does the mark at the end, which stays: below the last button there is only the edge.
      const inside = find(dialog, ':scope > .inside');
      const last = find(inside, ':scope > .actions button:last-child').getBoundingClientRect();
      const edge = Number.parseFloat(getComputedStyle(inside).paddingBottom);
      expect(inside.getBoundingClientRect().bottom - last.bottom).toBeCloseTo(edge, 0);
    });

    it('may have become so while it was open', async () => {
      const { dialog, rerender } = await openSheet();
      await pause(100);
      expect(shade(dialog)).toBeNull();
      await rerender({ long: true });
      await expect.poll(() => shade(dialog)).not.toBeNull();
    });
  });

  it('keeps clear of what the phone covers', async () => {
    for (const [side, size] of [
      ['top', 59],
      ['right', 40],
      ['bottom', 34],
      ['left', 44],
    ] as const)
      root.style.setProperty(`--sai-${side}`, `${size}px`);
    const { dialog } = await openSheet({ long: true });
    const box = dialog.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(59);
    expect(box.bottom).toBe(innerHeight);
    const inside = [...dialog.querySelectorAll('h2, p, input, button')]
      .map((one) => one.getBoundingClientRect())
      .filter(({ width }) => width > 0);
    expect(inside.length).toBeGreaterThan(14);
    expect(Math.min(...inside.map(({ left }) => left))).toBeGreaterThanOrEqual(44);
    expect(Math.max(...inside.map(({ right }) => right))).toBeLessThanOrEqual(innerWidth - 40);
    expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight);
    dialog.scrollTop = dialog.scrollHeight;
    const last = find(dialog, ':scope > .inside > .actions button:last-child');
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight - 34);
  });

  it.each([
    [390, 664, '100%', 'Join as Ana?'],
    [390, 664, '312%', 'Remove Maximiliana Rosalind from Lakeside cabin weekend?'],
    [664, 340, '200%', 'Remove Maximiliana Rosalind from Lakeside cabin weekend?'],
    [320, 568, '200%', 'Join as Maximiliana Rosalind Octavia Fairweather?'],
  ])('at %i x %i with text at %s shows all it has', async (width, height, size, title) => {
    await page.viewport(width, height);
    root.style.fontSize = size;
    const { dialog } = await openSheet({ long: true, title });
    expectNoOverflow(dialog);
    const close = cross(dialog);
    /** Expects a thing to be seen below the cross. Safari does not scroll for a few px that are cut. */
    const expectSeen = async (one: Element): Promise<void> => {
      await expect
        .poll(() => {
          const { top, bottom } = one.getBoundingClientRect();
          const free = close.getBoundingClientRect().bottom;
          return Math.min(bottom, innerHeight) - Math.max(top, free);
        })
        .toBeGreaterThanOrEqual(30);
    };
    const stops = [...dialog.querySelectorAll<HTMLElement>('input, .actions button')].filter(
      (one) => one.getBoundingClientRect().width > 0,
    );
    expect(stops).toHaveLength(14);
    for (const stop of [...stops, ...stops.toReversed()]) {
      stop.focus();
      await expectSeen(stop);
    }
    // The title goes away, and the cross stays where it can be tapped.
    dialog.scrollTop = dialog.scrollHeight;
    await expect
      .poll(() => find(dialog, 'h2').getBoundingClientRect().bottom)
      .toBeLessThan(dialog.getBoundingClientRect().top);
    const { x, y } = close.getBoundingClientRect();
    expect(close.contains(document.elementFromPoint(x + 22, y + 22))).toBe(true);
    // A usual long name stays in one piece.
    const text = find(dialog, 'h2 bdi').firstChild;
    const at = title.indexOf('Maximiliana');
    if (text !== null && at >= 0) {
      const word = document.createRange();
      word.setStart(text, at);
      word.setEnd(text, at + 'Maximiliana'.length);
      expect(word.getClientRects()).toHaveLength(1);
    }
    // Neither the cross nor the edge cuts the title.
    dialog.scrollTop = 0;
    const words = find(dialog, 'h2 bdi').getBoundingClientRect();
    await expect.poll(() => close.getBoundingClientRect().left).toBeGreaterThanOrEqual(words.right);
  });
});
