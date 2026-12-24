import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Field from '../../../src/lib/ui/Field.svelte';
import Bound from '../fixtures/Bound.svelte';
import { find, resetPage } from './look.ts';

afterEach(resetPage);
/** Reads the texts that a screen reader tells after the name. */
const description = (input: Element): string[] =>
  (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent.trim() ?? `no element ${id}`);

describe('Field', () => {
  it('ties its label, its hint and its error to the input', async () => {
    const props = { label: 'Email', kind: 'email', value: 'ana@' } as const;
    const { container, rerender } = await render(Field, props);
    const input = find<HTMLInputElement>(container, 'input');
    expect([...(input.labels ?? [])].map((label) => label.textContent)).toEqual(['Email']);
    expect(description(input)).toEqual([]);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    await rerender({ hint: 'Only you see it', error: 'Not an email address' });
    expect(description(input)).toEqual(['Only you see it', 'Not an email address']);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await expect.element(input).toHaveAccessibleDescription('Only you see it Not an email address');
    expect(find(container, '[aria-live="polite"]').textContent.trim()).toBe('Not an email address');
  });

  it('gives back what is typed, and shows what the caller sets', async () => {
    const { container } = await render(Bound);
    const input = find<HTMLInputElement>(container, 'input');
    await userEvent.type(input, 'na');
    expect(find(container, 'output').textContent).toBe('Ana false');
    find(container, 'button').click();
    await expect.poll(() => input.value).toBe('');
  });

  it.each([
    ['text', 'text', 'off'],
    ['email', 'email', 'email'],
    ['code', 'text', 'off'],
  ] as const)('of the kind %s is an input of type %s', async (kind, type, fill) => {
    const { container, rerender } = await render(Field, { label: 'A', value: '', kind });
    const input = find<HTMLInputElement>(container, 'input');
    expect([input.type, input.autocomplete]).toEqual([type, fill]);
    await rerender({ autocomplete: 'username webauthn' });
    expect(input.autocomplete).toBe('username webauthn');
    expect(input.getAttribute('autocapitalize')).toBe(
      { text: null, email: 'none', code: 'characters' }[kind],
    );
  });

  it.each([
    ['password', 'current-password'],
    ['new-password', 'new-password'],
  ] as const)('of the kind %s shows what is typed on request', async (kind, fill) => {
    const { container } = await render(Field, {
      ...{ label: 'Password', value: 'a', maxlength: 9 },
      ...{ kind, showLabel: 'Show', hideLabel: 'Hide' },
    });
    const input = find<HTMLInputElement>(container, 'input');
    const button = find(container, 'button');
    expect([input.type, input.autocomplete, input.maxLength]).toEqual(['password', fill, 9]);
    expect([button.textContent, button.getAttribute('aria-pressed')]).toEqual(['Show', 'false']);
    input.focus();
    await userEvent.click(button);
    expect(input.type).toBe('text');
    expect([button.textContent, button.getAttribute('aria-pressed')]).toEqual(['Hide', 'true']);
    // The keyboard of the phone goes away when the field loses the focus.
    expect(document.activeElement).toBe(input);
  });

  it('is never under 16 px, below which an iPhone zooms in', async () => {
    const { container } = await render(Field, { label: 'A', value: '' });
    const size = (): string => getComputedStyle(find(container, 'input')).fontSize;
    expect(size()).toBe('17px');
    document.documentElement.style.fontSize = '50%';
    expect(size()).toBe('16px');
  });
});

describe('Toggle', () => {
  it('is a switch with its label as its name', async () => {
    const { container } = await render(Bound);
    const input = find<HTMLInputElement>(container, '[role="switch"]');
    await expect.element(input).toHaveAccessibleName('Notices');
    expect(description(input)).toEqual(['On this phone']);
    // The words can be tapped too.
    await userEvent.click(find(container, 'small'));
    expect(input.checked).toBe(true);
    expect(find(container, 'output').textContent).toBe('A true');
  });
});
