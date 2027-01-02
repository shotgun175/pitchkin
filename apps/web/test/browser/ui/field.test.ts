import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Field from '../../../src/lib/ui/Field.svelte';
import Bound from '../fixtures/Bound.svelte';
import PasswordForm from '../fixtures/PasswordForm.svelte';
import Refuses from '../fixtures/Refuses.svelte';
import { find, resetPage } from './look.ts';

afterEach(resetPage);
/** Reads the texts that a screen reader tells after the name. */
const description = (input: Element): string[] =>
  (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent.trim() ?? `no element ${id}`);

/** Reads whether the phone puts in capitals, and whether it marks the spelling. */
const writing = (input: Element): (string | null)[] =>
  ['autocapitalize', 'spellcheck'].map((name) => input.getAttribute(name));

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
    expect(writing(input)).toEqual(
      {
        text: [null, null],
        email: ['none', 'false'],
        code: ['characters', 'false'],
      }[kind],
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
    expect(button.textContent).toBe('Show');
    await expect.element(button).toHaveAccessibleDescription('Password');
    input.focus();
    await userEvent.click(button);
    expect(input.type).toBe('text');
    expect(button.textContent).toBe('Hide');
    // The words say what it does now; a pressed "Hide" would say the opposite.
    expect(button.hasAttribute('aria-pressed')).toBe(false);
    // What is shown is still no sentence.
    expect(writing(input)).toEqual(['none', 'false']);
    // The keyboard of the phone goes away when the field loses the focus.
    expect(document.activeElement).toBe(input);
  });

  it('hides a shown password when its form is sent, and no other', async () => {
    const { container } = await render(PasswordForm);
    const inputs = [...container.querySelectorAll('input')];
    const types = (): string[] => inputs.map((input) => input.type);
    for (const button of container.querySelectorAll<HTMLElement>('button[type="button"]'))
      button.click();
    await expect.poll(types).toEqual(['text', 'text']);
    find(container, '[type="submit"]').click();
    await expect.poll(types).toEqual(['password', 'text']);
  });

  it('hides a shown password when nobody sees the page, and keeps what was typed', async () => {
    const { container } = await render(PasswordForm);
    const inputs = [...container.querySelectorAll('input')];
    for (const button of container.querySelectorAll<HTMLElement>('button[type="button"]'))
      button.click();
    const types = (): string[] => inputs.map((input) => input.type);
    await expect.poll(types).toEqual(['text', 'text']);
    const sees = vi.spyOn(document, 'visibilityState', 'get');
    // Coming back shows nothing by itself.
    for (const state of ['hidden', 'visible'] as const) {
      sees.mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
      await expect.poll(types).toEqual(['password', 'password']);
    }
    expect(inputs.map(({ value }) => value)).toEqual(['a', 'b']);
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
  /** Reads how the track and the knob look, once they stand still. */
  const look = async (input: HTMLInputElement) => {
    await Promise.all(input.getAnimations({ subtree: true }).map((one) => one.finished));
    const [track, knob] = [getComputedStyle(input, '::before'), getComputedStyle(input, '::after')];
    return { track: track.backgroundColor, at: Number.parseFloat(knob.insetInlineStart) };
  };

  it('fills its track and moves its knob when it is on', async () => {
    const { container } = await render(Bound);
    const input = find<HTMLInputElement>(container, '[role="switch"]');
    const off = await look(input);
    input.click();
    await expect.poll(async () => (await look(input)).at).toBeGreaterThanOrEqual(off.at + 20);
    const on = await look(input);
    expect(on.track).not.toBe(off.track);
    // The knob stays on the track.
    expect(on.at + 20).toBeLessThanOrEqual(input.clientWidth);
  });

  it('shows what is so when the answer is no, at once or later', async () => {
    let tell: ((answer: boolean) => void) | undefined;
    const later = new Promise<boolean>((done) => (tell = done));
    for (const answer of [() => false, () => later]) {
      const { container, unmount } = await render(Refuses, { answer });
      const input = find<HTMLInputElement>(container, 'input');
      const said = find(container, 'output');
      await userEvent.click(input);
      tell?.(false);
      await expect.poll(() => said.textContent).toBe('false');
      await expect.poll(() => input.checked).toBe(false);
      await unmount();
    }
  });

  it('can be tapped again after a no, and shows a yes', async () => {
    const answer = vi.fn((wanted: boolean) => wanted && answer.mock.calls.length > 1);
    const { container } = await render(Refuses, { answer });
    const input = find<HTMLInputElement>(container, 'input');
    await userEvent.click(input);
    await expect.poll(() => input.checked).toBe(false);
    await userEvent.click(input);
    await expect.poll(() => input.checked).toBe(true);
    expect(answer.mock.calls).toEqual([[true], [true]]);
  });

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
