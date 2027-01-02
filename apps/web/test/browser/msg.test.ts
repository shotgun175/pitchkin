import { HOSTILE_TEXT } from '@pitchkin/testkit';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Compiled } from '../../src/lib/i18n/format.ts';
import { t, type MessageKey } from '../../src/lib/i18n/index.svelte.ts';
import Msg from '../../src/lib/ui/Msg.svelte';

// The app's own texts come and go, so these tests bring theirs.
vi.mock('virtual:catalog/en', () => ({
  default: {
    'test.hello': ['Hi ', { a: 'name' }, '!'],
    'test.plain': 'Square up',
  } satisfies Record<string, Compiled>,
}));
const HELLO = 'test.hello' as MessageKey;

describe('Msg', () => {
  it('shows a text without an argument, and no element', async () => {
    const { container } = await render(Msg, { key: 'test.plain' as MessageKey });
    expect(container.textContent).toBe('Square up');
    expect(container.children).toHaveLength(0);
  });

  it.each(HOSTILE_TEXT.map((entry) => [entry.what, entry.text] as const))(
    'shows %s as it is, and makes nothing of it',
    async (_, text) => {
      const { container } = await render(Msg, { key: HELLO, args: { name: { raw: text } } });
      // Only the signs that would turn the words beside it round are gone.
      const shown = text.replace(/[\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu, '');
      // Compared as true or false, since a failure would print 100,000 letters.
      expect(container.textContent === `Hi ${shown}!`).toBe(true);
      const elements = container.querySelectorAll('*');
      expect(elements).toHaveLength(1);
      expect(elements[0]?.matches('bdi[data-raw]')).toBe(true);
      expect(elements[0]?.textContent === shown).toBe(true);
    },
  );

  it('has no element around text of the app', async () => {
    const { container } = await render(Msg, { key: HELLO, args: { name: 'you' } });
    expect(container.textContent).toBe('Hi you!');
    expect(container.children).toHaveLength(0);
  });
});

it('t keeps the direction of a name to the name', () => {
  expect(t(HELLO, { name: { raw: '<b>' } })).toBe('Hi \u{2068}<b>\u{2069}!');
});

/** Finds where a sign of a text stands on the screen. */
function placeOf(root: Element, sign: string): DOMRect {
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    const at = node.textContent?.indexOf(sign) ?? -1;
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    return range.getBoundingClientRect();
  }
  throw new Error('the sign is not there');
}

it('keeps the words after a name behind it, whatever the name holds', async () => {
  const name = { raw: '\u{2069}\u{202E}abc' };
  const { container } = await render(Msg, { key: HELLO, args: { name } });
  expect(placeOf(container, '!').left).toBeGreaterThan(placeOf(container, 'c').left);
  container.textContent = t(HELLO, { name });
  expect(placeOf(container, '!').left).toBeGreaterThan(placeOf(container, 'c').left);
});

it('t stops at a key that no language has', () => {
  expect(() => t('test.none' as MessageKey)).toThrow('test.none');
});
