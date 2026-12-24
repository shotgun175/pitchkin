import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Button from '../../../src/lib/ui/Button.svelte';
import { find, resetPage, words } from './look.ts';

const children = words('Add someone');
const width = (container: Element): number =>
  find(container, 'button, a').getBoundingClientRect().width;
afterEach(resetPage);

describe('Button', () => {
  it('calls onclick once for a tap, and for Enter', async () => {
    const onclick = vi.fn();
    const { container } = await render(Button, { onclick, children });
    await userEvent.click(find(container, 'button'));
    expect(onclick).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('{Enter}');
    expect(onclick).toHaveBeenCalledTimes(2);
  });

  it('calls nothing while it is busy, keeps its width, its name and the focus', async () => {
    const onclick = vi.fn();
    const { container, rerender } = await render(Button, { onclick, children });
    const before = width(container);
    find(container, 'button').focus();
    await rerender({ busy: true });
    const button = find<HTMLButtonElement>(container, 'button');
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(width(container)).toBe(before);
    expect(button.textContent.trim()).toBe('Add someone');
    expect(document.activeElement).toBe(button);
    button.click();
    await userEvent.keyboard('{Enter}');
    expect(onclick).not.toHaveBeenCalled();
    await rerender({ busy: false });
    expect(button.hasAttribute('aria-busy')).toBe(false);
    button.click();
    expect(onclick).toHaveBeenCalledTimes(1);
  });

  it('sends no form while it is busy', async () => {
    const form = document.createElement('form');
    const sent = vi.fn((event: Event) => {
      event.preventDefault();
    });
    form.addEventListener('submit', sent);
    document.body.append(form);
    const { rerender } = await render(
      Button,
      { type: 'submit', busy: true, children },
      { baseElement: form },
    );
    find(form, 'button').click();
    expect(sent).not.toHaveBeenCalled();
    await rerender({ busy: false });
    find(form, 'button').click();
    expect(sent).toHaveBeenCalledTimes(1);
    form.remove();
  });

  it.each([{ busy: true }, { disabled: true }])('as a link leads nowhere while %o', async (off) => {
    const { container } = await render(Button, { href: '/new', children, ...off });
    const link = find(container, 'a');
    expect(link.hasAttribute('href')).toBe(false);
    expect(link.getAttribute('aria-disabled')).toBe('true');
  });

  it('as a link stays the same one while it is busy, with the focus', async () => {
    const { container, rerender } = await render(Button, { href: '/new', children });
    const link = find(container, 'a');
    link.focus();
    await rerender({ busy: true });
    // A browser takes the focus from what cannot have it at the next picture.
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
    expect(find(container, 'a')).toBe(link);
    expect(document.activeElement).toBe(link);
    await rerender({ busy: false });
    expect(link.getAttribute('href')).toBe('/new');
    expect(link.hasAttribute('role')).toBe(false);
  });

  it('leaves the focus in the field where a form is sent by Enter', async () => {
    const form = document.createElement('form');
    form.addEventListener('submit', (event) => event.preventDefault());
    const input = document.createElement('input');
    document.body.append(form);
    const onclick = vi.fn();
    await render(Button, { type: 'submit', onclick, children }, { baseElement: form });
    form.prepend(input);
    input.focus();
    await userEvent.keyboard('{Enter}');
    expect(onclick).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(input);
    form.remove();
  });

  it('takes the focus when it is tapped, for what opens to give it back', async () => {
    const { container } = await render(Button, { children });
    await userEvent.click(find(container, 'button'));
    expect(document.activeElement).toBe(find(container, 'button'));
  });
});
